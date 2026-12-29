import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { eventActionSchema, eventCheckSchema, type EventService } from './events.ts'
import { registerDataHttp } from './http.ts'
import type { Newsroom } from './newsroom.ts'
import { SettingsError, type SettingsService } from './settings.ts'
import { registerUserTool,reviewData } from './user-tool.ts'
import { parseWithCitations } from './source-notes.ts'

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
    apply,
  })

  const inputSchema=eventCheckSchema.safeExtend({runId:z.string().min(1)})
  const parameters=z.toJSONSchema(inputSchema,{io:'input',target:'draft-7'})
  delete parameters.$schema
  interface CheckCall {
    agent:{session:{id:string;header:{origin?:string}}}
    signal:AbortSignal
  }
  const tools:{register(definition:unknown):void}=ctx.get('tools')
  tools.register({
    name:'briefroom_check',host:'independent',parameters,
    description:'Assigned lead before publication only. Record investigated conditions from this edition’s assignment in one or more batches with runId, eventId and results. Each needs conditionId, kind, summary and fetched final URLs in sources unless failed. Each returns checkId, plus changeId if pending. To revise, set results[].replaces to the current checkId with full evidence. For a shared outcome omit results and use top-level fields with conditionIds.',
    output:{schema:{type:'object',additionalProperties:true},render:(_:unknown,value:unknown)=>[{type:'text',text:JSON.stringify(value)}]},
    execute(input:unknown,{agent,signal}:CheckCall){
      if (agent.session.header.origin==='subagent') throw new Error('仅允许当期主编提交查证。')
      const {runId,...data}=parseWithCitations(inputSchema,input)
      return room.checkEvent(agent.session.id,runId,data,signal)
    },
  })
}
