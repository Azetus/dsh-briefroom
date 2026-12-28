import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { eventActionSchema, eventCheckSchema, type EventService } from './events.ts'
import { registerDataHttp } from './http.ts'
import type { Newsroom } from './newsroom.ts'
import { SettingsError, type SettingsService } from './settings.ts'
import { registerUserTool } from './user-tool.ts'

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
    description:'管理简报室的事件追踪和条件。先 list 或 get。写入需本轮用户原文 quote 和最新 version。明确要求追踪从未报道的项目或事件可直接 add，传 name 和 condition，无须先出刊或搜索。报道用 storyId。多项条件分别操作。update 修改、pause 暂停、resume 恢复、stop 停止，split 按 storyId 拆分误归报道。仅询问现状不添加追踪。禁止采编或代他人写入。',
    confirm:args=>['split','stop'].includes(String(args.action)),
    review:({quote:_,...args})=>({kind:'ask',reason:'确认修改简报室追踪？ '+JSON.stringify(args)}),
    apply,
  })

  const inputSchema=eventCheckSchema.extend({runId:z.string().min(1)})
  const parameters=z.toJSONSchema(inputSchema,{io:'input',target:'draft-7'})
  delete parameters.$schema
  interface CheckCall {
    agent:{session:{id:string;header:{origin?:string}}}
    signal:AbortSignal
  }
  const tools:{register(definition:unknown):void}=ctx.get('tools')
  tools.register({
    name:'briefroom_check',host:'independent',parameters,
    description:'仅当期简报主编可记录追踪核查。每个到期事件仅提交一次，提供 runId、eventId、kind、summary 和来源终址 sources。未能核实填 failed。实质变化返回 changeId，可在本期或以后刊出。',
    output:{schema:{type:'object',additionalProperties:true},render:(_:unknown,value:unknown)=>[{type:'text',text:JSON.stringify(value)}]},
    execute(input:unknown,{agent,signal}:CheckCall){
      if (agent.session.header.origin==='subagent') throw new Error('仅允许当期主编提交查证。')
      const {runId,...data}=inputSchema.parse(input)
      return room.checkEvent(agent.session.id,runId,data,signal)
    },
  })
}
