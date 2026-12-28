import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { EventCheck, EventPlan, EventSnapshot, Follow, NewsEvent } from '../events.ts'
import type { SettingsFields } from '../settings.ts'
import { containsScope } from '../topics.ts'
import { normalized } from './event-actions.ts'
import { annotated,citationNote } from './source-notes.ts'

const day=86_400_000
const backoff=[1,3,7,14]
const checkLimit=3
const conditionLimit=4
const reference=z.string().trim().min(1).max(256)
export const eventCheckSchema=z.strictObject({
  notes:z.array(annotated).max(4).optional().describe('Optional channel and evidence notes for the same URLs as sources.'),
  eventId:reference,
  kind:z.enum(['baseline','unchanged','repost','progress','met','correction','failed'])
    .describe('Only progress, met (condition satisfied) and correction qualify as pending news. Distinguish a first baseline from unchanged facts, reposts or failed verification.'),
  summary:z.string().trim().min(1).max(600).describe('Verified facts, or why verification failed. Omit research steps.'),
  sources:z.array(z.url({protocol:/^https?$/}).max(4096).refine(href=>{
    const url=URL.parse(href)
    return url && /^https?:\/\//i.test(href) && !url.username && !url.password && !/[\s\\]/.test(href)
  })).max(4).optional().describe('Include at least one final public URL successfully fetched via web_fetch this run unless kind is failed.'),
  conditionIds:z.array(reference).min(1).max(conditionLimit).optional()
    .describe('IDs of the conditions actually checked. Omit to cover all candidate conditions. Submit once per event.'),
})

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
export interface CheckResult {ok:boolean;status:string;message:string;changeId?:string}

export class EventPlanner {
  private readonly recent=new Map<string,number>()
  private readonly selections=new Map<string,{key:string;plan:EventPlan;conditions:Map<string,Follow[]>}>()
  private order=0

  choose(state:EventSnapshot,runId:string,slotId:Slots,fields:SettingsFields,now:number):EventPlan {
    const key=JSON.stringify([state.version,Math.floor(now/60_000),slotId,fields.scope,fields.topics,fields.regions])
    const prior=this.selections.get(runId)
    if (prior?.key===key) return structuredClone(prior.plan)
    const candidates:Choice[]=[]
    const pending:Pending[]=[]
    let spent=0
    for (const event of state.events) {
      if (!event.follows.length) continue
      const done=event.checks.some(c=>c.runId===runId)
      if (done) spent++
      const enabled=event.follows.filter(f=>active(f,now,slotId))
      if (!enabled.length) continue
      const related=relevance(event,fields,now,slotId)
      if (!related && fields.scope==='only') continue
      const changes=event.checks.filter(c=>c.pending && enabled.some(f=>(c.pendingFor ?? c.conditionIds).includes(f.id)))
      // At most one story per event in an issue. Unselected changes stay visible.
      const rank=(change:EventCheck)=>change.kind==='correction'?2:change.kind==='met'?1:0
      const change=changes.sort((a,b)=>rank(b)-rank(a))[0]
      if (change) pending.push({event,check:change,rank:rank(change)})
      if (done) continue
      const conditions=enabled.filter(f=>f.nextAt<=now)
        .sort((a,b)=>urgency(b,now)-urgency(a,now) || a.nextAt-b.nextAt).slice(0,conditionLimit)
      if (!conditions.length) continue
      candidates.push({event,conditions,score:urgency(conditions[0],now)+(related?1:0)})
    }
    const slots=candidates.sort((a,b)=>b.score-a.score ||
      (this.recent.get(a.event.id) ?? 0)-(this.recent.get(b.event.id) ?? 0) ||
      a.conditions[0].nextAt-b.conditions[0].nextAt || a.event.id.localeCompare(b.event.id))
      .slice(0,Math.max(0,checkLimit-spent))
    const selected=new Map<string,Follow[]>()
    const checks=slots.map(({event,conditions})=>{
      this.recent.set(event.id,++this.order)
      selected.set(event.id,structuredClone(conditions))
      const latest=event.checks.find(c=>['baseline','progress','met','correction'].includes(c.kind))
      const last=event.stories[0]
      return {
        eventId:event.id,name:event.name,
        conditions:conditions.map(({id,condition,milestone})=>({id,condition,...(milestone && {milestone})})),
        ...(latest && {latest:latest.summary}),
        ...(last && {lastStoryId:last.storyId,lastTitle:last.title}),
      }
    })
    const plan={checks,pending:pending.sort((a,b)=>b.rank-a.rank || a.check.checkedAt-b.check.checkedAt)
      .slice(0,checkLimit+1).map(({event,check})=>({
        eventId:event.id,name:event.name,changeId:check.id,kind:check.kind,
        summary:check.summary,sources:[...check.sources],
        ...(event.stories.length && {previousId:event.stories[0].storyId}),
      }))}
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
    const prior=event.checks.find(c=>c.runId===runId)
    if (prior) return {ok:true,status:prior.kind,message:'本期已记录该事件，不重复提交。',
      ...(prior.pending && {changeId:prior.id})}
    const proposed=this.selections.get(runId)?.conditions.get(event.id)
    if (!proposed) return invalid('此事件不在本期核查清单内。')
    const ids=data.conditionIds ?? proposed.map(f=>f.id)
    const conditions=event.follows.filter(f=>ids.includes(f.id))
    if (new Set(ids).size!==ids.length || conditions.length!==ids.length ||
      conditions.some(f=>!isDeepStrictEqual(f,proposed.find(p=>p.id===f.id)) || !active(f,now,f.slotId))) {
      return invalid('追踪条件已变化、过期或不在本期核查清单内，请勿继续记录。')
    }
    if (data.kind!=='failed' && !data.sources?.length) return invalid('核实结果需要公开来源。无法核实时请提交 failed。')
    if(data.notes?.some(n=>!data.sources?.includes(n.href) || n.reading==='title' || n.reading==='blocked')) {
      return invalid('只标注本次已核实的正文来源。')
    }
    if (data.kind==='correction' && !event.stories.length) return invalid('此事件尚无可回链的旧报道。')
    const summary=evidenceKey(data.summary)
    const material=['progress','met','correction'].includes(data.kind)
    const duplicate=material && event.checks.some(c=>c.kind!=='failed' && evidenceKey(c.summary)===summary)
    const kind=duplicate?'repost':data.kind
    const check:EventCheck={
      id:randomUUID(),runId,checkedAt:now,conditionIds:ids,kind,summary:data.summary,
      sources:[...new Set(data.sources ?? [])],pending:material && !duplicate,
      ...(data.notes?.length && {notes:data.notes.map(n=>citationNote.parse(n))}),
    }
    for (const f of conditions) advance(f,check)
    event.checks.unshift(check)
    return {ok:true,status:kind,message:check.pending
      ?'已记录待刊变化。如本期选用，请交稿时同时填入 eventId 和 changeId。'
      :kind==='failed'?'已记录无法核实，后续会重新核查。':'已记录核查结果，无需重复刊登。',
      ...(check.pending && {changeId:check.id})}
  }
}
