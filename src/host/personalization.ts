import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { plain } from './interests.ts'
import type { Newsroom } from './newsroom.ts'

export const personalizationSchema=z.strictObject({
  action:z.literal('observe'),
  storyId:z.string().min(1).max(160),
  observation:plain(120),
})

export const observePrompt=[
  'Personalization is on. If this question clearly expresses a useful interest, you may call briefroom_personalization once before answering: action observe, one relevant storyId and a short observation in the reader’s language.',
  'Describe only the specific question angle, never a profile, private detail, source preference, quote, instruction or URL. Do not learn from prior turns, translations, corrections, fact checks, one-off tasks or tracking requests. Omit uncertain or ambiguous observations. Always answer even if learning fails.',
].join(' ')

interface Agent {id:string;session:{id:string;header:{origin?:string}}}
interface Host {
  on(event:'agent/inbox/claimed',listener:(event:{agent:Agent;message:{source:{kind:string;rpcId?:string;principal?:unknown}}})=>void):void
  on(event:'session/event',listener:(session:{id:string},event:{type:string})=>void):void
}

export function registerPersonalization(ctx:Context,room:Newsroom) {
  const parameters=z.toJSONSchema(personalizationSchema,{io:'input',target:'draft-7'})
  delete parameters.$schema
  const host=ctx as unknown as Host
  // A Q&A session is reused across turns and also open in native DSH.
  // An old observation must never be attached to whichever turn is active.
  const claims=new Map<string,{agent:Agent;requestId:string}>()
  host.on('agent/inbox/claimed',({agent,message:{source}})=>{
    claims.delete(agent.id)
    if(source.kind==='user' && source.rpcId && source.principal===undefined && room.isLearningQuestion(agent.id,source.rpcId)) {
      claims.set(agent.id,{agent,requestId:source.rpcId})
    }
  })
  host.on('session/event',(session,event)=>{
    if(event.type==='turn/end' || event.type==='turn/start') claims.delete(session.id)
  })
  const tools:{register(tool:unknown):void}=ctx.get('tools')
  tools.register({
    name:'briefroom_personalization',host:'independent',parameters,
    description:'Optional, only in an assigned Briefroom Q&A with learning enabled. Observe one concrete angle of the current question with storyId and a short observation. Never profile the reader, store raw questions, private attributes, URLs or preferred channels. Skip if unsure.',
    output:{schema:{type:'object',additionalProperties:true},render:(_:unknown,value:unknown)=>[{type:'text',text:JSON.stringify(value)}]},
    async execute(input:unknown,{agent,signal}:{agent:Agent;signal:AbortSignal}) {
      signal.throwIfAborted()
      if(!agent || agent.session.header.origin==='subagent') throw new Error('Only the assigned Briefroom agent can use this tool.')
      const args=personalizationSchema.parse(input)
      const claim=claims.get(agent.id)
      if(claim?.agent!==agent) throw new Error('Only the current Briefroom question can be observed.')
      return room.observeQuestion(agent.id,claim.requestId,args.storyId,args.observation)
    },
  })
}
