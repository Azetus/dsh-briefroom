import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { appliesTo, type CheckPreview, type EventAction, type EventCheck, type EventPreview, type EventResult, type EventSnapshot, type Follow, type NewsEvent } from '../events.ts'

const id=z.string().trim().min(1).max(256)
const name=z.string().trim().min(1).max(300)
const date=z.iso.datetime({offset:true}).nullable().optional()
export const eventActionSchema=z.strictObject({
  action:z.enum(['list','get','add','update','pause','resume','stop','split'])
    .describe('List tracked events, get one, add or update a condition, pause, resume, permanently stop it, or split a story into a new event.'),
  version:z.number().int().nonnegative().optional().describe('Read the version with list or get before writing. Return that version with the write.'),
  eventId:id.optional().describe('Event ID from list, get or story search. All supplied IDs must agree.'),
  storyId:id.optional().describe('Published story ID from search or the reader’s selection. Required with a new name for split.'),
  followId:id.optional().describe('Condition ID from list or get. Required to manage one of several conditions. Omit for add.'),
  name:name.optional().describe('Event name or public URL for lookup without IDs, a new event on add or the new name on split.'),
  aliases:z.array(name.describe('Alternate event name or public URL.')).max(16).optional()
    .describe('Merge names on add. Replace the list on update, omit to keep it.'),
  condition:z.string().trim().min(1).max(600).optional().describe('Development the reader wants tracked. Defaults to material progress on add.'),
  priority:z.enum(['normal','high']).optional().describe('Scheduling priority. Normal by default, high for earlier review.'),
  slotId:id.nullable().optional().describe('Only check in this slot from briefroom_settings. Null for any slot, omit to keep.'),
  intervalDays:z.number().int().min(1).max(365).nullable().optional().describe('Check interval in days. Null for automatic backoff, omit to keep.'),
  milestone:date.describe('Milestone as an ISO date-time with zone. Null to remove, omit to keep.'),
  until:date.describe('Follow until this ISO date-time with zone. Null to remove, omit to keep.'),
  offset:z.number().int().nonnegative().optional().describe('For list only. Skip this many events.'),
})

export function normalized(text:string):string {
  const value=text.normalize('NFKC').trim()
  const url=URL.parse(value)
  if (url && /^https?:$/.test(url.protocol)) {
    url.hash=''
    return url.href.replace(/\/$/,'')
  }
  return value.toLowerCase().replace(/\s+/gu,' ')
}

function aliases(names:string[],primary:string) {
  const unique=new Map(names.map(n=>[normalized(n),n]))
  unique.delete(normalized(primary))
  return [...unique.values()].slice(0,16)
}
function empty(name:string,otherNames:string[]):NewsEvent {
  return {id:randomUUID(),name,aliases:aliases(otherNames,name),follows:[],stories:[],checks:[]}
}

function preview(check:EventCheck):CheckPreview {
  const {id,kind,checkedAt,pending,conditionIds}=check
  const chars=Array.from(check.summary)
  const summary=chars.length>140 ? chars.slice(0,139).join('')+'…' : check.summary
  return {id,kind,checkedAt,pending,summary,...(conditionIds.length>1 && {sharedConditionIds:[...conditionIds]})}
}

function compact(event:NewsEvent,count:number):EventPreview {
  // Show the effective results together. Superseded versions remain in the
  // reader's full timeline without crowding out other rounds in tool replies.
  const revised=new Set(event.checks.flatMap(c=>c.replaces ?? []))
  const effective=event.checks.filter(c=>!revised.has(c.id) || c.pendingFor?.length)
  let end=count
  while (end<effective.length && effective[end].runId===effective[end-1].runId) end++
  // A frequently checked condition must not hide another's latest result
  // or an older deferred update. Keep at most two short summaries per follow.
  const summaries=new Map<string,{latest:EventCheck;pendingCount:number;pending?:EventCheck}>()
  for(const check of effective) {
    for(const id of check.pendingFor ?? check.conditionIds) {
      const item=summaries.get(id) ?? {latest:check,pendingCount:0}
      if(check.pending) {
        item.pendingCount++
        item.pending ??= check
      }
      summaries.set(id,item)
    }
  }
  const follows=event.follows.map(f=>{
    const info=summaries.get(f.id)
    return {...f,pendingCount:info?.pendingCount ?? 0,
      ...(info && {latestCheck:preview(info.latest)}),
      ...(info?.pending && info.pending!==info.latest && {latestPending:preview(info.pending)}),
    }
  })
  const checks=effective.slice(0,end).map(({noteDigest:_,...check})=>check)
  return {...event,follows,stories:event.stories.slice(0,count),checks}
}

function lookup(state:EventSnapshot,command:EventAction) {
  const {eventId,storyId,followId,name,action}=command
  if (eventId || storyId || followId) {
    return state.events.filter(e=>(!eventId || eventId===e.id) &&
      (!storyId || e.stories.some(s=>s.storyId===storyId)) && (!followId || e.follows.some(f=>f.id===followId)))
  }
  if (!name) return []
  const keys=[name,...(action==='add' ? command.aliases ?? [] : [])].map(normalized)
  return state.events.filter(e=>[e.name,...e.aliases].some(n=>keys.includes(normalized(n))))
}

function configure(follow:Follow,command:EventAction,now:number) {
  const {intervalDays,milestone}=follow
  for (const key of ['slotId','intervalDays','milestone','until'] as const) {
    if (command[key]===null) delete follow[key]
    else if (command[key]!==undefined) Object.assign(follow,{[key]:command[key]})
  }
  if (command.priority) follow.priority=command.priority
  if (command.condition && command.condition!==follow.condition) {
    follow.condition=command.condition
    follow.unchangedCount=0
    delete follow.lastCheckedAt
    follow.nextAt=now
  } else if (follow.intervalDays!==intervalDays || follow.milestone!==milestone) {
    const due=follow.lastCheckedAt && follow.intervalDays
      ? follow.lastCheckedAt + follow.intervalDays*86_400_000 : now
    follow.nextAt=follow.milestone ? Math.min(due,Date.parse(follow.milestone)) : due
  }
}

// The caller commits a private copy only after all validators and the version check pass.
export function act(state:EventSnapshot,input:unknown,now:number):EventResult {
  const parsed=eventActionSchema.safeParse(input)
  const reply=(status:string,message:string,extra:Partial<EventResult>={}):EventResult=>({
    ok:['saved','unchanged','ok'].includes(status),status,message,version:state.version,...extra,
  })
  if (!parsed.success) return reply('invalid','请检查追踪参数和日期格式。')
  const command=parsed.data
  const {action,version,eventId,storyId,followId,name,condition}=command
  if (action==='list') {
    const offset=command.offset ?? 0
    const all=state.events.filter(e=>e.follows.length)
    return reply('ok','共 '+all.length+' 个追踪事件。每页最多 20 个，使用 offset 翻页。',{
      events:all.slice(offset,offset+20).map(e=>compact(e,1)),
    })
  }
  if (action!=='get' && version!==undefined && version!==state.version) {
    return reply('conflict','追踪列表已变化，请读取最新记录后再修改。')
  }
  const keys=[name,...command.aliases ?? []]
  if (keys.some(value=>{
    if (!value || !/^\w+:\/\//i.test(value)) return false
    const url=URL.parse(value)
    return !url || url.username || url.password || !/^https?:$/.test(url.protocol)
  })) return reply('invalid','链接必须是没有登录凭据的公开 HTTP(S) 地址。')
  const found=lookup(state,command)
  if (found.length>1) return reply('ambiguous','有多个同名事件，请确认后按 eventId 选择。',{
    matches:found.map(({id,name})=>({eventId:id,name})),
  })
  let event=found[0]
  if (!event) {
    if (action!=='add' || eventId || storyId || followId || !name) return reply('not_found','找不到指定事件、追踪项或正式报道。')
    event=empty(name,command.aliases ?? [])
    state.events.unshift(event)
  }
  const changed=(message:string)=>reply('saved',message,{event:compact(event,6)})
  if (action==='get') return reply('ok','已读取事件与追踪条件。',{event:compact(event,8)})
  if (action==='split') {
    if (!storyId || !name) return reply('invalid','拆分报道需要 storyId 和新事件名称。')
    const story=event.stories.find(s=>s.storyId===storyId)!
    if (event.stories.length===1 && !event.follows.length) return reply('invalid','这篇报道已单独成事件。')
    event.stories=event.stories.filter(s=>s!==story)
    for (const check of event.checks) {
      if (check.reportedStoryId!==storyId) continue
      delete check.reportedStoryId
      check.pending=event.follows.some(f=>f.status!=='stopped' && appliesTo(check,f.id))
    }
    const detached=empty(name,command.aliases ?? [])
    detached.stories.push(story)
    state.events.unshift(detached)
    return reply('saved','已将此报道单独归入新事件。原刊内容和原有追踪条件保留。',{event:detached})
  }
  if (action==='add') {
    if (followId) return reply('invalid','新增条件时请按 eventId 选择事件，不传 followId。')
    const text=condition ?? '有实质进展时报道'
    const duplicate=event.follows.find(f=>f.status!=='stopped' && normalized(f.condition)===normalized(text)
      && f.slotId===(command.slotId ?? undefined))
    event.aliases=aliases([...event.aliases,...(name?[name]:[]),...command.aliases ?? []],event.name)
    if (duplicate) return changed(duplicate.status==='paused'
      ? '该追踪已暂停。需要重新启用时请恢复原追踪。' : '已有相同追踪条件，未重复创建。')
    const follow:Follow={id:randomUUID(),condition:text,status:'active',priority:'normal',
      createdAt:now,nextAt:now,unchangedCount:0}
    configure(follow,command,now)
    if (follow.until && Date.parse(follow.until)<=now) return reply('invalid','追踪截止时间已过，请确认日期。')
    event.follows.push(follow)
    return changed('已加入追踪。到期后会在符合条件的手动或定时采编中轮候核查。未创建独立定时任务。')
  }
  const choices=event.follows.filter(f=>followId ? f.id===followId : f.status!=='stopped')
  if (!choices.length) return reply('not_found','找不到对应的追踪条件。')
  if (choices.length>1) return reply('ambiguous','这个事件有多项条件，请按 followId 选择。',{
    matches:choices.map(f=>({followId:f.id,condition:f.condition})),
  })
  const follow=choices[0]
  if (follow.status==='stopped' && action!=='stop') return reply('invalid','追踪已停止，需要继续时请重新添加条件。')
  if (action==='pause') follow.status='paused'
  if (action==='stop') follow.status='stopped'
  if (action==='resume' && follow.status==='paused') {
    if (follow.until && Date.parse(follow.until)<=now) return reply('invalid','追踪已过期，请先调整截止时间。')
    follow.status='active'
    follow.nextAt=now
  }
  if (action==='stop' || (action==='update' && condition && condition!==follow.condition)) {
    for (const check of event.checks) {
      if (!appliesTo(check,follow.id)) continue
      check.pendingFor=(check.pendingFor ?? check.conditionIds).filter(id=>id!==follow.id)
      if (!check.pendingFor.length) check.pending=false
    }
  }
  if (action==='update') {
    configure(follow,command,now)
    if (event.follows.some(f=>f!==follow && f.status!=='stopped' && f.slotId===follow.slotId &&
      normalized(f.condition)===normalized(follow.condition))) return reply('invalid','此事件已有相同追踪条件。')
    if (command.aliases) event.aliases=aliases(command.aliases,event.name)
  }
  return changed(({pause:'已暂停追踪。',resume:'已恢复追踪。',stop:'已停止追踪，保留历史记录。',update:'已更新追踪条件。'})[action])
}
