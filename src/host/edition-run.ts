import type { Context } from '@deepseek-ai/cordis'
import { setTimeout as delay } from 'node:timers/promises'
import type { SessionProgress } from './sessions.ts'
import { routeEvents, type Editor as Agent, type Input, type EditionControl, type EditionNotices } from './edition-control.ts'
import { editorRetry } from './editor-retry.ts'
import { editorReminder } from './edition-reminder.ts'
import {
  sourceCall, sourceResult, type CallEvent, type ResultEvent, type SourceCall, type SourceObservation,
} from './source-observations.ts'

interface Session { id:string; seq:number }
interface Activation { id:string; runId:string; parentSessionId:string; local:boolean }
type Event =
  | { type:'turn/start'; data:{turn:number} }
  | { type:'subagent/catalog'; seq?:number; data:{childId:string} }
  | { type:'turn/end'; data:{turn:number;reason:{kind:string;reason?:{kind:string};error?:{message:string}}} }
  | CallEvent
  | ResultEvent
  | { type:'approval/asked'|'approval/decided'; data:{id:string} }
  | { type:'permission/preset'|'sandbox/mode'|'approval/policy'|'agent-preset/selected'|'model/selection';data:unknown }
interface Subagents {
  capacityOf?(root:Agent):{running:number}
  rootOf(agent:Agent):Agent
  waitForTreeWork(root:Agent):Promise<boolean>
  interrupt(id:string,authority:{kind:'ancestor';agent:Agent}):void
}
interface Host {
  agents:{ get(id:string):Agent|undefined }
  get(service:'subagents'):Subagents|undefined
  sessionController:{
    prompt(request:{sessionId:string;requestId:string;mode:'queue';content:{type:'text';text:string}[]}, signal:AbortSignal):Promise<unknown>
    cancel(request:{sessionId:string}):unknown
  }
  on(name:'agent/inbox/inserted',listener:(payload:{agent:Agent;message:Input})=>void):()=>void
  on(name:'agent/inbox/claimed',listener:(payload:{agent:Agent;message:Input;turn:number})=>void):()=>void
  on(name:'subagent/start'|'subagent/end',listener:(activation:Activation)=>void):()=>void
  on(name:'session/event',listener:(session:Session,event:Event)=>void):()=>void
}

// One residency epoch, not the durable member id. Even the same child's next
// activation must start with fresh tool receipts and approval state.
class Participant {
  readonly agent:Agent | undefined
  readonly runId:string
  readonly calls=new Map<string,{step:number;name:string;seq?:number;source?:SourceCall}>()
  readonly approvals=new Set<string>()
  turn?:number

  constructor(agent:Agent|undefined,runId:string) {
    this.agent=agent
    this.runId=runId
  }
  beginTurn(turn:number) {
    if (this.turn!==turn) this.endTurn()
    this.turn=turn
  }
  endTurn() {
    this.turn=undefined
    this.calls.clear()
    this.approvals.clear()
  }
}

function activity(participants:Map<string,Participant>, editor:Participant):SessionProgress {
  let searching=false
  let waiting=editor.turn===undefined && participants.size>1
  for (const [id,participant] of participants) {
    if (participant.approvals.size) return {status:'approval',approvalSessionId:id}
    for (const {name} of participant.calls.values()) {
      if (name==='ask_user' || name==='ask_user_question') return {status:'approval',approvalSessionId:id}
      if (name==='web_fetch' || name==='web_search') searching=true
      if (name==='wait_agent') waiting=true
    }
  }
  return {status:searching?'searching':waiting?'waiting':'running'}
}

// The editor may finish several turns before the issue is ready. DSH delivers
// both send_message and settlement notices itself. Never prompt again here.
export async function runEdition(
  ctx:Context, sessionId:string, requestId:string, text:string,
  progress:(p:SessionProgress)=>void, signal:AbortSignal,
  incoming?:{messageId:string;ready:()=>void},
  observe?:(observation:SourceObservation)=>void,
  control?:EditionControl, notices?:EditionNotices,
):Promise<string> {
  signal.throwIfAborted()
  const host=ctx as unknown as Host
  const root=host.agents.get(sessionId)
  const ownInput=(input:Input)=>incoming
    ? input.source.kind==='schedule' && input.id===incoming.messageId
    : input.source.kind==='user' && input.source.rpcId===requestId
  if (!root || (incoming ? root.inbox.nextTurn.length!==1 || !ownInput(root.inbox.nextTurn[0])
    : root.status!=='idle' || root.inbox.nextTurn.length)) throw new Error('采编会话未就绪，请稍后重试。')
  const tree=host.get('subagents')
  // A child may wake its parent before the final member event is delivered.
  // Take a reuse checkpoint only after a whole pass with no new native work.
  async function join(agent:Agent,signal?:AbortSignal) {
    while(true) {
      signal?.throwIfAborted()
      await agent.whenIdle()
      signal?.throwIfAborted()
      if(!claimed) throw new Error('主编未接收本次采编请求，请检查原生会话。')
      const seq=agent.session.seq
      const joined=await tree?.waitForTreeWork(agent)
      signal?.throwIfAborted()
      if(!joined && agent.status==='idle' && agent.session.seq===seq) return
    }
  }
  const editor=new Participant(root,requestId)
  const participants=new Map([[sessionId,editor]])
  // A settlement can reach the parent after its sender is no longer resident.
  const members=new Set<string>()
  // DSH may wake a descendant without its creator. An in-process checkpoint
  // only identifies possible activations, never valid reports or evidence.
  const resumable=control?.resume?.checkpoint.descendants
  // Session.seq is the next append offset. A reactivated member may share
  // its durable log with a previous activation. Never admit its old calls.
  const nextCall=new Map([[sessionId,root.session.seq]])
  const activations=new Map<string,Set<string>>()
  let claimed=false
  let reminder:ReturnType<typeof editorReminder>|undefined
  const reportActivity=(extra:SessionProgress={})=>{
    const state=activity(participants,editor)
    reminder?.approval(state.status==='approval')
    progress({...state,...extra})
  }
  let foreign=false
  let admitting=!incoming
  let onClaim:(()=>void)|undefined
  let offLateAdmission:(()=>void)|undefined
  const failure=new AbortController()
  const stop=AbortSignal.any([signal,failure.signal])

  const retract=()=>{
    const pending=root.inbox.nextTurn.find(ownInput)
    if (pending) root.inbox.remove(pending.id)
  }

  function checkInput(input:Input,turn?:number) {
    if (stop.aborted) return
    const {kind,senderSessionId}=input.source
    const own=ownInput(input)
    if(control?.outcome) {
      if(!own && ['user','retry','schedule','webhook'].includes(kind)) control.takeover=true
      return
    }
    if(own && control?.resume && (control.changed || !control.resume.privateContextValid())) {
      retract()
      if(turn!==undefined) editor.beginTurn(turn)
      failure.abort(new Error('采编会话未就绪，请稍后重试。'))
      return
    }
    const report=kind==='agent-message' || kind==='subagent-settled'
    if (!own && !report && !['user','retry','schedule','webhook'].includes(kind)) return
    if (!own && !(report && claimed && senderSessionId && members.has(senderSessionId))) {
      foreign=true
      if(control) control.takeover=true
      const message='采编会话收到其他请求，本次采编已停止。请到原生会话查看。'
      progress({interrupted:message})
      failure.abort(new Error(message))
    } else if (turn!==undefined) {
      if(!claimed && control) {
        notices?.bind(root!,control)
        reminder=editorReminder(root!,control)
      }
      claimed=true
      onClaim?.()
      editor.beginTurn(turn)
      reportActivity()
    }
  }

  const off=[
    editorRetry(ctx,root,stop,turn=>claimed && editor.turn===turn && !foreign &&
      !!control?.active && host.agents.get(sessionId)===root),
    host.on('agent/inbox/inserted',({agent,message})=>{
      if (agent===root) checkInput(message)
    }),
    host.on('agent/inbox/claimed',({agent,message,turn})=>{
      if (agent===root) checkInput(message,turn)
    }),
    host.on('subagent/start',({parentSessionId,id,runId,local})=>{
      if(control?.outcome && id!==sessionId && participants.get(id)?.runId!==runId) participants.delete(id)
      if (!tree || stop.aborted || control?.outcome || !claimed || id===sessionId) return
      if (!participants.has(parentSessionId) && !(local && (members.has(parentSessionId) || resumable?.has(id)))) return
      const agent=local ? host.agents.get(id) : undefined
      if (local) {
        try { if (!agent || tree.rootOf(agent)!==root) return }
        catch { return }
      }
      const seen=activations.get(id) ?? new Set<string>()
      if (!runId || seen.has(runId)) return
      seen.add(runId)
      activations.set(id,seen)
      if (agent) nextCall.set(id,Math.max(agent.session.seq,nextCall.get(id) ?? 0))
      members.add(id)
      control?.members.set(id,runId)
      participants.set(id,new Participant(agent,runId))
      reportActivity({tool:'subagent'})
    }),
    host.on('subagent/end',({id,runId})=>{
      if (stop.aborted || id===sessionId || participants.get(id)?.runId!==runId) return
      participants.delete(id)
      reportActivity()
    }),
    host.on('session/event',(session,event)=>{
      if(control && session===root.session && routeEvents.has(event.type)) control.changed=true
      if (!claimed || stop.aborted) return
      const member=participants.get(session.id)
      if (!member || member.agent?.session!==session) return
      const {type,data}=event
      if(control?.outcome) {
        // A published issue can still have members winding down. Never carry
        // the old turn into an ordinary user conversation on the same root.
        if(type==='turn/end' && member.turn===data.turn) member.endTurn()
        return
      }
      if (type==='turn/start') {
        // Only the matching inbox claim can open another editor turn.
        if (member!==editor) member.beginTurn(data.turn)
        return
      }
      if (member.turn===undefined || !data || typeof data!=='object' || ('turn' in data && data.turn!==member.turn)) return
      let fetched:string|undefined
      switch (type) {
        case 'subagent/catalog': {
          // The parent's catalog confirms creation. A start can also be a
          // reactivation, or fail before the first message is admitted.
          if (event.seq!==undefined && event.seq<(nextCall.get(session.id) ?? 0)) return
          if (typeof data.childId==='string' && data.childId && data.childId!==sessionId) {
            reportActivity({tool:'subagent',createdMemberId:data.childId})
          }
          return
        }
        case 'tool/call': {
          const {seq}=event
          if (seq!==undefined && Number.isSafeInteger(seq)) {
            if (seq<(nextCall.get(session.id) ?? 0)) return
            nextCall.set(session.id,seq+1)
          }
          member.calls.set(data.callId,{step:data.step,name:data.name,seq,source:observe && sourceCall(event)})
          break
        }
        case 'tool/result': {
          const key=data.message?.toolCallId
          const call=member.calls.get(key)
          if (!call || data.turn!==member.turn || data.step!==call.step) return
          // A replayed result must neither satisfy a fresh citation nor
          // consume the live call, even if DSH reused its tool call id.
          if(call.seq!==undefined && ((event.seq!==undefined && event.seq<=call.seq) ||
            (event.sourceEventSeqs?.length && !event.sourceEventSeqs.includes(call.seq)))) return
          member.calls.delete(key)
          if (observe && call.source) {
            const record=sourceResult(call.source,event,{
              attemptId:requestId,sessionId:session.id,activationId:member.runId,
            })
            if (record) {
              try { observe(record) } catch { /* Learning must not block a citation or progress. */ }
            }
          }
          const code=data.meta?.statusCode
          if (call.name==='web_fetch' && !data.message.isError && code && code>=200 && code<300) {
            fetched=data.meta?.url
          }
          break
        }
        case 'approval/asked': member.approvals.add(data.id); break
        case 'approval/decided': member.approvals.delete(data.id); break
        case 'turn/end':
          member.endTurn()
          if (member===editor && data.reason.kind!=='completed') {
            if(data.reason.kind==='aborted' && data.reason.reason?.kind==='user') control?.end('stopped')
            failure.abort(new Error(data.reason.error?.message || '主编未完成采编，请检查原生会话。'))
            return
          }
          break
        default: return
      }
      reportActivity({...(fetched ? {fetched}:{}),
        ...(type==='tool/call' && data.name!=='subagent' ? {tool:data.name}:{})})
    }),
  ]

  let rejectStop!:(reason:unknown)=>void
  const cancelled=new Promise<never>((_,reject)=>{ rejectStop=reject })
  const cancel=()=>{
    control?.end(signal.aborted?'stopped':'failed')
    rejectStop(stop.reason)
    // DSH checks its signal before async prompt admission. If admission still
    // succeeds after cancellation, withdraw only our input before the wake.
    if (admitting && !claimed) {
      offLateAdmission=host.on('agent/inbox/inserted',({agent,message})=>{
        if (agent===root && message.source.rpcId===requestId) retract()
      })
    }
    // DSH's interrupt preserves unrelated turns. Draining the tree would
    // permanently disable delegation on this editor, even after a retry.
    if (!foreign && !control?.takeover && editor.turn!==undefined && host.agents.get(sessionId)===root) {
      try { host.sessionController.cancel({sessionId}) } catch { /* Detached during cancellation. */ }
      // An abort before pre-step commits can return the claim asynchronously.
      void root.whenIdle().then(retract).catch(()=>{})
    }
    for (const id of participants.keys()) {
      if (id===sessionId) continue
      try { tree?.interrupt(id,{kind:'ancestor',agent:root}) } catch { /* Already detached. */ }
    }
  }
  const run=async()=>{
    if (incoming) {
      const accepted=new Promise<void>(resolve=>{onClaim=resolve})
      incoming.ready()
      await accepted
    } else try {
      await host.sessionController.prompt({
        sessionId,requestId,mode:'queue',content:[{type:'text',text}],
      },stop)
    } finally {
      admitting=false
      offLateAdmission?.()
    }
    await join(root,stop)
    return '' // Only Newsroom's durable publication receipt establishes success.
  }
  stop.addEventListener('abort',cancel,{once:true})
  try {
    return await Promise.race([cancelled,run()])
  } catch (error) {
    failure.abort(error)
    throw error
  } finally {
    control?.end('failed')
    reminder?.dispose()
    stop.removeEventListener('abort',cancel)
    for (const dispose of off) dispose()
    retract()
    if(control && claimed && !control.takeover && control.outcome!=='published') {
      const signal=control.disposed.signal
      control.retirement=(async()=>{
        while(!signal.aborted) {
          try {
            await join(root,signal)
            if(!tree?.capacityOf?.(root).running) {
              if(!control.changed && !control.takeover && host.agents.get(sessionId)===root &&
                !root.inbox.nextTurn.length && !root.inbox.nextStep?.length) {
                control.checkpoint={root:new WeakRef(root),seq:root.session.seq,
                  descendants:new Set([...(resumable ?? []),...members])}
              }
              return
            }
          } catch {control.changed=true}
          // Parked inboxes can outlive waitForTreeWork. Only automatic
          // handover has to wait. An explicit retry can choose a fresh root.
          if(control.outcome!=='replaced') return
          await delay(1000,undefined,{signal,ref:false}).catch(()=>{})
        }
      })()
    }
  }
}
