import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { runEdition } from '../src/host/edition-run.ts'
import { EditionControl, EditionNotices, type Input } from '../src/host/edition-control.ts'

function agent(id:string) {
  const nextTurn:Input[]=[]
  return {
    id,status:'idle' as const,session:{id,seq:0},whenIdle:async()=>{},
    inbox:{nextTurn,remove(key:string){
      const i=nextTurn.findIndex(m=>m.id===key)
      return i>=0 && nextTurn.splice(i,1).length===1
    }},
  }
}
type Agent=ReturnType<typeof agent>

function fixture() {
  const bus=new EventEmitter()
  const root=agent('editor')
  const agents=new Map([[root.id,root]])
  const fetched:string[]=[]
  const cancelled:string[]=[]
  const stop=new AbortController()
  const control=new EditionControl('issue','request')
  const tree={
    rootOf:(a:Agent)=>a.id==='foreign'?a:root,
    waitForTreeWork:async()=>false,
    interrupt:(id:string)=>cancelled.push(id),
  }
  const host={
    agents,get:(service:string)=>service==='subagents'?tree:undefined,
    sessionController:{
      prompt:async()=>{},
      cancel:({sessionId}:{sessionId:string})=>cancelled.push(sessionId),
    },
    on(name:string,fn:(...args:unknown[])=>void) {
      bus.on(name,fn)
      return ()=>bus.off(name,fn)
    },
  }
  const ctx=host as unknown as Context
  const run=(scenario:()=>void|Promise<void>)=>{
    host.sessionController.prompt=async()=>{await scenario()}
    return runEdition(ctx,root.id,'request','采编',progress=>{
      if(progress.fetched) fetched.push(progress.fetched)
    },stop.signal,undefined,undefined,control)
  }
  const begin=()=>bus.emit('agent/inbox/claimed',{
    agent:root,turn:1,message:{source:{kind:'user',rpcId:'request'}},
  })
  const emit=(a:Agent,type:string,data:unknown)=>bus.emit('session/event',a.session,{type,data})
  const start=(id='writer',runId='one')=>{
    const child=agent(id)
    agents.set(id,child)
    bus.emit('subagent/start',{id,runId,parentSessionId:root.id,local:true})
    emit(child,'turn/start',{turn:1})
    return child
  }
  return {root,ctx,bus,fetched,cancelled,stop,control,run,begin,emit,start}
}

test('成员复用工具调用号时只接纳本次激活的成功取页，排除外部会话和失败回执',async()=>{
  const f=fixture()
  const fetch=(a:Agent)=>f.emit(a,'tool/call',{step:1,turn:1,name:'web_fetch',callId:'same'})
  const result=(a:Agent,url:string,statusCode=200)=>f.emit(a,'tool/result',{
    step:1,turn:1,message:{toolCallId:'same'},meta:{url,statusCode},
  })
  await f.run(()=>{
    f.begin()
    const foreign=f.start('foreign')
    fetch(foreign)
    result(foreign,'https://foreign.test/')
    const first=f.start()
    fetch(first)
    const current=f.start('writer','two')
    fetch(current)
    result(first,'https://late.test/')
    result(current,'https://failed.test/',404)
    fetch(current)
    result(current,'https://evidence.test/')
    f.emit(f.root,'turn/end',{turn:1,reason:{kind:'completed'}})
  })
  assert.deepEqual(f.fetched,['https://evidence.test/'])
})

test('用户接管主编会话时只中断本次成员，保留用户消息并拒绝迟到证据',async()=>{
  const f=fixture()
  const message={id:'native',source:{kind:'user',rpcId:'native'}}
  await assert.rejects(f.run(()=>{
    f.begin()
    const member=f.start()
    f.emit(member,'tool/call',{step:1,turn:1,name:'web_fetch',callId:'page'})
    f.root.inbox.nextTurn.push(message)
    f.bus.emit('agent/inbox/inserted',{agent:f.root,message})
    f.emit(member,'tool/result',{step:1,turn:1,message:{toolCallId:'page'},meta:{url:'https://late.test/',statusCode:200}})
  }))
  assert.deepEqual(f.cancelled,['writer'])
  assert.deepEqual(f.fetched,[])
  assert.deepEqual(f.root.inbox.nextTurn,[message])
})

test('在宿主接收入箱前取消，只撤回迟到的采编请求',async()=>{
  const f=fixture()
  let admit!:()=>void
  const pending=new Promise<void>(resolve=>{admit=resolve})
  const run=f.run(async()=>{
    await pending
    const message={id:'original',source:{kind:'user',rpcId:'request'}}
    f.root.inbox.nextTurn.push({id:'other',source:{kind:'user',rpcId:'other'}},message)
    f.bus.emit('agent/inbox/inserted',{agent:f.root,message})
  })
  f.stop.abort()
  await assert.rejects(run,{name:'AbortError'})
  admit()
  await new Promise<void>(resolve=>setImmediate(resolve))
  assert.deepEqual(f.root.inbox.nextTurn.map(m=>m.id),['other'])
  assert.deepEqual(f.cancelled,[])
  assert.deepEqual(f.bus.eventNames(),[])
})

test('停止后不允许旧成员通知单独唤醒主编，但不能吞掉用户插话',async()=>{
  const {ctx,bus,root,control}=fixture()
  const notices=new EditionNotices()
  const close=notices.listen(ctx)
  notices.bind(root,control)
  control.members.set('writer','joined')
  control.end('stopped')
  const pre=bus.listeners('agent/pre-step')[0]
  const enter=(messages:Input[])=>pre({agent:root,messages,step:1},async()=>({kind:'enter',messages}))
  const late={id:'late',source:{kind:'subagent-settled',senderSessionId:'writer'}}
  assert.equal((await enter([late])).kind,'reject')
  const user={id:'native',source:{kind:'user'}}
  const decision=await enter([late,user])
  assert.equal(decision.kind,'enter')
  assert.ok(decision.messages.includes(user))
  close()
})
