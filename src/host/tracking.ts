import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type { CheckPreview, EventPreview, EventResult } from '../events.ts'
import type { CheckResult } from './event-plan.ts'
import { eventActionSchema, eventCheckSchema, type EventService } from './events.ts'
import { registerDataHttp } from './http.ts'
import type { Newsroom } from './newsroom.ts'
import { SettingsError, type SettingsService } from './settings.ts'
import { registerUserTool,reviewData } from './user-tool.ts'
import { citationFields, parseWithCitations } from './source-notes.ts'
import { receipt,toolOutput } from './receipt.ts'

// A shared check can be both recent and the latest for multiple conditions.
// Give the agent the text once, and short previews only outside the window.
function eventView({id,follows,checks,...event}:EventPreview) {
  const detailed=new Set(checks.map(c=>c.id))
  const previews=new Map<string,CheckPreview>()
  function reference(check:CheckPreview) {
    if(!detailed.has(check.id)) previews.set(check.id,check)
    return check.id
  }
  return {
    eventId:id,...event,
    follows:follows.map(({id,latestCheck,latestPending,...follow})=>({
      followId:id,...follow,
      ...(latestCheck && {latestCheckId:reference(latestCheck)}),
      ...(latestPending && {latestPendingId:reference(latestPending)}),
    })),
    checks:checks.map(({id,...check})=>({checkId:id,...check})),
    ...(previews.size && {previews:Array.from(previews.values(),({id,...check})=>({checkId:id,...check}))}),
  }
}

function followResult({event,events,...result}:EventResult) {
  return {...result,...(event && {event:eventView(event)}),...(events && {events:events.map(eventView)})}
}

const followStatus='Tracking state: active, paused or permanently stopped. Also check until for expiry.'
const kind='Baseline, unchanged, repost, progress, met condition, published correction or failed verification.'
const followFields={
  ...citationFields,
  ok:'Request succeeded.',status:'Read, write or rejection status.',message:'Result and any next step.',
  version:'Current tracking revision required for writes.',
  events:'Tracked events in this page.',event:'Selected or updated event.',matches:'Ambiguous matches. Ask before choosing.',
  eventId:'Event ID.',name:'Event name.',aliases:'Alternate event names or URLs.',
  follows:'Tracking conditions.',followId:'Follow ID for managing this condition.',condition:'Requested development.',
  'event.follows[].status':followStatus,'events[].follows[].status':followStatus,
  priority:'Scheduling priority.',slotId:'Only check in this briefing slot.',intervalDays:'Explicit interval in days.',
  milestone:'Target date and time with zone.',until:'Expiry date and time with zone.',
  createdAt:'Follow creation, epoch ms.',nextAt:'Earliest check, epoch ms. No guarantee of coverage.',
  lastCheckedAt:'Last check, epoch ms.',unchangedCount:'Consecutive unchanged or repost checks.',
  pendingCount:'Pending changes for this condition.',latestCheckId:'Latest applicable check in checks or previews.',
  latestPendingId:'Latest pending check if different from latestCheckId.',
  checks:'Recent effective assessments.',previews:'Earlier assessments referenced by follows, with shortened summaries.',
  checkId:'Assessment ID.',runId:'Edition that made this assessment.',checkedAt:'Check time, epoch ms.',
  conditionIds:'Original follow IDs.',conditionLabels:'Original condition texts in the same order.',
  sharedConditionIds:'Original follow IDs sharing this assessment.',replaces:'Previous check ID revised in this edition.',
  kind,summary:'Verified facts and changes, or why verification failed.',unresolved:'Open questions.',
  sources:'Public evidence cited at check time.',pending:'Awaiting coverage, subject to active conditions.',
  pendingFor:'Still applicable follow IDs. If absent, all original IDs apply.',reportedStoryId:'Story that covered this result.',
  stories:'Recent published stories.',storyId:'Published story ID.',issueId:'Published issue ID.',
  title:'Story headline.',topic:'Story topic.',publishedAt:'Publication time, epoch ms.',
  previousId:'Earlier story ID.',correction:'Published correction.',
}

function renderFollow(_:unknown,result:ReturnType<typeof followResult>) {
  if(result.events?.length===0) return 'No tracked events on this page. Current tracking version: '+result.version+'.'
  if(!result.ok && !result.matches) return 'Tracking request rejected ('+result.status+'). '+result.message+' Current tracking version: '+result.version+'.'
  return receipt(result,followFields)
}

function renderCheck(_:unknown,result:CheckResult) {
  if(!result.results?.length) return 'No checks saved ('+result.status+'). '+result.message
  if(result.ok && result.results.length===1) {
    const row=result.results[0]
    return [
      result.duplicate?'Already recorded.':'Check saved.',
      'Condition IDs: '+row.conditionIds.join(', ')+'.',
      row.kind==='failed'?'Verification failed.':'Assessment: '+row.kind+'.',
      'For revisions use checkId '+row.checkId+'.',
      row.changeId?'Pending, not published. Include changeId '+row.changeId+' in changeIds only if covered.':'No pending change.',
      result.message,
    ].join(' ')
  }
  return receipt(result,{
    ok:'Whole batch accepted.',status:'Batch status or conflict. No writes on conflict.',message:'Result and next steps.',
    checkId:'Current check ID for revision.',changeId:'Current pending ID, not publication.',
    results:result.ok?'Recorded assessments in submission order.':'Current conflicting assessments. No changes saved.',
    conditionIds:'Applicable assigned condition IDs.',kind,
    duplicate:'All checks already recorded.','results[].duplicate':'This entry was already recorded.',
  })
}

export function registerTracking(ctx:Context,events:EventService,room:Newsroom,settings?:SettingsService) {
  const apply=async(input:unknown,signal?:AbortSignal,verify?:()=>void)=>{
    const data=eventActionSchema.safeParse(input).data
    if (!data) throw new SettingsError(400,'请核对追踪目标、条件或日期。')
    if (data.slotId && !settings?.read().slots.some(s=>s.id===data.slotId)) throw new SettingsError(400,'未找到指定时段，请重新选择。')
    if (data.action!=='list' && data.action!=='get' && data.version===undefined) {
      throw new SettingsError(400,'请先 list 或 get 并传入最新 version。')
    }
    return events.action(data,signal,verify)
  }
  ctx.inject(['webServer'],scope=>registerDataHttp(scope,'events',()=>events.snapshot(),async input=>{
    const result=await apply(input)
    if (!result.ok) throw new SettingsError(result.status==='conflict'?409:400,result.message)
    return {...events.snapshot(),message:result.message,eventId:result.event?.id}
  },()=>events.version))

  registerUserTool(ctx,room,{
    name:'briefroom_follow',schema:eventActionSchema,
    description:'Reader requests only. Manage Briefroom event tracking. Even list and get are unavailable during editing. Assigned leads receive due conditions in the assignment and record findings via briefroom_check. For the reader, start with list or get. Copy its version to the top level of every write with this turn’s exact instruction as quote. On explicit request, add a previously unreported event by name and condition or use a published storyId. Handle each condition separately with update, pause, resume or stop. Use split with storyId to correct grouping. A status question does not authorize tracking.',
    confirm:args=>['split','stop'].includes(String(args.action)),
    review:args=>reviewData(ctx,'follow',args),
    apply:async(...args)=>followResult(await apply(...args)),render:renderFollow,
  })

  const inputSchema=eventCheckSchema.safeExtend({runId:z.string().min(1).describe('Current edition run ID from the assignment.')})
  const parameters=z.toJSONSchema(inputSchema,{io:'input',target:'draft-7'})
  delete parameters.$schema
  interface CheckCall {
    agent:{session:{id:string;header:{origin?:string}}}
    signal:AbortSignal
  }
  const tools:{register(definition:unknown):void}=ctx.get('tools')
  tools.register({
    name:'briefroom_check',host:'independent',parameters,
    description:'Assigned lead before publication only. Record investigated conditions in batches with runId, eventId and results. Each result lists conditionIds and returns a checkId, plus changeId if pending. To revise, set results[].replaces to the current checkId with full evidence for the affected conditions.',
    output:toolOutput(renderCheck),
    execute(input:unknown,{agent,signal}:CheckCall){
      if (agent.session.header.origin==='subagent') throw new Error('仅允许当期主编提交查证。')
      const {runId,...data}=parseWithCitations(inputSchema,input)
      return room.checkEvent(agent.session.id,runId,data,signal)
    },
  })
}
