import { createHash, randomUUID } from 'node:crypto'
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
  replaces:reference.optional().describe('To amend this edition’s current assessment, supply its checkId and a complete replacement including all applicable evidence.'),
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
    .describe('One result per investigated condition. Put replaces inside each revised result. Omit all top-level outcome fields and unchecked conditions.'),
}).refine(data=>data.results
  ? !Object.keys(shared.shape).some(key=>Object.hasOwn(data,key))
  : !!data.kind && !!data.summary,
{message:'Submit either results or a shared top-level outcome, never both. When using results, put replaces and all other assessment fields inside each item.'})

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
export interface EventState extends EventSnapshot {
  /** One retryable edition, at most three events with four conditions each. */
  assignment?:{runId:string;events:{eventId:string;conditions:Follow[]}[]}
}

// Recompute from the pre-investigation baseline, including on the third or
// later revision. A reader edit or a check from another edition invalidates it.
function stillAssigned(event:NewsEvent,runId:string,before:Follow,now:number,slots:Slots) {
  const follow=event.follows.find(f=>f.id===before.id)
  if (!follow || !active(follow,now,slots)) return false
  const last=event.checks.find(c=>c.runId===runId && appliesTo(c,follow.id))
  const expected={...before}
  if (last) advance(expected,last)
  return isDeepStrictEqual(follow,expected)
}

type Outcome=z.infer<typeof shared>

function submission(row:Outcome) {
  const notes=row.notes?.map(n=>citationNote.parse(n))
  // Only the extra learning fields need a digest. Older citation-only
  // assessments can still be compared without knowing these fields.
  const extra=notes?.length && !isDeepStrictEqual(row.notes,notes)
  return {
    kind:row.kind,summary:row.summary,
    ...(row.replaces && {replaces:row.replaces}),
    ...(row.delta && {delta:row.delta}),...(row.unresolved && {unresolved:row.unresolved}),
    sources:[...new Set(row.sources ?? [])],
    ...(notes?.length && {notes}),
    ...(extra && {noteDigest:createHash('sha256').update(JSON.stringify(row.notes!.toSorted(byHref))).digest('hex')}),
  }
}

function byHref(a:{href:string},b:{href:string}) {
  return a.href<b.href ? -1 : a.href>b.href ? 1 : 0
}

function identical(check:EventCheck,ids:string[],data:ReturnType<typeof submission>) {
  return check.kind===data.kind && check.summary===data.summary && check.replaces===data.replaces &&
    check.delta===data.delta && check.unresolved===data.unresolved &&
    isDeepStrictEqual(check.conditionIds.toSorted(),ids.toSorted()) &&
    isDeepStrictEqual(check.sources.toSorted(),data.sources.toSorted()) &&
    check.noteDigest===data.noteDigest && isDeepStrictEqual(check.notes?.toSorted(byHref),data.notes?.toSorted(byHref))
}

export interface CheckResult {
  ok:boolean;status:string;message:string;checkId?:string;changeId?:string;duplicate?:boolean
  results?:{conditionIds:string[];checkId:string;kind:EventCheck['kind'];changeId?:string;duplicate?:boolean}[]
}

function receipt(checks:EventCheck[],replayed:Set<EventCheck>):CheckResult {
  const duplicate=checks.length>0 && replayed.size===checks.length
  const results=checks.map(c=>({
    conditionIds:[...c.pendingFor ?? c.conditionIds],checkId:c.id,kind:c.kind,...(c.pending && {changeId:c.id}),
    ...(!duplicate && replayed.has(c) && {duplicate:true}),
  }))
  const only=results.length===1 ? results[0] : undefined
  return {
    ok:true,status:only?.kind ?? 'recorded',results,
    ...(only && {checkId:only.checkId}),...(only?.changeId && {changeId:only.changeId}),...(duplicate && {duplicate:true}),
    message:duplicate?'这些结果已保存，未重复记录。':results.some(r=>r.changeId)
      ? '已记录待刊变化。交稿时按实际报道内容提供 eventId 和对应的 changeIds。'
      : '已记录核查结果，未新增待刊变化。',
  }
}

export class EventPlanner {
  private readonly recent=new Map<string,number>()
  private readonly selections=new Map<string,{key:string;plan:EventPlan;slots:Slots;conditions:Map<string,Follow[]>}>()
  private readonly queue=new Map<string,{turn:number;shown:boolean}>()
  private round=0
  private order=0

  assignment(runId:string) {
    const {conditions}=this.selections.get(runId)!
    return {runId,events:Array.from(conditions,([eventId,conditions])=>({eventId,conditions}))}
  }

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

  choose(state:EventState,runId:string,slotId:Slots,fields:SettingsFields,now:number):EventPlan {
    const key=JSON.stringify([state.version,now,slotId,fields.scope,fields.topics,fields.regions])
    const prior=this.selections.get(runId)
    if (prior?.key===key) return structuredClone(prior.plan)
    const original=state.assignment?.runId===runId
      ? new Map(state.assignment.events.map(e=>[e.eventId,e.conditions]))
      : undefined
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
      if (original) {
        const conditions=original.get(event.id)?.filter(f=>stillAssigned(event,runId,f,now,slotId))
        if (conditions?.length) candidates.push({event,conditions,score:0})
        continue
      }
      if (done) continue // legacy edition without a pre-check scheduling snapshot
      const conditions=enabled.filter(f=>f.nextAt<=now)
        .sort((a,b)=>urgency(b,now)-urgency(a,now) || a.nextAt-b.nextAt).slice(0,conditionLimit)
      if (!conditions.length) continue
      candidates.push({event,conditions,score:urgency(conditions[0],now)+(related?1:0)})
    }
    for(const id of this.queue.keys()) if(!live.has(id)) this.queue.delete(id)
    const order=original ? Array.from(original.keys()) : prior?.plan.checks.map(c=>c.eventId) ?? []
    const pinned=new Map(order.map((id,index)=>[id,index]))
    const slots=candidates.sort((a,b)=>(pinned.get(a.event.id) ?? checkLimit)-(pinned.get(b.event.id) ?? checkLimit) ||
      b.score-a.score ||
      (this.recent.get(a.event.id) ?? 0)-(this.recent.get(b.event.id) ?? 0) ||
      a.conditions[0].nextAt-b.conditions[0].nextAt || a.event.id.localeCompare(b.event.id))
      .slice(0,original ? checkLimit : Math.max(0,checkLimit-spent))
    const selected=original ?? new Map<string,Follow[]>()
    const checks=slots.map(({event,conditions})=>{
      if(!pinned.has(event.id)) this.recent.set(event.id,++this.order)
      if (!original) selected.set(event.id,structuredClone(conditions))
      const recorded=event.checks.filter(c=>c.runId===runId).flatMap(c=>{
        const applicable=conditions.filter(f=>appliesTo(c,f.id))
        return applicable.length ? [{checkId:c.id,kind:c.kind,summary:c.summary,
          conditionIds:applicable.map(f=>f.id),conditionLabels:applicable.map(f=>f.condition),
          ...(c.pending && {changeId:c.id})}] : []
      })
      const remaining=conditions.filter(f=>!recorded.some(c=>c.conditionIds.includes(f.id)))
      const latest=event.checks.find(c=>c.conditionIds.length>1 && remaining.some(f=>appliesTo(c,f.id))
        && ['baseline','progress','met','correction'].includes(c.kind))
      const last=event.stories[0]
      return {
        eventId:event.id,name:event.name,
        conditions:remaining.map(f=>context(event,f)),
        ...(recorded.length && {recorded}),
        ...(latest && {latest:latest.summary,latestConditionIds:remaining.filter(f=>appliesTo(latest,f.id)).map(f=>f.id)}),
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
    this.selections.set(runId,{key,plan,conditions:selected,slots:slotId})
    if (this.selections.size>16) this.selections.delete(this.selections.keys().next().value!)
    return structuredClone(plan)
  }

  record(state:EventState,runId:string,input:unknown,now:number):CheckResult {
    const invalid=(message:string)=>({ok:false,status:'invalid',message})
    const data=eventCheckSchema.safeParse(input).data
    if (!data || !runId) return invalid('请核对事件 ID、核实结果与公开链接格式。')
    const event=state.events.find(e=>e.id===data.eventId)
    if (!event) return invalid('未找到对应的追踪事件。')
    const selection=this.selections.get(runId)
    const prior=event.checks.filter(c=>c.runId===runId)
    const proposed=selection?.conditions.get(event.id)
    const reserved=state.assignment?.runId===runId
      ? state.assignment.events.find(e=>e.eventId===event.id)?.conditions : undefined
    const assigned=proposed ?? reserved
    if (!proposed && !prior.length) return invalid('此事件不在本期核查清单内。')
    const checks:EventCheck[]=[]
    const replayed=new Set<EventCheck>()
    const checked=new Set<string>()
    let similar=false
    for (const row of checkOutcomes(data)) {
      // On restart an identical replay may arrive before the next plan is
      // rendered. A new write still requires the live assignment below.
      const ids=row.conditionIds ?? assigned?.map(f=>f.id) ?? prior.flatMap(c=>c.pendingFor ?? c.conditionIds)
      const conditions=event.follows.filter(f=>ids.includes(f.id))
      if (!ids.length || conditions.length!==ids.length || ids.some(id=>checked.has(id))) return invalid('追踪条件重复或不存在。')
      for (const id of ids) checked.add(id)
      if (row.kind!=='failed' && !row.sources?.length) return invalid('核实结果需要公开来源。无法核实时请提交 failed。')
      if (row.notes && new Set(row.notes.map(n=>n.href)).size!==row.notes.length) {
        return invalid('同一条件的同一来源请合并标注。')
      }
      if (row.notes?.some(n=>!row.sources?.includes(n.href) || n.reading==='title' || n.reading==='blocked')) {
        return invalid('只标注本次已核实的正文来源。')
      }
      if (row.kind==='correction' && !event.stories.length) return invalid('此事件尚无可回链的旧报道。')
      const current=prior.filter(c=>ids.some(id=>appliesTo(c,id)))
      const old=current.length===1 ? current[0] : undefined
      const facts=submission(row)
      const replay=old && identical(old,ids,facts) && ids.every(id=>appliesTo(old,id))
      const offered=selection?.plan.checks.some(c=>c.eventId===event.id)
      const eligible=conditions.every(f=>{
        // Older editions have no saved baseline. Never infer one for a write.
        if (!assigned) return replay && active(f,now,selection?.slots)
        const before=assigned.find(p=>p.id===f.id)
        return before && stillAssigned(event,runId,before,now,selection?.slots)
      })
      if (!eligible || (!replay && (!proposed || !offered))) {
        return invalid('追踪条件已变化、过期或不在本期核查清单内，请重新核对。')
      }
      if (replay) {
        replayed.add(old)
        checks.push(old)
        continue
      }
      if (row.replaces || current.length) {
        if (!old || old.reportedStoryId || old.id!==row.replaces || !ids.every(id=>appliesTo(old,id))) {
          return {...receipt(current,new Set()),ok:false,status:'conflict',
            message:'本批未保存。请核对当前结果，修订时按条件提供 replaces 和对应的最新 checkId，未查项单独提交。'}
        }
      }
      const check:EventCheck={
        id:randomUUID(),runId,checkedAt:now,...facts,
        conditionIds:conditions.map(f=>f.id),conditionLabels:conditions.map(f=>f.condition),
        pending:['progress','met','correction'].includes(row.kind),
      }
      // A return to a previous state may use the same words. A text match
      // warrants review, but does not overrule the verified editorial judgment.
      if (check.pending && !similar) {
        const summary=evidenceKey(row.summary)
        similar=event.checks.some(c=>c.kind!=='failed' && ids.some(id=>appliesTo(c,id)) && evidenceKey(c.summary)===summary)
      }
      checks.push(check)
    }
    const result=receipt(checks,replayed)
    if (result.duplicate) return result
    // Validate the entire batch before changing any shared result or interval.
    const updates=checks.filter(c=>!replayed.has(c))
    for (const check of updates) {
      if (check.replaces) {
        const old=prior.find(c=>c.id===check.replaces)!
        old.pendingFor=(old.pendingFor ?? old.conditionIds).filter(id=>!check.conditionIds.includes(id))
        if (!old.pendingFor.length) old.pending=false
      }
      for (const id of check.conditionIds) {
        const follow=event.follows.find(f=>f.id===id)!
        follow.unchangedCount=proposed!.find(f=>f.id===id)!.unchangedCount
        advance(follow,check)
      }
    }
    event.checks.unshift(...updates)
    if (state.assignment?.runId!==runId) state.assignment=this.assignment(runId)
    if (similar) result.message+=' 同一条件曾出现相同摘要，刊登前请确认事实差异。'
    return result
  }
}
