import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'

interface Session { id:string; header:{ origin?:string; parentSession?:string } }
interface Agent {
  id:string
  session:Session
  ctx:{ tools:{
    restrict(mask:{allow:string[]}):()=>void
    guard(deny:()=>string):()=>void
  } }
}
interface Message { id:string; source:{ kind:string; senderSessionId?:string } }
interface Block { type:string; text?:string }
interface Run {
  id:string; parentSessionId:string; runId:string; local:boolean; provider:string
}
interface Activation {
  childId:string
  messageId:string
  result:Promise<{ stopReason:string; output:readonly Block[] }>
  dispose():Promise<void>
}
interface Subagents {
  getProvider(name:string):{
    name:string; continuable?:boolean; inheritsParentContext:boolean; capabilities:{ depthLimit:boolean }
  }|undefined
  rootOf(agent:Agent):Agent
  capacityOf(agent:Agent):{ running:number; limit:number }
  resolveMaxDepth():number|undefined
  startActivation(spec:{
    provider:'spawn'; delivery:'caller'; childId:string; parent:Agent; label:string
    prompt:Block[]; maxDepth:number; signal:AbortSignal
  }):Promise<Activation>
}
type Event =
  | { type:'user/message'; data:Message }
  | { type:'assistant/message'; data:{ turn:number; interrupted?:boolean; message:{content:Block[]} } }
  | { type:'tool/call' }
interface Host {
  agents:{ get(id:string):Agent|undefined }
  tools:{ getAll(agent:Agent):readonly {name:string}[] }
  get(name:'subagents'):Subagents|undefined
  on(name:'agent/created',fn:(event:{agent:Agent;source:string})=>void,options:{global:true}):void
  on(name:'agent/disposed',fn:(event:{agent:Agent})=>void):void
  on(name:'agent/inbox/inserted'|'agent/inbox/claimed',fn:(event:{agent:Agent;message:Message;turn?:number})=>void):void
  on(name:'subagent/start',fn:(event:Run)=>void):void
  on(name:'subagent/end',fn:(event:Run & {stopReason:string})=>void):void
  on(name:'session/event',fn:(session:Session,event:Event)=>void):void
}

const prefix='briefroom-memory-'
const workerId=new RegExp('^'+prefix+'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$')
const unavailable=()=>new Error('Briefroom memory review unavailable.')
// DSH appends these snapshots directly during pre-step, even when the
// corresponding tools are hidden. All inbox insertions still require a match.
const stepContext=new Set(['runtime-context','time-context','skill-catalog','agent-instructions'])

function answer(blocks:readonly Block[]) {
  if (blocks.some(b=>b.type!=='reasoning' && (b.type!=='text' || typeof b.text!=='string'))) return ''
  return blocks.filter(b=>b.type==='text').map(b=>b.text).join('').trim()
}

interface Job {
  attemptId:string
  parent:Agent
  tree:Subagents
  stop:AbortController
  child?:Agent
  runId?:string
  inserted?:string
  claimed?:number
  committed?:boolean
  text?:string
  ended?:boolean
}

function matches(job:Job,run:Run) {
  return run.local && run.provider==='spawn' && run.parentSessionId===job.parent.id && !!run.runId
}

// A durable child id can have many activations. Only the first, freshly created
// Agent can consume one assigned message and return a result to its caller.
export class MemoryWorker {
  private readonly host:Host
  private readonly jobs=new Map<string,Job>()
  private readonly pending=new Set<Promise<string>>()
  private readonly closing=new AbortController()

  constructor(ctx:Context) {
    const host=this.host=ctx as unknown as Host
    ctx.effect(()=>async()=>{
      this.closing.abort()
      await Promise.allSettled([...this.pending])
    })
    host.on('agent/created',({agent,source})=>{
      const job=this.jobs.get(agent.id)
      if (!job) {
        // Reserved ids are a deny-only marker, never a grant. Don't wake a
        // retained transcript with an unrestricted tool set on cold resume.
        if (source!=='startup' && agent.session.header.origin==='subagent' && workerId.test(agent.id)) throw unavailable()
        return
      }
      if (source!=='startup' || job.child || agent.session.id!==agent.id ||
          agent.session.header.origin!=='subagent' || agent.session.header.parentSession!==job.parent.id ||
          host.agents.get(agent.id)!==agent || host.agents.get(job.parent.id)!==job.parent) {
        job.stop.abort()
        throw unavailable()
      }
      // Both effects belong to the child scope until its own teardown. Agent-
      // local tool contributions can bypass the inherited mask, never the guard.
      const tools=agent.ctx.tools
      if (typeof tools.restrict({allow:[]})!=='function' ||
          typeof tools.guard(()=>'Briefroom memory review cannot use tools.')!=='function') throw unavailable()
      job.child=agent
    },{global:true})
    host.on('agent/disposed',({agent})=>{
      for (const job of this.jobs.values()) if (agent===job.parent) job.stop.abort()
    })
    host.on('subagent/start',run=>{
      const job=this.jobs.get(run.id)
      if (!job) return
      try {
        if (!matches(job,run) || job.runId || !job.child || host.agents.get(run.id)!==job.child ||
            job.tree.rootOf(job.child)!==job.parent) return job.stop.abort()
        job.runId=run.runId
      } catch { job.stop.abort() }
    })
    host.on('agent/inbox/inserted',({agent,message})=>{
      const job=this.jobs.get(agent.id)
      if (!job) return
      if (job.child!==agent || !job.runId || job.inserted || !message.id ||
          message.source.kind!=='agent-message' || message.source.senderSessionId!==job.parent.id) return job.stop.abort()
      job.inserted=message.id
    })
    host.on('agent/inbox/claimed',({agent,message,turn})=>{
      const job=this.jobs.get(agent.id)
      if (!job) return
      if (job.child!==agent || job.claimed!==undefined || !job.inserted || message.id!==job.inserted ||
          message.source.kind!=='agent-message' || message.source.senderSessionId!==job.parent.id) return job.stop.abort()
      job.claimed=turn
    })
    host.on('session/event',(session,event)=>{
      const job=this.jobs.get(session.id)
      if (!job || job.child?.session!==session) return
      if (event.type==='tool/call') job.stop.abort()
      if (event.type==='user/message' && !stepContext.has(event.data.source.kind)) {
        if (job.committed || job.claimed===undefined || event.data.id!==job.inserted ||
            event.data.source.kind!=='agent-message' || event.data.source.senderSessionId!==job.parent.id) return job.stop.abort()
        job.committed=true
      }
      if (event.type==='assistant/message') {
        if (!job.committed || event.data.turn!==job.claimed || event.data.interrupted) return job.stop.abort()
        job.text=answer(event.data.message.content)
      }
    })
    host.on('subagent/end',run=>{
      const job=this.jobs.get(run.id)
      if (!job) return
      if (!matches(job,run) || job.runId!==run.runId || job.ended || run.stopReason!=='completed') return job.stop.abort()
      job.ended=true
    })
  }

  async run(parentSessionId:string,attemptId:string,prompt:string,signal:AbortSignal):Promise<string> {
    const work=this.start(parentSessionId,attemptId,prompt,signal)
    this.pending.add(work)
    try { return await work }
    catch { throw unavailable() } // Never surface provider diagnostics or private data.
    finally { this.pending.delete(work) }
  }

  private async start(parentId:string,attemptId:string,prompt:string,cancel:AbortSignal) {
    const host=this.host
    const parent=host.agents.get(parentId)
    const tree=host.get('subagents')
    const provider=tree?.getProvider('spawn')
    const maxDepth=tree?.resolveMaxDepth()
    if (!parent || parent.id!==parentId || parent.session.id!==parentId || parent.session.header.origin==='subagent' ||
        !attemptId || [...this.jobs.values()].some(j=>j.parent===parent || j.attemptId===attemptId) ||
        !tree || provider?.name!=='spawn' || provider.continuable!==true || provider.inheritsParentContext!==false ||
        !provider.capabilities.depthLimit || !maxDepth || !Number.isSafeInteger(maxDepth) || maxDepth<1 ||
        tree.rootOf(parent)!==parent || !host.tools.getAll(parent).some(t=>t.name==='subagent')) throw unavailable()
    const {running,limit}=tree.capacityOf(parent)
    if (!(running>=0 && running<limit)) throw unavailable()
    const childId=prefix+randomUUID()
    const job:Job={attemptId,parent,tree,stop:new AbortController()}
    const signal=AbortSignal.any([cancel,this.closing.signal,job.stop.signal])
    signal.throwIfAborted()
    this.jobs.set(childId,job)
    try {
      const activation=await tree.startActivation({
        provider:'spawn',delivery:'caller',label:'Briefroom memory review',childId,parent,maxDepth,signal,
        // DSH 0.4.0-rc.1 reads the initial task after publishing subagent/start.
        // That event swallows listener errors. Fail closed even if a host skips
        // an event or reads too early. Abort lets DSH unwind its reserved slot.
        get prompt() {
          if (!signal.aborted && job.runId && job.child && !job.ended &&
              host.agents.get(parentId)===parent && host.agents.get(childId)===job.child) {
            return [{type:'text',text:prompt}]
          }
          job.stop.abort()
          return []
        },
      })
      let disposing:Promise<void>|undefined
      const stop=()=>{
        // Cancellation may originate inside session/event. Leave that
        // append before cancel() writes the child's discard events.
        disposing??=Promise.resolve().then(()=>activation.dispose())
        void disposing.catch(()=>{})
      }
      signal.addEventListener('abort',stop,{once:true})
      try {
        if (signal.aborted || activation.childId!==childId || !activation.messageId ||
            activation.messageId!==job.inserted) throw unavailable()
        const result=await activation.result
        if (result.stopReason!=='completed' || !job.ended || !job.text || answer(result.output)!==job.text) throw unavailable()
      } finally {
        signal.removeEventListener('abort',stop)
        await (disposing ?? activation.dispose())
      }
      signal.throwIfAborted()
      if (host.agents.get(parentId)!==parent) throw unavailable()
      return job.text
    } finally {
      this.jobs.delete(childId)
    }
  }
}
