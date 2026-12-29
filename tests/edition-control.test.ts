import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { Context } from '@deepseek-ai/cordis'
import { EditionControl, EditionNotices, type Input } from '../src/host/edition-control.ts'

function fixture() {
  const bus=new EventEmitter()
  let wakes=0
  const agent={id:'lead',session:{id:'lead',seq:1},status:'idle' as const,whenIdle:async()=>{},
    wake:()=>wakes++,inbox:{nextTurn:[] as Input[],nextStep:[] as Input[],remove:()=>false}}
  const control=new EditionControl('issue','old')
  const notices=new EditionNotices()
  const close=notices.listen({agents:new Map([[agent.id,agent]]),get:()=>undefined,
    on:(name:string,fn:()=>void)=>{bus.on(name,fn);return ()=>bus.off(name,fn)}} as unknown as Context)
  notices.bind(agent,control)
  control.members.set('writer','joined')
  const pre=bus.listeners('agent/pre-step')[0]
  const enter=(messages:Input[],step=1,added:Input[]=[],reject=false)=>pre({agent,messages,step},
    async()=>reject?{kind:'reject'}:{kind:'enter',messages:[...messages,...added]})
  const late={id:'late',source:{kind:'subagent-settled',senderSessionId:'writer'}}
  return {bus,agent,close,notices,control,enter,late,wakes:()=>wakes}
}

test('停止后仅拒绝可归属的首步纯通知，放行下一次输入，卸载移除监听',async()=>{
  const f=fixture()
  const user={id:'user',source:{kind:'user'}}
  assert.deepEqual((await f.enter([f.late])).messages,[f.late])
  f.control.end('stopped')
  f.agent.inbox.nextTurn.push(user)
  assert.deepEqual(await f.enter([f.late],1,[{id:'context',source:{kind:'runtime-context'}}]),{kind:'reject'})
  assert.equal(f.wakes(),1)
  assert.deepEqual((await f.enter([user])).messages,[user])
  assert.deepEqual((await f.enter([f.late])).messages,[f.late])
  f.close()
  assert.deepEqual(f.bus.eventNames(),[])
})

test('拦截期间插话仍会唤醒，单独注入的非唤醒上下文保持排队',async()=>{
  for(const kind of ['user','briefroom-context']) {
    const f=fixture()
    f.control.end('stopped')
    const step=f.enter([f.late])
    f.agent.inbox.nextStep.push({id:'next',source:{kind}})
    assert.deepEqual(await step,{kind:'reject'})
    assert.equal(f.wakes(),kind==='user'?1:0)
  }
})

test('取消时未打开步骤将已领提示退回 nextTurn，只移除本次的插件提示',()=>{
  const f=fixture()
  const removed:string[]=[]
  Object.assign(f.agent.inbox,{remove:(id:string)=>removed.push(id)})
  f.control.reminders.add('ours')
  f.control.end('stopped')
  for(const id of ['ours','other']) f.bus.emit('agent/inbox/inserted',{
    agent:f.agent,message:{id,source:{kind:'briefroom-context'}},
  })
  assert.deepEqual(removed,['ours'])
})

test('恢复准备期间权限变化使旧上下文失效，正式恢复请求不算接管',()=>{
  const f=fixture()
  f.control.end('failed')
  f.control.retryRequest='new'
  f.bus.emit('agent/inbox/inserted',{agent:f.agent,message:{id:'own',source:{kind:'user',rpcId:'new'}}})
  assert.equal(f.control.takeover,false)
  f.bus.emit('session/event',f.agent.session,{type:'approval/policy'})
  assert.equal(f.control.changed,true)
  f.bus.emit('agent/inbox/inserted',{agent:f.agent,message:{id:'other',source:{kind:'user',rpcId:'reader'}}})
  assert.equal(f.control.takeover,true)
})

test('其他输入、宿主决策及后续步骤保留，已失败、已刊、已让位只附加本次状态',async()=>{
  for(const kind of ['user','retry','schedule','agent-message','extension']) {
    const f=fixture()
    f.control.end('stopped')
    const messages=[f.late,{id:'other',source:{kind}}]
    const decision=await f.enter(messages)
    assert.deepEqual(decision.messages.slice(0,2),messages)
    assert.equal(decision.messages[2].source.kind,'briefroom-context')
  }
  for(const reason of ['stopped','failed','published','replaced'] as const) {
    const f=fixture()
    f.control.end(reason)
    assert.deepEqual(await f.enter([f.late],1,[],true),{kind:'reject'})
    const decision=await f.enter([f.late],reason==='stopped'?2:1)
    assert.equal(decision.messages.length,2)
    assert.match(decision.messages[1].content[0].text,/issue issue, attempt old/)
    f.notices.bind(f.agent,new EditionControl('issue','new'))
    assert.deepEqual((await f.enter([f.late])).messages,[f.late])
  }
})

test('重激活使发送者失去旧身份，只认此前已入箱的通知 ID',async()=>{
  const f=fixture()
  f.control.end('stopped')
  f.bus.emit('agent/inbox/inserted',{agent:f.agent,message:f.late})
  f.bus.emit('subagent/start',{parentSessionId:'lead',id:'writer',runId:'next'})
  const unknown={...f.late,id:'another'}
  assert.deepEqual((await f.enter([unknown])).messages,[unknown])
  assert.deepEqual(await f.enter([f.late]),{kind:'reject'})
  assert.deepEqual((await f.enter([f.late])).messages,[f.late])
})
