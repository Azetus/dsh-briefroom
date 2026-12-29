import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type { Story } from '../client/issues.ts'
import { appliesTo, maxStoryChanges, type EventSnapshot, type EventResult, type NewsEvent } from '../events.ts'
import type { SettingsFields } from '../settings.ts'
import type { Published } from '../shared.ts'
import { act, normalized } from './event-actions.ts'
import { EventPlanner, publishable, type EventState, type Slots } from './event-plan.ts'
import { citationNote } from './source-notes.ts'

export { eventActionSchema } from './event-actions.ts'
export { eventCheckSchema } from './event-plan.ts'

const str=z.string()
const time=z.number().nonnegative()
const follow=z.strictObject({
  id:str,condition:str,status:z.enum(['active','paused','stopped']),priority:z.enum(['normal','high']),
  slotId:str.optional(),intervalDays:z.number().int().positive().optional(),milestone:str.optional(),until:str.optional(),
  createdAt:time,nextAt:time,lastCheckedAt:time.optional(),unchangedCount:z.number().int().nonnegative(),
})
const check=z.strictObject({
  id:str,runId:str,checkedAt:time,conditionIds:z.array(str).min(1),conditionLabels:z.array(str).min(1),
  kind:z.enum(['baseline','unchanged','repost','progress','met','correction','failed']),
  summary:str,sources:z.array(citationNote),pending:z.boolean(),pendingFor:z.array(str).optional(),reportedStoryId:str.optional(),
  replaces:str.optional(),noteDigest:str.optional(),
  unresolved:str.optional(),
}).refine(c=>c.conditionIds.length===c.conditionLabels.length,'Each condition needs its original text.')
const story=z.strictObject({
  storyId:str,issueId:str,title:str,topic:str,publishedAt:time,previousId:str.optional(),correction:str.optional(),
})
const schema=z.strictObject({
  version:z.number().int().nonnegative(),
  assignment:z.strictObject({
    runId:str,events:z.array(z.strictObject({eventId:str,conditions:z.array(follow)})),
  }).optional(),
  events:z.array(z.strictObject({
    id:str,name:str,aliases:z.array(str),follows:z.array(follow),checks:z.array(check),stories:z.array(story),
  })),
}) satisfies z.ZodType<EventState>

// Tracking conditions, checks and edits to story membership share one revision.
// Full articles and their immutable receipts remain in the issues domain.
const spec={
  name:'briefroom_events',version:1,tables:{},
  global:{initial:{version:0,events:[]},schema},
}
interface Domain {
  global:{ get():EventState;set(next:EventState):Promise<void> }
  close():Promise<void>
}
export async function openEvents(ctx:Context) {
  const storage:{open(specification:typeof spec):Promise<Domain>}=ctx.get('storageDomain')
  return new EventService(await storage.open(spec))
}

function index(state:EventSnapshot) {
  const events=new Map<string,NewsEvent>()
  const stories=new Map<string,NewsEvent>()
  for (const event of state.events) {
    events.set(event.id,event)
    for (const ref of event.stories) stories.set(ref.storyId,event)
  }
  return {events,stories}
}

function changes(story:Story) {
  return story.changeIds ?? (story.changeId ? [story.changeId] : [])
}

function append(state:EventSnapshot,issues:Published[]) {
  const {events,stories}=index(state)
  const modified=new Set<NewsEvent>()
  for (const issue of issues.toSorted((a,b)=>a.publishedAt-b.publishedAt)) {
    for (const story of issue.stories) {
      // An explicit split is authoritative over the old publication's eventId.
      if (stories.has(story.id)) continue
      const previousId=story.link?.id
      const id=(previousId && stories.get(previousId)?.id) || story.eventId || story.id
      let event=events.get(id)
      if (!event) {
        event={id,name:story.title,aliases:[],follows:[],checks:[],stories:[]}
        events.set(id,event)
        state.events.push(event)
      }
      event.stories.push({storyId:story.id,issueId:issue.id,title:story.title,topic:story.topic,
        publishedAt:issue.publishedAt,...(previousId && {previousId}),...(story.correction && {correction:story.correction})})
      stories.set(story.id,event)
      modified.add(event)
      for (const changeId of changes(story)) {
        const check=event.checks.find(c=>c.id===changeId)
        if (!check?.pending) continue
        check.pending=false
        check.reportedStoryId=story.id
        // An update must not reset the quiet period of unrelated conditions.
        for (const f of event.follows) {
          if (appliesTo(check,f.id) && !f.intervalDays && f.lastCheckedAt && issue.publishedAt>f.lastCheckedAt) {
            f.nextAt=Math.min(f.nextAt,issue.publishedAt+86_400_000)
          }
        }
      }
    }
  }
  for (const event of modified) event.stories.sort((a,b)=>b.publishedAt-a.publishedAt)
  return modified.size>0
}

export class EventService {
  private readonly domain:Domain
  private readonly now:()=>number
  private state:EventState
  private catalog:ReturnType<typeof index>
  private pending=Promise.resolve()
  private readonly planner=new EventPlanner()
  private dirty=false

  constructor(domain:Domain,now:()=>number=Date.now) {
    this.domain=domain
    this.now=now
    this.state=schema.parse(domain.global.get())
    this.catalog=index(this.state)
  }

  snapshot():EventSnapshot { return {version:this.version,events:structuredClone(this.state.events)} }
  get version() { return this.state.version }
  eventFor(storyId:string) { return this.catalog.stories.get(storyId)?.id }
  // Saved stories must not bypass explicit pauses, stops, scope or backoff.
  followedIds() { return this.state.events.filter(e=>e.follows.length).map(e=>e.id) }
  has(eventId:string) { return this.catalog.events.has(eventId) }
  hasCheck(eventId:string,runId:string,checkId?:string) {
    return !!this.catalog.events.get(eventId)?.checks.some(c=>c.runId===runId &&
      (!checkId || (c.id===checkId && (c.pendingFor ?? c.conditionIds).length>0)))
  }
  hasPending(eventId:string,changeId:string,slots:Slots) {
    const event=this.catalog.events.get(eventId)
    return !!event?.checks.some(c=>c.id===changeId && publishable(event,c,this.now(),slots))
  }

  private serial<T>(fn:()=>Promise<T>) {
    const work=this.pending.then(fn)
    this.pending=work.then(()=>{},()=>{})
    return work
  }

  private async commit(draft:EventState,published=false) {
    draft.version=this.version+1
    try {
      await this.domain.global.set(draft)
      this.dirty=false
    } catch (error) {
      // Once the issue is durable its publication receipt wins. Retain the
      // repaired index for the next write or rebuild it on the next load.
      if (!published) throw error
      this.dirty=true
    }
    this.state=draft
    this.catalog=index(draft)
  }

  action(input:unknown,signal?:AbortSignal,verify?:()=>void):Promise<EventResult> {
    return this.serial(async()=>{
      signal?.throwIfAborted()
      verify?.()
      const draft=structuredClone(this.state)
      const result=act(draft,input,this.now())
      if (result.status==='saved') {
        if (isDeepStrictEqual(this.state,draft)) result.status='unchanged'
        else await this.commit(draft)
        result.version=this.version
      }
      return structuredClone(result)
    })
  }

  plan(runId:string,slotId:Slots,fields:SettingsFields,now=this.now()) {
    return this.planner.choose(this.state,runId,slotId,fields,now)
  }

  // Only the current edition can be retried. Capture its original assignments
  // before dispatch, without changing the reader-visible revision or schedule.
  reserve(runId:string,slotId:Slots,fields:SettingsFields) {
    return this.serial(async()=>{
      if (this.state.assignment?.runId===runId) return
      this.plan(runId,slotId,fields)
      const assignment=this.planner.assignment(runId)
      const draft={...this.state,assignment}
      await this.domain.global.set(draft)
      this.state=draft
    })
  }

  check(runId:string,input:unknown,signal?:AbortSignal,verify?:()=>void) {
    return this.serial(async()=>{
      signal?.throwIfAborted()
      verify?.()
      const draft=structuredClone(this.state)
      const result=this.planner.record(draft,runId,input,this.now())
      // A duplicate is already durable. The check kind 'unchanged' is also
      // used for a genuine negative lookup, so compare the records themselves.
      if (result.ok && !isDeepStrictEqual(this.state,draft)) await this.commit(draft)
      return result
    })
  }

  validate(stories:Story[],slots?:Slots) {
    // Distinct stories may share a timeline. Only explicit update claims consume pending records.
    const claimed=new Set<string>()
    for (const story of stories) {
      const previous=story.link && this.eventFor(story.link.id)
      if (story.link && !previous) throw new Error('前情报道不存在，请重新检索后提交。')
      const id=story.eventId ?? previous ?? story.id
      const event=this.catalog.events.get(id)
      if (previous && previous!==id) throw new Error('前情报道已属于其他事件，请核对归属。')
      if (!event && id!==story.id) throw new Error('找不到这个事件，请使用已有 eventId 或省略。')
      if (!event && this.state.events.some(e=>e.follows.some(f=>f.status==='active') &&
          [e.name,...e.aliases].some(n=>normalized(n)===normalized(story.title)))) {
        throw new Error('同名事件已在追踪，请核对已有 eventId 后交稿。')
      }
      if (event?.stories.length && !previous) throw new Error('此事件有已刊报道，请提供真实的 previousId。')
      if (story.correction && !previous) throw new Error('更正需要回链原报道。')
      const ids=changes(story)
      if (story.changeIds && (story.changeId!==undefined || !ids.length || ids.length>maxStoryChanges || new Set(ids).size!==ids.length)) {
        throw new Error('请使用 changeId 或不重复的 changeIds，不能同时填写。')
      }
      if (ids.length && !story.eventId) throw new Error('关联待刊进展时必须提供 eventId。')
      for (const changeId of ids) {
        if (claimed.has(changeId)) throw new Error('同一 changeId 只能关联本期的一篇报道，请核对待刊进展。')
        const change=event?.checks.find(c=>c.id===changeId)
        if (!event || !change || !publishable(event,change,this.now(),slots)) {
          throw new Error('找不到该待刊变化。请核对 changeId、时段及追踪是否已暂停或到期。')
        }
        if (change.kind==='correction' && !story.correction) throw new Error('更正需要填写 correction 并回链原报道。')
        claimed.add(changeId)
      }
    }
  }

  reconcile(issues:Published[]) {
    return this.serial(async()=>{
      const draft=structuredClone(this.state)
      if (append(draft,issues)) await this.commit(draft,true)
      else if (this.dirty) {
        await this.domain.global.set(draft)
        this.dirty=false
      }
    })
  }

  transactPublication(issue:Published,save:()=>Promise<void>) {
    return this.serial(async()=>{
      this.validate(issue.stories,issue.coverage?.map(c=>c.slotId) ?? issue.slotId)
      const draft=structuredClone(this.state)
      const changed=append(draft,[issue])
      await save()
      if (changed) await this.commit(draft,true)
    })
  }

  async close() {
    await this.pending
    try {
      if (this.dirty) await this.domain.global.set(this.state)
    } finally { await this.domain.close() }
  }
}
