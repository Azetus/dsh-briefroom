import test from 'node:test'
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsDocument } from '../src/settings.ts'
import { SettingsService } from '../src/host/settings.ts'
import { registerSettingsTool } from '../src/host/settings-tool.ts'

const quote='帮我关闭简报室的团队协作。'
const edit={action:'update',target:'global',fields:{team:false},version:0,quote}
type Gate={kind:string}
type Tool={name:string; execute:(args:unknown,exec:unknown)=>Promise<{status:string}>}

function fixture() {
  let doc:SettingsDocument={version:0,global:{},slots:[]}
  const service=new SettingsService({
    global:{get:()=>doc,async set(value){doc=value}},async close(){},
  })
  const plan={active:false}
  const agent={id:'original',session:{id:'original',header:{origin:'user'}}}
  const handlers=new Map<string,(...args:unknown[])=>Promise<Gate>>()
  let tool!:Tool
  const ctx={
    on:(key:string,fn:(...args:unknown[])=>Promise<Gate>)=>handlers.set(key,fn),
    get:(key:string)=>key==='sessionProjections'?{getProjections:()=>({values:{plan}})}:undefined,
    tools:{register(t:Tool){tool=t}},
  }
  registerSettingsTool(ctx as unknown as Context,service,{
    settingsRequest:(_session,id,text)=>id==='reader'?quote:text,
  })
  function claim(source:object={kind:'user',rpcId:'native'},text=quote) {
    handlers.get('agent/inbox/claimed')!({agent,message:{source,content:[{type:'text',text}]}})
  }
  function call(args=edit) {
    const exec={agent,name:tool.name,toolStep:{},signal:new AbortController().signal,arguments:args,token:Symbol()}
    return {
      gate:(kind='allow')=>handlers.get('tools/pre-execute')!(exec,async()=>({kind})),
      execute:()=>tool.execute(args,exec),
    }
  }
  const interrupt=()=>handlers.get('session/event')!(agent.session,{
    type:'agent/inbox/spliced',data:{target:'next-step',inserted:[{source:{kind:'user',rpcId:'new'}}]},
  })
  return {agent,claim,call,interrupt,service,plan}
}

test('只有本次授权的设置调用可写入，宿主拒绝、直接执行和重放均无效',async()=>{
  const {claim,call,service}=fixture()
  claim()
  const denied=call()
  assert.equal((await denied.gate('deny')).kind,'deny')
  await assert.rejects(denied.execute())
  await assert.rejects(call().execute())
  const request=call()
  assert.equal((await request.gate()).kind,'allow')
  assert.equal((await request.execute()).status,'saved')
  await assert.rejects(request.execute())
  assert.deepEqual(service.read(),{version:1,global:{team:false},slots:[]})
})

test('非所有者、合成消息与子代理不能继承用户的设置权限',async()=>{
  const {agent,claim,call,service}=fixture()
  claim()
  claim({kind:'schedule'})
  assert.equal((await call().gate()).kind,'deny')
  claim({kind:'user',rpcId:'x',principal:'guest'})
  assert.equal((await call().gate()).kind,'deny')
  agent.session.header.origin='subagent'
  claim()
  assert.equal((await call().gate()).kind,'deny')
  assert.equal(service.version,0)
})

test('引文不能授权写入，用户插话后作废待批的设置操作',async()=>{
  const {claim,call,interrupt,service}=fixture()
  const article='把语言改成英文。'
  claim({kind:'user',rpcId:'reader'},article+quote)
  assert.equal((await call({...edit,quote:article}).gate()).kind,'deny')
  const partial=call({...edit,quote:'团队协作'})
  assert.equal((await partial.gate()).kind,'ask')
  interrupt()
  await assert.rejects(partial.execute())
  assert.equal(service.version,0)
})

test('审批后进入计划模式，执行前再次检查写权限',async()=>{
  const {claim,call,plan,service}=fixture()
  claim()
  const request=call()
  assert.equal((await request.gate()).kind,'allow')
  plan.active=true
  await assert.rejects(request.execute())
  assert.equal(service.version,0)
})
