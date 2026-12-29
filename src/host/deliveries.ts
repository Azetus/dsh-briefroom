import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { active, supersededEdition, type Coverage, type Job, type Published } from '../shared.ts'
import { resolveSettings, type DeliveryState, type SettingsDocument, type SettingsFields } from '../settings.ts'
import { describe,type Newsroom } from './newsroom.ts'
import type { Delivery, ScheduleCallbacks } from './schedule-gate.ts'
import type { SettingsService } from './settings.ts'
import type { ScheduledInput } from './sessions.ts'
import type { Table } from './storage.ts'

const text=z.string()
const schema=z.object({
  taskId:text,slotId:text,scheduledAt:text,sessionId:text,messageId:text,manual:z.boolean(),
  receivedAt:z.number(),runId:text,status:z.enum(['queued','running','published','cancelled','failed']),
  error:text.optional(),unconfirmed:z.boolean().optional(),
  // An unpublished first window can only move the initial lower bound back.
  // A receipt never commits an upper bound.
  window:z.object({scope:text,from:z.iso.datetime()}).optional(),
})
export type Receipt=z.infer<typeof schema>
const spec={name:'briefroom_deliveries',version:1,layout:'per-record',tables:{receipts:{valueSchema:schema}}}
export async function openReceipts(ctx:Context) {
  const service:{open(input:typeof spec):Promise<{table(key:'receipts'):Table<Receipt>;close():Promise<void>}>}=ctx.get('storageDomain')
  const store=await service.open(spec)
  return {table:store.table('receipts'),close:()=>store.close()}
}

function digest(value:unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }
function key(d:Pick<Delivery,'taskId'|'scheduledAt'>) { return digest([d.taskId,Date.parse(d.scheduledAt)]) }
function scope(fields:SettingsFields) {
  return digest([fields.regions.toSorted(),fields.topics.toSorted(),fields.scope,fields.instructions])
}
function plan(doc:SettingsDocument,d:Delivery,issues:Published[],now:number,receipts:Iterable<Receipt>) {
  const slot=doc.slots.find(s=>s.id===d.slotId && s.schedule?.id===d.taskId)
  if (!slot?.schedule || slot.schedule.problem || slot.schedule.failure || (!d.manual && !slot.schedule.enabled)) {
    throw new Error('此时段已解绑或无法核实原生任务，未开始采编。')
  }
  const fields=resolveSettings(doc.global,slot.overrides)
  const range=scope(fields)
  const previous=issues.flatMap(i=>i.coverage ?? []).filter(c=>c.slotId===slot.id && c.scope===range)
    .reduce((latest,c)=>Math.max(latest,Date.parse(c.through)),0)
  const due=Date.parse(d.scheduledAt)
  if (!Number.isFinite(due) || due>now) throw new Error('原生任务的投递回执与简报提醒不符。')
  const late=!d.manual && now-due>=60_000
  const end=late ? now : due
  if (due<=previous) throw new Error('该时段已覆盖此次投递的时间范围。')
  let from=previous || end-86_400_000
  if (!previous && !d.manual) for (const row of receipts) {
    if (row.slotId===d.slotId && row.window?.scope===range && row.status!=='published' && !row.manual && !row.unconfirmed
        && Date.parse(row.scheduledAt)<=due) from=Math.min(from,Date.parse(row.window.from))
  }
  const window:Coverage={
    slotId:d.slotId,taskId:d.taskId,scheduledAt:d.scheduledAt,timeZone:slot.timeZone,scope:range,
    from:new Date(from).toISOString(),through:new Date(end).toISOString(),
  }
  return {fields,window,late,name:slot.name,days:slot.days.toSorted()}
}

type Setup=Parameters<ScheduledInput['ready']>[0]
function newer(next:Receipt,old:Receipt) {
  return !next.manual && !old.manual && next.slotId===old.slotId && next.taskId===old.taskId &&
    Date.parse(next.scheduledAt)>Date.parse(old.scheduledAt)
}
function covers(issue:Published|undefined,row:Receipt) {
  return issue?.runId===row.runId && issue.coverage?.some(c=>c.slotId===row.slotId &&
    c.taskId===row.taskId && c.scheduledAt===row.scheduledAt)
}
interface Waiting {
  row:Receipt
  signal:AbortSignal
  resolve:(setup?:Setup)=>void
}

// A receipt identifies one native occurrence. Its runId can be shared only
// by compatible overdue occurrences. The publication is the coverage commit.
export class Deliveries implements Omit<ScheduleCallbacks,'workspaceId'> {
  private readonly room:Newsroom
  private readonly settings:SettingsService
  private readonly table:Table<Receipt>
  private readonly records:Map<string,Receipt>
  private readonly waiting:Waiting[]=[]
  private readonly off:()=>void
  private pending=Promise.resolve()
  private timer?:ReturnType<typeof setTimeout>
  private busy=false
  private closed=false
  private preparing?:Waiting
  private inspected?:string
  private reminded?:string
  private settling=false

  constructor(room:Newsroom,settings:SettingsService,table:Table<Receipt>) {
    this.room=room
    this.settings=settings
    this.table=table
    this.records=new Map(table.entries())
    const published=new Map(room.snapshot().issues.map(i=>[i.runId,i]))
    for (const row of this.records.values()) {
      if (covers(published.get(row.runId),row)) this.finish(row,'published')
      else if (row.status==='running'||row.status==='queued') this.finish(row,'failed','上次投递后采编中断，请核对已刊简报。')
    }
    this.off=room.subscribe(()=>this.changed())
    this.changed()
  }

  identify=(taskId:string)=>this.settings.read().slots.find(s=>s.schedule?.id===taskId)?.id
  isCurrent=(d:Delivery)=>{
    const row=this.records.get(key(d))
    const {edition}=this.room.snapshot()
    return !!row && !this.closed && row.slotId===d.slotId && row.messageId===d.messageId && row.sessionId===d.sessionId &&
      (edition?.attemptId ?? edition?.id)===row.runId && this.room.current(d.sessionId)===row.runId
  }

  // Retry and the final launch check must also see a receipt whose inbox is
  // being reserved or whose batch association is being written.
  private pendingNewer(old:Receipt) {
    for (const next of this.records.values()) {
      if (next.status==='queued' && !next.unconfirmed && Date.parse(next.scheduledAt)<=Date.now() && newer(next,old)) return true
    }
    return false
  }
  hasNewer=(job:Job):boolean=>{
    const doc=this.settings.read()
    return !!job.configuration?.coverage?.some(c=>{
      const row=this.records.get(key(c))
      const binding=doc.slots.find(s=>s.id===c.slotId)?.schedule
      return row?.runId===job.id && binding?.id===c.taskId && binding.enabled && !binding.problem &&
        !binding.failure && this.pendingNewer(row)
    })
  }

  summary=()=>{
    const result:Record<string,DeliveryState>=Object.create(null)
    const {issues,edition}=this.room.snapshot()
    const latest=new Map<string,Receipt>()
    for (const row of this.records.values()) {
      const prior=latest.get(row.taskId)
      if (!prior || newer(row,prior) || (prior.receivedAt<=row.receivedAt && !newer(prior,row))) latest.set(row.taskId,row)
    }
    for (const slot of this.settings.read().slots) {
      if (!slot.schedule) continue
      const {id,lastOccurrence}=slot.schedule
      const recent=latest.get(id)
      const row=lastOccurrence ? this.records.get(key({taskId:id,scheduledAt:lastOccurrence})) ??
        (recent?.unconfirmed ? recent : undefined) : recent
      if (!row) continue
      const {status,scheduledAt,runId}=row
      const error=row.error ?? (status==='queued' ? this.waitReason(edition) : undefined)
      const issue=issues.find(i=>covers(i,row))
      result[slot.id]={scheduledAt,runId,...(issue ? {status:'published',read:!!issue.readAt} :
        {status,...(error && {error}),...(row.unconfirmed && {unconfirmed:true})})}
    }
    return result
  }

  private waitReason(edition?:Job) {
    if (this.settling) return '正在等待 DSH 确认上一期主编和成员已退出。'
    if (edition?.status==='approval') return '当前采编正在等待审批或用户回复。'
    if (active(edition)) return '正在等待当前采编结束。'
  }

  private save(row:Receipt,id=key(row)) {
    const copy={...row}
    const put=this.pending.then(()=>this.table.put(id,copy))
    this.pending=put.catch(()=>{row.error='保存投递记录失败，请核对 DSH 任务历史。'})
    return put
  }

  private finish(row:Receipt,status:Receipt['status'],error?:string) {
    if (row.status===status && row.error===error) return
    row.status=status
    if (error) row.error=error
    else delete row.error
    void this.save(row).catch(()=>{})
  }

  private changed() {
    const {edition,issues}=this.room.snapshot()
    if (edition?.configuration?.coverage) {
      const published=issues.find(i=>i.runId===edition.id)
      for (const c of edition.configuration.coverage) {
        const row=this.records.get(key(c))
        if (!row || row.runId!==edition.id) continue
        if (covers(published,row)) this.finish(row,'published')
        else if (active(edition)) this.finish(row,'running')
        else this.finish(row,edition.status==='cancelled'?'cancelled':'failed',edition.error)
      }
      if (!active(edition) && this.preparing?.row.runId===edition.id) this.preparing.resolve()
    }
    this.wake()
  }

  async accept(d:Delivery,signal:AbortSignal):Promise<Setup|undefined> {
    const id=key(d)
    if (this.closed || this.records.has(id)) return
    const row:Receipt={...d,receivedAt:Date.now(),runId:randomUUID(),status:'queued'}
    // Capture the first requested window even if the inbox waits for days or
    // the process stops. Dispatch still recomputes settings and publications.
    if (!d.manual) try {
      const {window:{scope,from}}=plan(this.settings.read(),d,this.room.snapshot().issues,row.receivedAt,[])
      row.window={scope,from}
    } catch { /* Dispatch checks the live binding before acting. */ }
    this.records.set(id,row)
    try { await this.save(row) }
    catch { this.finish(row,'failed','无法保存投递记录。'); return }
    if (signal.aborted || this.closed) { this.finish(row,'cancelled'); return }
    return new Promise(resolve=>{
      const cancel=()=>{
        const index=this.waiting.indexOf(entry)
        if (index<0) return
        this.waiting.splice(index,1)
        this.finish(row,'cancelled')
        entry.resolve()
      }
      const entry:Waiting={row,signal,resolve:value=>{
        signal.removeEventListener('abort',cancel)
        resolve(value)
      }}
      signal.addEventListener('abort',cancel,{once:true})
      this.waiting.push(entry)
      this.inspected=undefined
      this.wake()
    })
  }

  fail=(d:Delivery,reason:string)=>{
    if (this.closed) return
    const row=this.records.get(key(d))
    const error=describe(new Error(reason))
    if (!row) {
      // An unconfirmed input is diagnostic only. It cannot reserve a real occurrence.
      const id=digest(['diagnostic',d.messageId])
      const record:Receipt={...d,runId:randomUUID(),receivedAt:Date.now(),status:'failed',error,unconfirmed:true}
      this.records.set(id,record)
      void this.save(record,id).catch(()=>{})
    } else if (row.status==='running' && this.isCurrent(d)) {
      this.room.failScheduled(row.runId,error)
    }
  }

  // Compare native occurrence times, never arrival order. Only accepted,
  // durable inboxes of this binding can displace an older waiting inbox.
  private candidates(doc:SettingsDocument,issues:Published[],now:number,edition?:Job) {
    const valid=new Map<Waiting,ReturnType<typeof plan>>()
    for (const item of this.waiting) {
      try { valid.set(item,plan(doc,item.row,issues,now,this.records.values())) }
      catch { /* An invalid binding cannot displace anything. Dispatch reports it. */ }
    }
    const competing=[...valid.keys()].map(item=>item.row)
    for (const c of edition?.configuration?.coverage ?? []) {
      const prior=this.records.get(key(c))
      if (prior && prior.runId===edition?.id) competing.push(prior)
    }
    for (const item of valid.keys()) {
      if (!competing.some(other=>newer(other,item.row))) continue
      valid.delete(item)
      this.waiting.splice(this.waiting.indexOf(item),1)
      this.finish(item.row,'cancelled',supersededEdition)
      item.resolve()
    }
    return valid
  }

  private async conflict(attemptId:string) {
    this.busy=true
    this.inspected=attemptId
    try {
      const doc=await this.settings.sync()
      const {edition,issues}=this.room.snapshot()
      if(this.room.filing) {this.inspected=undefined; return}
      if (this.closed || !this.settings.available || !edition || !active(edition) || (edition.attemptId ?? edition.id)!==attemptId ||
          issues.some(i=>i.runId===edition.id)) return
      if (doc.version!==this.settings.version) {this.inspected=undefined; return}
      const valid=this.candidates(doc,issues,Date.now(),edition)
      if (!valid.size) return
      // A joint A+B issue cannot be withdrawn for just A. Preserve the old
      // assignment when the replacement changes scope or misses any window.
      const coverage=edition.configuration?.coverage
      if (attemptId===edition.id && coverage?.length && coverage.every(c=>{
        const prior=this.records.get(key(c))
        return prior?.runId===edition.id && prior.status==='running' && !prior.unconfirmed &&
          [...valid].some(([item,{window}])=>newer(item.row,prior) && window.scope===c.scope &&
            window.from<=c.from && window.through>=c.through)
      })) {
        // The job can already be terminal while the Host is still draining
        // the old team. Keep dispatch serialized until the room confirms exit.
        this.settling=true
        if (await this.room.supersedeScheduled(attemptId)) return
      }
      if (!this.closed && this.reminded!==attemptId) {
        this.room.scheduleWaiting(attemptId)
        this.reminded=attemptId
      }
    } catch {
      // Failure to confirm the binding or owner is never authority to cancel.
      // Keep the queue until the current editor exits or a new delivery arrives.
    } finally {
      this.settling=false
      this.busy=false
      this.wake()
    }
  }

  private wake() {
    const first=this.waiting[0]
    if (!first || this.closed || this.busy || this.timer || this.room.filing) return
    const {edition}=this.room.snapshot()
    if (edition && active(edition)) {
      const attempt=edition.attemptId ?? edition.id
      if (edition.status!=='starting' && this.inspected!==attempt) {
        void this.conflict(attempt)
      }
      return
    }
    // Give simultaneous overdue native deliveries a short opportunity to join.
    const delay=!first.row.manual && Date.now()-Date.parse(first.row.scheduledAt)>=60_000
      ? Math.max(0,first.row.receivedAt+1500-Date.now()) : 0
    this.timer=setTimeout(()=>{ this.timer=undefined; void this.dispatch() },delay)
  }

  private async dispatch() {
    if (this.busy || this.closed) return
    if (active(this.room.snapshot().edition)) { this.wake(); return }
    const first=this.waiting[0]
    if (!first) return
    this.busy=true
    this.preparing=first
    const batch=[first]
    try {
      const doc=await this.settings.sync()
      const {issues,edition}=this.room.snapshot()
      if (first.signal.aborted || this.closed || active(edition) || this.settings.version!==doc.version) return
      const now=Date.now()
      const valid=this.candidates(doc,issues,now)
      if (this.waiting[0]!==first) return
      this.waiting.shift()
      const primary=valid.get(first) ?? plan(doc,first.row,issues,now,this.records.values())
      const coverage=[primary.window]
      if (primary.late) for (const [item,other] of valid) {
        if (item===first || !other.late || !isDeepStrictEqual(primary.fields,other.fields) ||
          !isDeepStrictEqual(primary.days,other.days) || other.window.from>=primary.window.through ||
          primary.window.from>=other.window.through) continue
        this.waiting.splice(this.waiting.indexOf(item),1)
        item.row.runId=first.row.runId
        batch.push(item)
        coverage.push(other.window)
      }
      // Record every association before releasing any native inbox.
      await Promise.all(batch.map((item,index)=>{
        const {scope,from}=coverage[index]
        if (!item.row.manual) item.row.window={scope,from}
        return this.save(item.row)
      }))
      if (this.closed) throw new Error('定时投递已停止。')
      if (active(this.room.snapshot().edition) || this.settings.version!==doc.version ||
          batch.some(item=>item.signal.aborted || this.pendingNewer(item.row))) {
        for (const item of batch.reverse()) {
          if (item!==first) item.row.runId=randomUUID()
          if (item.signal.aborted) { this.finish(item.row,'cancelled'); item.resolve() }
          else this.waiting.unshift(item)
        }
        return
      }
      await this.room.scheduled(first.row.runId,first.row.sessionId,{
        version:doc.version,slotId:first.row.slotId,slotName:primary.name,fields:primary.fields,coverage,
      },{signal:first.signal,messageId:first.row.messageId,ready:first.resolve})
      for (const item of batch.slice(1)) item.resolve()
    } catch (error) {
      if (this.waiting[0]===first) this.waiting.shift()
      for (const item of batch) {
        if (!item.signal.aborted && !this.closed) this.finish(item.row,'failed',describe(error))
        else this.finish(item.row,'cancelled')
        item.resolve()
      }
    } finally {
      this.busy=false
      if (this.preparing===first && !active(this.room.snapshot().edition)) this.preparing=undefined
      this.wake()
    }
  }

  async close() {
    this.closed=true
    this.off()
    clearTimeout(this.timer)
    for (const item of this.waiting.splice(0)) { this.finish(item.row,'cancelled'); item.resolve() }
    this.preparing?.resolve()
    await this.pending
  }
}
