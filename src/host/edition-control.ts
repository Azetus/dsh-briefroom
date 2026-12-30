import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'

export interface Input {
  id:string
  source:{kind:string;rpcId?:string;senderSessionId?:string}
}

export interface Editor {
  id:string
  session:{id:string;seq:number}
  status:'running'|'idle'
  inbox:{nextTurn:Input[];nextStep?:Input[];remove(id:string):boolean}
  whenIdle():Promise<void>
  wake?():void
  inject?(message:ReturnType<typeof contextMessage>):void
}

type Outcome='failed'|'stopped'|'published'|'replaced'
export const routeEvents=new Set(['permission/preset','sandbox/mode','approval/policy','agent-preset/selected','model/selection'])

// A publication can span several attempts. Native turns, model requests and
// member activations can all change within one attempt.
export class EditionControl {
  readonly runId:string
  readonly attemptId:string
  readonly members=new Map<string,string>()
  readonly reports=new Set<string>()
  readonly reminders=new Set<string>()
  outcome?:Outcome
  writing=false
  takeover=false
  changed=false
  // Only an in-process, quiescent root can supply continuity after failure.
  checkpoint?:{root:WeakRef<Editor>;seq:number;descendants:ReadonlySet<string>}
  retirement?:Promise<void>
  readonly disposed=new AbortController()
  execution?:Promise<void>
  waiting=false
  remind?:()=>void
  withdraw?:()=>void
  resume?:{checkpoint:NonNullable<EditionControl['checkpoint']>;privateContextValid:()=>boolean}
  retryRequest?:string
  recovery?:string
  memory?:number
  sources?:number
  constructor(runId:string,attemptId:string) {
    this.runId=runId
    this.attemptId=attemptId
  }
  get active() {return !this.outcome && !this.writing}
  end(reason:Outcome) {
    if (!this.outcome || reason==='published') this.outcome=reason
    this.withdraw?.()
  }
  recognizes({source,id}:Input) {
    return (source.kind==='agent-message' || source.kind==='subagent-settled') &&
      (this.reports.has(id) || (!this.takeover && this.members.has(source.senderSessionId ?? '')))
  }
}

export function contextMessage(text:string) {
  return {role:'user',id:randomUUID(),source:{kind:'briefroom-context'},content:[{type:'text',text}]}
}

type Decision={kind:'enter';messages:Input[]}|{kind:'reject'}
interface Host {
  agents:{get(id:string):Editor|undefined}
  on(name:'session/event',fn:(session:Editor['session'],event:{type:string})=>void):()=>void
  on(name:'agent/pre-step',fn:(step:{agent:Editor;messages:Input[];step:number},next:()=>Promise<Decision>)=>Promise<Decision>):()=>void
  on(name:'agent/inbox/inserted',fn:(item:{agent:Editor;message:Input})=>void):()=>void
  on(name:'subagent/start',fn:(item:{parentSessionId:string;id:string;runId:string})=>void):()=>void
  get(name:'subagents'):{rootOf(agent:Editor):Editor}|undefined
}

function guidance(control:EditionControl,ids:string[]) {
  const status=control.writing ? 'Publication is being saved. Wait for its receipt.'
    : control.outcome==='published' ? 'Already published. Flag only material omissions or errors.'
    : control.outcome==='replaced' ? 'Superseded by a later edition. Retain leads only.'
    : control.outcome==='stopped' ? 'Stopped by the reader. Disregard these notices.'
    : 'Attempt failed. You may summarize existing evidence and open questions.'
  return 'Briefroom status for late member messages '+JSON.stringify(ids)+' from issue '+control.runId+
    ', attempt '+control.attemptId+'. '+status+
    ' These reports do not authorize further investigation, assignments or publication. Await an explicit Briefroom retry or reader instructions. This status applies only to the listed reports.'
}

// Session lifetime, not runEdition lifetime. A cold/restored agent has no
// provenance, so its native inbox is always preserved.
export class EditionNotices {
  private readonly roots=new WeakMap<Editor,EditionControl>()
  bind(root:Editor,control:EditionControl) {
    control.resume=undefined
    this.roots.set(root,control)
  }
  listen(ctx:Context) {
    const host=ctx as unknown as Host
    const off=[
      host.on('session/event',(session,event)=>{
        if(!routeEvents.has(event.type)) return
        const root=host.agents.get(session.id)
        const control=root?.session===session && this.roots.get(root)
        if(control) control.changed=true
      }),
      host.on('agent/inbox/inserted',({agent,message})=>{
        const control=this.roots.get(agent)
        // An abort between claim and step/start returns input to nextTurn.
        if(control && !control.active && message.source.kind==='briefroom-context' && control.reminders.has(message.id)) {
          try {agent.inbox.remove(message.id)} catch { /* Detached during the return. */ }
          return
        }
        if(!control) return
        if(control.recognizes(message)) {
          control.reports.add(message.id)
          if(message.source.kind==='subagent-settled') control.members.delete(message.source.senderSessionId!)
        } else if(control.outcome && message.source.kind!=='briefroom-context' &&
          !(control.retryRequest && message.source.kind==='user' && control.retryRequest===message.source.rpcId)) {
          control.takeover=true
        }
      }),
      host.on('subagent/start',({parentSessionId,id,runId})=>{
        const parent=host.agents.get(parentSessionId)
        if(!parent) return
        let root=parent
        try {root=host.get('subagents')?.rootOf(parent) ?? parent} catch {return}
        const control=this.roots.get(root)
        // A sender id alone cannot identify an activation across a restart.
        if(control && control.members.get(id)!==runId) control.members.delete(id)
      }),
      host.on('agent/pre-step',async({agent,messages,step},next)=>{
        const decision=await next()
        const control=this.roots.get(agent)
        if(!control) return decision
        const reports=messages.filter(m=>control.recognizes(m))
        for(const message of messages) control.reports.delete(message.id)
        if(control.active || decision.kind!=='enter') return decision
        if(messages.some(m=>['user','schedule','retry','webhook'].includes(m.source.kind))) control.takeover=true
        const ids=new Set(reports.map(m=>m.id))
        const kept=decision.messages.filter(m=>ids.has(m.id))
        if(!kept.length) return decision
        if(control.outcome==='stopped' && !control.writing && step===1 && reports.length===messages.length &&
          decision.messages.every(m=>ids.has(m.id) || m.source.kind==='runtime-context')) {
          // reject ends DSH's driver. Preserve a later wake queued while its
          // pre-step middleware was running, without waking for context alone.
          void agent.whenIdle().then(()=>{
            if(host.agents.get(agent.id)!==agent || agent.status!=='idle') return
            if(agent.inbox.nextTurn.length || agent.inbox.nextStep?.some(m=>
              ['user','user-question-reply','retry','schedule','webhook','agent-message','subagent-settled'].includes(m.source.kind))) agent.wake?.()
          }).catch(()=>{})
          return {kind:'reject'}
        }
        return {...decision,messages:[...decision.messages,contextMessage(guidance(control,kept.map(m=>m.id)))]}
      }),
    ]
    return ()=>{for(const dispose of off) dispose()}
  }
}
