import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { MemoryWorker } from '../src/host/memory-worker.ts'

const secret='private observation'
const response='{"changes":[]}'
const content=[{type:'reasoning',text:'private reasoning'},{type:'text',text:response}]
const unavailable={message:'Briefroom memory review unavailable.'}

interface Spec {
  parent:unknown; childId:string; delivery:string; provider:string; maxDepth:number
  prompt:{type:string;text:string}[]; signal:AbortSignal
}

function agent(id:string,parentSession?:string) {
  const guards:((name:string)=>string)[]=[]
  const masks:{allow:string[]}[]=[]
  return {
    id, guards, masks,
    session:{id,header:{origin:parentSession?'subagent':'user',parentSession}},
    ctx:{tools:{
      restrict(mask:{allow:string[]}) { masks.push(mask); return ()=>masks.pop() },
      guard(fn:(name:string)=>string) { guards.push(fn); return ()=>guards.pop() },
    }},
  }
}
type Agent=ReturnType<typeof agent>

// DSH 0.4.0-rc.1 manager.ts: announce the fresh Agent, publish the run, read
// spec.prompt, insert and claim, then settle after detaching the Agent.
function fixture() {
  const bus=new EventEmitter()
  const parent=agent('editor')
  const registry=new Map([[parent.id,parent]])
  const cancel=new AbortController()
  const provider={name:'spawn',continuable:true,inheritsParentContext:false,capabilities:{depthLimit:true}}
  const run={id:'',parentSessionId:parent.id,provider:'spawn',local:true,runId:'first'}
  const message={id:'accepted',source:{kind:'agent-message',senderSessionId:parent.id}}
  const receipt={messageId:message.id}
  const state={
    child:agent(''),spec:undefined as Spec|undefined,delivered:[] as string[],disposed:0,
    source:'startup',skipStart:false,skipCreation:false,earlyRead:false,secondRun:false,
    beforeCreation:()=>{},afterStart:()=>{},onDispose:async()=>{},unload:async()=>{},
  }
  let resolve!:(value:{stopReason:string;output:typeof content})=>void
  const result=new Promise<{stopReason:string;output:typeof content}>(accept=>{resolve=accept})
  const emit=(type:string,data:unknown)=>bus.emit('session/event',state.child.session,{type,data})
  const finish=(reason='completed',output=content,endRunId=run.runId)=>{
    registry.delete(state.child.id)
    bus.emit('agent/disposed',{agent:state.child})
    bus.emit('subagent/end',{...run,runId:endRunId,stopReason:reason})
    resolve({stopReason:reason,output})
  }
  const tree={
    rootOf:(_agent:Agent)=>parent,
    getProvider:():typeof provider|undefined=>provider,
    capacityOf:()=>({running:2,limit:3}),
    resolveMaxDepth:()=>4,
    async startActivation(spec:Spec) {
      state.spec=spec
      const readPrompt=()=>state.delivered.push(...spec.prompt.map(block=>block.text))
      if (state.earlyRead) readPrompt()
      const child=state.child=agent(spec.childId,parent.id)
      run.id=child.id
      registry.set(child.id,child)
      state.beforeCreation()
      if (!state.skipCreation) bus.emit('agent/created',{agent:child,source:state.source})
      if (!state.skipStart) bus.emit('subagent/start',run)
      if (state.secondRun) bus.emit('subagent/start',{...run,runId:'later'})
      state.afterStart()
      readPrompt()
      spec.signal.throwIfAborted()
      bus.emit('agent/inbox/inserted',{agent:child,message})
      bus.emit('agent/inbox/claimed',{agent:child,message,turn:1})
      emit('user/message',message)
      for (const kind of ['agent-instructions','runtime-context','skill-catalog','time-context']) {
        emit('user/message',{id:kind,source:{kind}})
      }
      return {
        ...receipt,childId:child.id,result,
        async dispose() {
          state.disposed++
          await state.onDispose()
          if (registry.has(child.id)) finish('aborted')
        },
      }
    },
  }
  const host={
    on:bus.on.bind(bus),agents:registry,
    get:():typeof tree|undefined=>tree,
    tools:{getAll:()=>[{name:'subagent'}]},
    effect(fn:()=>()=>Promise<void>) { state.unload=fn() },
  }
  const worker=new MemoryWorker(host as unknown as Context)
  const start=(attempt='edition')=>worker.run(parent.id,attempt,secret,cancel.signal)
  const answer=(turn=1,interrupted=false,blocks=content)=>emit('assistant/message',{turn,interrupted,message:{content:blocks}})
  return {start,answer,emit,finish,state,host,tree,provider,parent,registry,run,cancel,bus,message,receipt}
}
type Fixture=ReturnType<typeof fixture>

test('首轮本地 spawn 只交付给调用方，屏蔽继承工具并拦截子作用域工具，忽略其他成员',async()=>{
  const f=fixture()
  const pending=f.start()
  const child=f.state.child
  const ordinary=agent('memory-editor',f.parent.id)
  f.bus.emit('agent/created',{agent:ordinary,source:'startup'})
  f.bus.emit('subagent/start',{...f.run,id:ordinary.id})
  f.bus.emit('agent/inbox/claimed',{agent:ordinary,message:f.message,turn:1})
  f.bus.emit('subagent/end',{...f.run,id:ordinary.id,stopReason:'error'})
  assert.deepEqual(f.state.delivered,[secret])
  assert.equal(f.state.spec?.delivery,'caller')
  assert.equal(f.state.spec?.provider,'spawn')
  assert.equal(f.state.spec?.maxDepth,4)
  assert.equal(f.state.spec?.parent,f.parent)
  assert.deepEqual(child.masks,[{allow:[]}])
  for (const name of ['web_search','web_fetch','read','write','pwsh','cua_run_code','mcp_probe',
    'send_message','subagent','briefroom_settings','briefroom_personalization','briefroom_memory','briefroom_publish']) {
    assert.ok(child.guards.some(guard=>guard(name)),name)
  }
  for (const a of [f.parent,ordinary]) assert.deepEqual([a.masks,a.guards],[[],[]])
  f.answer()
  f.finish()
  assert.equal(await pending,response)
  assert.equal(f.state.disposed,1)
  assert.throws(()=>f.bus.emit('agent/created',{agent:agent(child.id,f.parent.id),source:'resume'}),unavailable)
  for (const other of [agent(child.id),agent('briefroom-memory-writer',f.parent.id),ordinary]) {
    f.bus.emit('agent/created',{agent:other,source:'resume'})
    assert.deepEqual([other.masks,other.guards],[[],[]])
  }
})

test('无委派能力、非本地、继承历史、深度禁用、满员、主编无效均不启动',async()=>{
  const cases:((f:Fixture)=>void)[]=[
    f=>{f.host.get=()=>undefined},
    f=>{f.tree.getProvider=()=>undefined},
    f=>{f.provider.continuable=false},
    f=>{f.provider.inheritsParentContext=true},
    f=>{f.provider.capabilities.depthLimit=false},
    f=>{f.tree.resolveMaxDepth=()=>0},
    f=>{f.tree.capacityOf=()=>({running:3,limit:3})},
    f=>{f.host.tools.getAll=()=>[]},
    f=>{f.registry.delete(f.parent.id)},
    f=>{f.parent.session.header.origin='subagent'},
    f=>{f.tree.rootOf=()=>agent('different-root')},
    f=>{f.cancel.abort()},
  ]
  for (const change of cases) {
    const f=fixture()
    change(f)
    await assert.rejects(f.start(),unavailable)
    assert.equal(f.state.spec,undefined)
  }
})

test('未证实工具隔离和首次激活身份前不交付资料，提前读取请求也失败关闭',async()=>{
  const cases:((f:Fixture)=>void)[]=[
    f=>{f.state.earlyRead=true},
    f=>{f.state.skipCreation=true},
    f=>{f.state.skipStart=true},
    f=>{f.state.secondRun=true},
    f=>{f.state.source='resume'},
    f=>{f.run.parentSessionId='other'},
    f=>{f.run.provider='fork'},
    f=>{f.run.local=false},
    f=>{f.run.runId=''},
    f=>{f.state.beforeCreation=()=>{f.state.child.session.header.parentSession='member'}},
    f=>{f.state.beforeCreation=()=>{f.state.child.ctx.tools.restrict=()=>{throw Error(secret)}}},
    f=>{f.state.beforeCreation=()=>{f.state.child.ctx.tools.guard=()=>{throw Error(secret)}}},
    f=>{f.state.afterStart=()=>f.registry.set(f.parent.id,agent(f.parent.id))},
    f=>{f.state.afterStart=()=>f.registry.set(f.state.child.id,agent(f.state.child.id,f.parent.id))},
    f=>{f.state.afterStart=()=>f.cancel.abort()},
    f=>{f.tree.rootOf=a=>a===f.parent?f.parent:agent('elsewhere')},
  ]
  for (const change of cases) {
    const f=fixture()
    change(f)
    await assert.rejects(f.start(),unavailable)
    assert.deepEqual(f.state.delivered,[])
  }
})

test('不接受重复收件、插入消息、过期激活、不完整正文、工具调用和非正常结束',async()=>{
  const cases:((f:Fixture)=>void)[]=[
    f=>{f.bus.emit('agent/inbox/inserted',{agent:f.state.child,message:f.message});f.answer()},
    f=>{f.bus.emit('agent/inbox/claimed',{agent:f.state.child,message:f.message,turn:2});f.answer()},
    f=>{f.emit('user/message',{id:'another',source:{kind:'user'}});f.answer()},
    f=>{f.emit('user/message',{id:'another',source:f.message.source});f.answer()},
    f=>{f.emit('tool/call',{});f.answer()},
    f=>{f.answer();f.bus.emit('subagent/start',{...f.run,runId:'resume'})},
    f=>{f.answer();f.registry.set(f.parent.id,agent(f.parent.id))},
    f=>{f.answer(2)},
    f=>{f.answer(1,true)},
    f=>{f.answer(1,false,[])},
    f=>{f.answer(1,false,[...content,{type:'tool-call',text:''}])},
    f=>{f.emit('assistant/attempt',{turn:1})},
  ]
  for (const change of cases) {
    const f=fixture()
    const pending=f.start()
    change(f)
    f.finish()
    await assert.rejects(pending,unavailable)
    assert.equal(f.state.disposed,1)
  }
  for (const reason of ['max-tokens','refusal','error','aborted','unknown']) {
    const f=fixture()
    const pending=f.start()
    f.answer()
    f.finish(reason)
    await assert.rejects(pending,unavailable)
  }
})

test('核对原生收件回执、输出、结束 runId 和销毁结果，错误不泄露资料',async()=>{
  for (const fault of ['message','result','run','cleanup']) {
    const f=fixture()
    if (fault==='message') f.receipt.messageId='different'
    if (fault==='cleanup') f.state.onDispose=async()=>{throw Error(secret)}
    const pending=f.start()
    f.answer()
    f.finish('completed',fault==='result'?[{type:'text',text:secret}]:content,fault==='run'?'other':f.run.runId)
    await assert.rejects(pending,unavailable)
    assert.equal(f.state.disposed,1)
  }
})

test('同一尝试不并行，外部取消、主编卸载或插件退出只释放本次激活，迟到正文失效',async()=>{
  for (const reason of ['cancel','detached','unload']) {
    const f=fixture()
    const pending=f.start()
    await assert.rejects(f.start(),unavailable)
    await assert.rejects(f.start('retry'),unavailable)
    const rejected=assert.rejects(pending,unavailable)
    if (reason==='cancel') f.cancel.abort()
    if (reason==='detached') f.bus.emit('agent/disposed',{agent:f.parent})
    if (reason==='unload') await f.state.unload()
    f.answer()
    f.finish()
    await rejected
    assert.equal(f.state.disposed,1)
    if (reason==='unload') await assert.rejects(f.start('later'),unavailable)
  }
})
