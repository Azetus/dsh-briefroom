import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { active, type Coverage, type Published } from '../shared.ts'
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
function plan(doc:SettingsDocument,d:Delivery,issues:Published[],now:number) {
  const slot=doc.slots.find(s=>s.id===d.slotId && s.schedule?.id===d.taskId)
  if (!slot?.schedule || slot.schedule.problem) throw new Error('此时段已解绑或无法核实原生任务，未开始采编。')
  const fields=resolveSettings(doc.global,slot.overrides)
  const range=scope(fields)
  const previous=issues.flatMap(i=>i.coverage ?? []).filter(c=>c.slotId===slot.id && c.scope===range)
    .reduce((latest,c)=>Math.max(latest,Date.parse(c.through)),0)
  const due=Date.parse(d.scheduledAt)
  const late=!d.manual && now-due>=60_000
  const end=late ? now : due
  if (end<=previous) throw new Error('该时段已覆盖此次投递的时间范围。')
  const window:Coverage={
    slotId:d.slotId,taskId:d.taskId,scheduledAt:d.scheduledAt,timeZone:slot.timeZone,scope:range,
    from:new Date(previous || end-86_400_000).toISOString(),through:new Date(end).toISOString(),
  }
  return {fields,window,late,name:slot.name,days:slot.days.toSorted()}
}

type Setup=Parameters<ScheduledInput['ready']>[0]
interface Waiting {
  row:Receipt
  signal:AbortSignal
  resolve:(setup?:Setup)=>void
}

// A receipt identifies one native occurrence. Its runId can be shared only
// by compatible overdue occurrences. The publication is the coverage commit.
export class Deliveries implements ScheduleCallbacks {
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

  constructor(room:Newsroom,settings:SettingsService,table:Table<Receipt>) {
    this.room=room
    this.settings=settings
    this.table=table
    this.records=new Map(table.entries())
    const published=new Set(room.snapshot().issues.map(i=>i.runId))
    for (const row of this.records.values()) {
      if (published.has(row.runId)) this.finish(row,'published')
      else if (row.status==='running'||row.status==='queued') this.finish(row,'failed','上次投递后采编中断，请核对已刊简报。')
    }
    this.off=room.subscribe(()=>this.changed())
    this.changed()
  }

  identify=(taskId:string)=>this.settings.read().slots.find(s=>s.schedule?.id===taskId)?.id
  isCurrent=(d:Delivery)=>{
    const row=this.records.get(key(d))
    return !!row && !this.closed && row.messageId===d.messageId && this.room.current(d.sessionId)===row.runId
  }

  summary=()=>{
    const result:Record<string,DeliveryState>=Object.create(null)
    const {issues}=this.room.snapshot()
    const latest=new Map<string,Receipt>()
    for (const row of this.records.values()) {
      if ((latest.get(row.taskId)?.receivedAt ?? 0)<=row.receivedAt) latest.set(row.taskId,row)
    }
    for (const slot of this.settings.read().slots) {
      if (!slot.schedule) continue
      const {id,lastOccurrence}=slot.schedule
      const recent=latest.get(id)
      const row=lastOccurrence ? this.records.get(key({taskId:id,scheduledAt:lastOccurrence})) ??
        (recent?.unconfirmed ? recent : undefined) : recent
      if (!row) continue
      const {status,scheduledAt,runId,error}=row
      const issue=issues.find(i=>i.runId===runId)
      result[slot.id]={scheduledAt,runId,...(issue ? {status:'published',read:!!issue.readAt} :
        {status,...(error && {error}),...(row.unconfirmed && {unconfirmed:true})})}
    }
    return result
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
      const published=issues.some(i=>i.runId===edition.id)
      for (const c of edition.configuration.coverage) {
        const row=this.records.get(key(c))
        if (!row || row.runId!==edition.id) continue
        if (published) this.finish(row,'published')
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

  private wake() {
    const first=this.waiting[0]
    if (!first || this.closed || this.busy || this.timer || active(this.room.snapshot().edition)) return
    // Give simultaneous overdue native deliveries a short opportunity to join.
    const delay=!first.row.manual && Date.now()-Date.parse(first.row.scheduledAt)>=60_000
      ? Math.max(0,first.row.receivedAt+1500-Date.now()) : 0
    this.timer=setTimeout(()=>{ this.timer=undefined; void this.dispatch() },delay)
  }

  private async dispatch() {
    if (this.busy || this.closed || active(this.room.snapshot().edition)) return
    const first=this.waiting.shift()
    if (!first) return
    this.busy=true
    this.preparing=first
    const batch=[first]
    try {
      const doc=await this.settings.sync()
      const {issues,edition}=this.room.snapshot()
      if (first.signal.aborted) { this.finish(first.row,'cancelled'); first.resolve(); return }
      if (active(edition)) { this.waiting.unshift(first); return }
      if (this.closed) throw new Error('定时投递已停止。')
      const now=Date.now()
      const primary=plan(doc,first.row,issues,now)
      const coverage=[primary.window]
      if (primary.late) for (const item of [...this.waiting]) {
        let other
        try { other=plan(doc,item.row,issues,now) } catch { continue }
        if (!other.late || !isDeepStrictEqual(primary.fields,other.fields) ||
          !isDeepStrictEqual(primary.days,other.days) || other.window.from>=primary.window.through ||
          primary.window.from>=other.window.through) continue
        this.waiting.splice(this.waiting.indexOf(item),1)
        item.row.runId=first.row.runId
        batch.push(item)
        coverage.push(other.window)
      }
      // Record every association before releasing any native inbox.
      await Promise.all(batch.map(item=>this.save(item.row)))
      if (this.closed) throw new Error('定时投递已停止。')
      if (active(this.room.snapshot().edition) || this.settings.version!==doc.version || batch.some(item=>item.signal.aborted)) {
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
      for (const item of batch) {
        this.finish(item.row,'failed',describe(error))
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
