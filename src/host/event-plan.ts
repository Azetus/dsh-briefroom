import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { appliesTo, type EventCheck, type EventPending, type EventPlan, type EventSnapshot, type Follow, type NewsEvent } from '../events.ts'
import type { SettingsFields } from '../settings.ts'
import { containsScope } from '../topics.ts'
import { normalized } from './event-actions.ts'
import { annotated,citationNote } from './source-notes.ts'

const day=86_400_000
const backoff=[1,3,7,14]
const checkLimit=3
const conditionLimit=4
const pendingLimit=4
const reference=z.string().trim().min(1).max(256)
const outcome=z.strictObject({
  notes:z.array(annotated).max(4).optional().describe('Optional channel and evidence notes for the same URLs as sources.'),
  kind:z.enum(['baseline','unchanged','repost','progress','met','correction','failed'])
    .describe('Only progress, met (condition satisfied) and correction qualify as pending news. Distinguish a first baseline from unchanged facts, reposts or failed verification.'),
  summary:z.string().trim().min(1).max(600).describe('Verified facts, or why verification failed. Omit research steps.'),
  delta:z.string().trim().min(1).max(400).optional().describe('What changed relative to the last known facts, including reversals.'),
  unresolved:z.string().trim().min(1).max(400).optional().describe('What is still unknown.'),
  sources:z.array(z.url({protocol:/^https?$/}).max(4096).refine(href=>{
    const url=URL.parse(href)
    return url && /^https?:\/\//i.test(href) && !url.username && !url.password && !/[\s\\]/.test(href)
  })).max(4).optional().describe('Include at least one final public URL successfully fetched via web_fetch this run unless kind is failed.'),
})
const shared=outcome.extend({
  conditionIds:z.array(reference).min(1).max(conditionLimit).optional()
    .describe('For a shared outcome only. Omit to cover all assigned conditions.'),
})
export const eventCheckSchema=z.strictObject({
  ...shared.partial().shape,
  eventId:reference,
  results:z.array(outcome.extend({conditionId:reference})).min(1).max(conditionLimit).optional()
    .describe('One result per investigated condition. Use instead of all top-level outcome fields. Omit unchecked conditions.'),
}).refine(data=>data.results
  ? !Object.keys(shared.shape).some(key=>Object.hasOwn(data,key))
  : !!data.kind && !!data.summary,
{message:'Submit either results or a shared kind and summary, never both.'})

export function checkOutcomes(input:z.infer<typeof eventCheckSchema>):z.infer<typeof shared>[] {
  if (input.results) return input.results.map(({conditionId,...result})=>({...result,conditionIds:[conditionId]}))
  const {eventId:_,results:__,...result}=input
  return [shared.parse(result)]
}

export type Slots=string|readonly string[]|undefined
export function active(f:Follow,now:number,slotId:Slots) {
  const applies=!f.slotId || (typeof slotId==='string' ? slotId===f.slotId : slotId?.includes(f.slotId))
  return f.status==='active' && applies && (!f.until || Date.parse(f.until)>now)
}

function relevance(event:NewsEvent,fields:SettingsFields,now:number,slotId:Slots) {
  const text=normalized([event.name,...event.aliases,...event.stories.slice(0,3).map(s=>s.topic+' '+s.title),
    ...event.follows.filter(f=>active(f,now,slotId)).map(f=>f.condition)].join(' '))
  const matches=(dimension:'topics'|'regions')=>!fields[dimension].length ||
    fields[dimension].some(k=>containsScope(text,normalized(k),dimension))
  return matches('topics') && matches('regions')
}

function urgency(f:Follow,now:number) {
  const milestone=f.milestone ? Date.parse(f.milestone) : undefined
  const approaching=milestone && Math.abs(milestone-now)<=day
  // A missed week can outrank a fresh high-priority request. Ties rotate
  // without treating a proposed but unchecked event as a completed lookup.
  return Math.floor((now-f.nextAt)/day)+(f.priority==='high'?5:0)+(approaching?8:0)
}

function evidenceKey(summary:string) {
  return normalized(summary).replace(/[\s。！.!；;]+$/u,'')
}

function context(event:NewsEvent,{id,condition,milestone}:Follow) {
  const history=event.checks.filter(c=>c.conditionIds.length===1 && appliesTo(c,id))
  const latest=history.find(c=>['baseline','progress','met','correction'].includes(c.kind))
    ?? history.find(c=>c.kind==='unchanged')
  const reported=history.find(c=>c.reportedStoryId)
  const unresolved=history[0]?.unresolved
  return {
    id,condition,...(milestone && {milestone}),
    ...(latest && {latest:latest.summary}),...(latest?.delta && {delta:latest.delta}),
    ...(unresolved && {unresolved}),
    ...(reported?.reportedStoryId && {reported:{storyId:reported.reportedStoryId,summary:reported.summary}}),
  }
}

export function publishable(event:NewsEvent,check:EventCheck,now:number,slots:Slots) {
  return check.pending && event.follows.some(f=>appliesTo(check,f.id) && active(f,now,slots))
}

function advance(follow:Follow,check:EventCheck) {
  const {kind,checkedAt}=check
  follow.lastCheckedAt=checkedAt
  if (kind==='failed') {
    follow.nextAt=checkedAt+day/4
    return
  }
  follow.unchangedCount=kind==='unchanged' || kind==='repost' ? follow.unchangedCount+1 : 0
  const index=Math.min(backoff.length-1,Math.max(0,follow.unchangedCount-1))
  follow.nextAt=checkedAt+(follow.intervalDays ?? backoff[index])*day
  if (follow.milestone) {
    const time=Date.parse(follow.milestone)
    if (time>checkedAt) follow.nextAt=Math.min(follow.nextAt,time-checkedAt>day?time-day:time)
  }
}

type Choice={event:NewsEvent;conditions:Follow[];score:number}
type Pending={event:NewsEvent;check:EventCheck;rank:number}
export interface CheckResult {
  ok:boolean;status:string;message:string;changeId?:string;duplicate?:boolean
  results?:{conditionIds:string[];kind:EventCheck['kind'];changeId?:string}[]
}

function receipt(checks:EventCheck[],duplicate=false):CheckResult {
  const results=checks.map(c=>({
    conditionIds:[...c.conditionIds],kind:c.kind,...(c.pending && {changeId:c.id}),
  }))
  const only=results.length===1 ? results[0] : undefined
  return {
    ok:true,status:only?.kind ?? 'recorded',results,
    ...(only?.changeId && {changeId:only.changeId}),...(duplicate && {duplicate:true}),
    message:duplicate?'本期已记录该事件，不重复提交。':results.some(r=>r.changeId)
      ? '已记录待刊变化。交稿时按实际报道内容提供 eventId 和对应的 changeIds。'
      : '已记录核查结果，未新增待刊变化。',
  }
}

export class EventPlanner {
  private readonly recent=new Map<string,number>()
  private readonly selections=new Map<string,{key:string;plan:EventPlan;conditions:Map<string,Follow[]>}>()
  private readonly queue=new Map<string,{turn:number;shown:boolean}>()
  private round=0
  private order=0

  // An offer affects rotation only, never the stored pending or reported state.
  // Keep valid offers on retries. Across editions favour different events,
  // reserve one place for a new correction and rotate the rest by waiting time.
  private pendingWindow(items:Pending[],prior?:EventPending[]):Pending[] {
    if(!prior) this.round++
    const available=new Map(items.map(item=>[item.check.id,item]))
    const selected:Pending[]=[]
    const used=new Set<string>()
    const pick=(item:Pending)=>{
      selected.push(item)
      used.add(item.event.id)
      available.delete(item.check.id)
    }
    for(const previous of prior ?? []) {
      const current=available.get(previous.changeId)
      if(current) pick(current)
    }
    const retained=selected.length
    for(const {check} of items) {
      if(!this.queue.has(check.id)) this.queue.set(check.id,{turn:this.round,shown:false})
    }
    const waiting=(p:Pending)=>this.queue.get(p.check.id)!
    items.sort((a,b)=>waiting(a).turn-waiting(b).turn || b.rank-a.rank || a.check.checkedAt-b.check.checkedAt)
    if(!selected.length) {
      const correction=items.find(item=>item.check.kind==='correction' && !waiting(item).shown)
      if(correction) pick(correction)
    }
    while(selected.length<pendingLimit && available.size) {
      const next=items.find(p=>available.has(p.check.id) && !used.has(p.event.id))
        ?? items.find(p=>available.has(p.check.id))!
      pick(next)
    }
    for(const {check} of selected.slice(retained)) this.queue.set(check.id,{turn:this.round+1,shown:true})
    return selected
  }

  choose(state:EventSnapshot,runId:string,slotId:Slots,fields:SettingsFields,now:number):EventPlan {
    const key=JSON.stringify([state.version,now,slotId,fields.scope,fields.topics,fields.regions])
    const prior=this.selections.get(runId)
    if (prior?.key===key) return structuredClone(prior.plan)
    const candidates:Choice[]=[]
    const pending:Pending[]=[]
    const live=new Set<string>()
    let spent=0
    for (const event of state.events) {
      if (!event.follows.length) continue
      const done=event.checks.some(c=>c.runId===runId)
      if (done) spent++
      for(const check of event.checks) if(check.pending) live.add(check.id)
      const enabled=event.follows.filter(f=>active(f,now,slotId))
      if (!enabled.length) continue
      const related=relevance(event,fields,now,slotId)
      if (!related && fields.scope==='only') continue
      // Independent changes may be covered together, but keep a bounded window.
      for (const check of event.checks) {
        if (publishable(event,check,now,slotId)) {
          pending.push({event,check,rank:check.kind==='correction'?2:check.kind==='met'?1:0})
        }
      }
      if (done) continue
      const conditions=enabled.filter(f=>f.nextAt<=now)
        .sort((a,b)=>urgency(b,now)-urgency(a,now) || a.nextAt-b.nextAt).slice(0,conditionLimit)
      if (!conditions.length) continue
      candidates.push({event,conditions,score:urgency(conditions[0],now)+(related?1:0)})
    }
    for(const id of this.queue.keys()) if(!live.has(id)) this.queue.delete(id)
    const pinned=new Map(prior?.plan.checks.map((check,index)=>[check.eventId,index]))
    const slots=candidates.sort((a,b)=>(pinned.get(a.event.id) ?? checkLimit)-(pinned.get(b.event.id) ?? checkLimit) ||
      b.score-a.score ||
      (this.recent.get(a.event.id) ?? 0)-(this.recent.get(b.event.id) ?? 0) ||
      a.conditions[0].nextAt-b.conditions[0].nextAt || a.event.id.localeCompare(b.event.id))
      .slice(0,Math.max(0,checkLimit-spent))
    const selected=new Map<string,Follow[]>()
    const checks=slots.map(({event,conditions})=>{
      if(!pinned.has(event.id)) this.recent.set(event.id,++this.order)
      selected.set(event.id,structuredClone(conditions))
      const latest=event.checks.find(c=>c.conditionIds.length>1 && conditions.some(f=>appliesTo(c,f.id))
        && ['baseline','progress','met','correction'].includes(c.kind))
      const last=event.stories[0]
      return {
        eventId:event.id,name:event.name,
        conditions:conditions.map(f=>context(event,f)),
        ...(latest && {latest:latest.summary}),
        ...(last && {lastStoryId:last.storyId,lastTitle:last.title}),
      }
    })
    const plan={checks,pending:this.pendingWindow(pending,prior?.plan.pending).map(({event,check})=>{
        const applicable=event.follows.filter(f=>appliesTo(check,f.id) && active(f,now,slotId))
        return {
          eventId:event.id,name:event.name,changeId:check.id,kind:check.kind,
          conditionIds:applicable.map(f=>f.id),conditionLabels:applicable.map(f=>f.condition),
          summary:check.summary,sources:[...check.sources],
          ...(check.delta && {delta:check.delta}),...(check.unresolved && {unresolved:check.unresolved}),
          ...(event.stories.length && {previousId:event.stories[0].storyId}),
        }
      })}
    this.selections.set(runId,{key,plan,conditions:selected})
    if (this.selections.size>16) this.selections.delete(this.selections.keys().next().value!)
    return structuredClone(plan)
  }

  record(state:EventSnapshot,runId:string,input:unknown,now:number):CheckResult {
    const invalid=(message:string)=>({ok:false,status:'invalid',message})
    const data=eventCheckSchema.safeParse(input).data
    if (!data || !runId) return invalid('请核对事件 ID、核实结果与公开链接格式。')
    const event=state.events.find(e=>e.id===data.eventId)
    if (!event) return invalid('未找到对应的追踪事件。')
    const prior=event.checks.filter(c=>c.runId===runId)
    if (prior.length) return receipt(prior,true)
    const proposed=this.selections.get(runId)?.conditions.get(event.id)
    if (!proposed) return invalid('此事件不在本期核查清单内。')
    const checks:EventCheck[]=[]
    const checked=new Map<Follow,EventCheck>()
    let similar=false
    for (const row of checkOutcomes(data)) {
      const ids=row.conditionIds ?? proposed.map(f=>f.id)
      const conditions=event.follows.filter(f=>ids.includes(f.id))
      if (conditions.length!==ids.length || conditions.some(f=>checked.has(f) ||
          !isDeepStrictEqual(f,proposed.find(p=>p.id===f.id)) || !active(f,now,f.slotId))) {
        return invalid('追踪条件重复、已变化、过期或不在本期核查清单内，请重新核对。')
      }
      if (row.kind!=='failed' && !row.sources?.length) return invalid('核实结果需要公开来源。无法核实时请提交 failed。')
      if (row.notes && new Set(row.notes.map(n=>n.href)).size!==row.notes.length) {
        return invalid('同一条件的同一来源请合并标注。')
      }
      if (row.notes?.some(n=>!row.sources?.includes(n.href) || n.reading==='title' || n.reading==='blocked')) {
        return invalid('只标注本次已核实的正文来源。')
      }
      if (row.kind==='correction' && !event.stories.length) return invalid('此事件尚无可回链的旧报道。')
      const check:EventCheck={
        id:randomUUID(),runId,checkedAt:now,kind:row.kind,summary:row.summary,
        conditionIds:conditions.map(f=>f.id),conditionLabels:conditions.map(f=>f.condition),
        sources:[...new Set(row.sources ?? [])],pending:['progress','met','correction'].includes(row.kind),
        ...(row.delta && {delta:row.delta}),...(row.unresolved && {unresolved:row.unresolved}),
        ...(row.notes?.length && {notes:row.notes.map(n=>citationNote.parse(n))}),
      }
      // A return to a previous state may use the same words. A text match
      // warrants review, but does not overrule the verified editorial judgment.
      if (check.pending && !similar) {
        const summary=evidenceKey(row.summary)
        similar=event.checks.some(c=>c.kind!=='failed' && ids.some(id=>appliesTo(c,id)) && evidenceKey(c.summary)===summary)
      }
      checks.push(check)
      for (const f of conditions) checked.set(f,check)
    }
    for (const [follow,check] of checked) advance(follow,check)
    event.checks.unshift(...checks)
    const result=receipt(checks)
    if (similar) result.message+=' 同一条件曾出现相同摘要，刊登前请确认事实差异。'
    return result
  }
}
