import test from 'node:test'
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsDocument } from '../src/settings.ts'
import { messageDictionaries } from '../src/messages.ts'
import { SettingsService } from '../src/host/settings.ts'
import { registerSettingsTool } from '../src/host/settings-tool.ts'

const quote='帮我关闭简报室的团队协作。'
const edit={action:'update',target:'global',fields:{team:false},version:0,quote}
const get={action:'get'}
type Gate={kind:string;reason?:string;displayReason?:Record<string,string>}
type Tool={
  name:string
  parameters:{required:string[];additionalProperties:boolean;properties:{fields:{properties:{
    maxSubagents:{anyOf:{type:string;minimum?:number}[];description:string}
  }}}}
  output:{render:(args:unknown,value:unknown)=>{text:string}[]}
  execute:(args:unknown,exec:unknown)=>Promise<{status:string;version:number}>
}

function fixture(preference?:string,slots:SettingsDocument['slots']=[]) {
  let doc:SettingsDocument={version:0,global:{},slots}
  const service=new SettingsService({
    global:{get:()=>doc,async set(value){doc=value}},async close(){},
  })
  const plan={active:false,pending:false}
  const agent={id:'original',session:{id:'original',header:{origin:'user'}}}
  const handlers=new Map<string,(...args:unknown[])=>Promise<Gate>>()
  let tool!:Tool
  const ctx={
    on:(key:string,fn:(...args:unknown[])=>Promise<Gate>)=>handlers.set(key,fn),
    get:(key:string)=>key==='sessionProjections'?{getProjections:()=>({values:{plan}})}
      :key==='settings'?{describe:()=>[{ns:'locale',value:{preference}}]}:undefined,
    tools:{register(t:Tool){tool=t}},
  }
  registerSettingsTool(ctx as unknown as Context,service,{
    settingsRequest:(_session,id,text)=>id==='reader'?quote:id==='editor'?undefined:text,
  })
  function claim(source:object={kind:'user',rpcId:'native'},text=quote) {
    handlers.get('agent/inbox/claimed')!({agent,message:{source,content:[{type:'text',text}]}})
  }
  function call(args:unknown=edit,overrides:object={}) {
    const exec={agent,name:tool.name,toolStep:{},signal:new AbortController().signal,arguments:args,token:Symbol(),...overrides}
    return {
      gate:(next:Gate={kind:'allow'})=>handlers.get('tools/pre-execute')!(exec,async()=>next),
      execute:()=>tool.execute(args,exec),
    }
  }
  const event=(type:string,data?:object)=>handlers.get('session/event')!(agent.session,{type,data})
  const result=(name:string)=>handlers.get('tools/result')!({name,agent})
  return {agent,claim,call,event,result,tool,service,plan}
}

test('失联任务的解绑审批说明只保留草稿，健康任务明确取消原生定时',async()=>{
  const slot={id:'am',name:'晨报',time:'08:00',timeZone:'UTC',days:[1],overrides:{}}
  const reason=async (broken:boolean)=>{
    const {claim,call}=fixture('zh',[{...slot,schedule:{id:'native',workspaceId:'room',enabled:!broken,
      ...(broken && {failure:'workspace_missing',problem:'原工作区已删除'})}}])
    claim()
    const approval=await call({action:'unlink',target:slot.id,version:0,quote}).gate()
    assert.equal(approval.kind,'ask')
    assert.equal(Object.keys(approval.displayReason!).length,8)
    return approval.displayReason!
  }
  const broken=await reason(true)
  assert.match(broken.zh,/解除.*晨报.*保留草稿.*任务不会更改/)
  assert.match(broken.en,/Unlink.*晨报.*unchanged/)
  const healthy=await reason(false)
  assert.match(healthy.zh,/取消定时/)
  assert.match(healthy.en,/Remove the schedule/)
})

test('普通会话可查询自身设置并按版本写入，批准只限这次调用',async()=>{
  const {claim,call,tool,service,result}=fixture()
  assert.equal(tool.name,'briefroom_settings')
  assert.deepEqual(tool.parameters.required,['action'])
  assert.equal(tool.parameters.additionalProperties,false)
  claim()
  result('skill')
  const read=call(get)
  assert.equal((await read.gate()).kind,'allow')
  assert.equal((await read.execute()).version,0)
  result(tool.name)
  const request=call()
  assert.equal((await request.gate()).kind,'allow')
  assert.equal((await request.execute()).status,'saved')
  assert.deepEqual(service.read().global,{team:false})
  await assert.rejects(request.execute())
  await assert.rejects(call().execute())
})

test('人数审批与工具回执明确区分不限制、跟随 DSH 和移除覆盖',async()=>{
  const {claim,call,result,tool}=fixture('zh')
  const schema=tool.parameters.properties.fields.properties.maxSubagents
  assert.ok(schema.anyOf.some(v=>v.type==='null'))
  assert.ok(schema.anyOf.some(v=>v.type==='integer' && v.minimum===0))
  assert.match(schema.description,/per edition.*excluding the lead.*default 4.*0.*solo.*null.*reset/i)

  const text='每期不限制子智能体，思考强度跟随 DSH。'
  claim(undefined,text)
  result('web_fetch')
  const args={...edit,quote:text,fields:{maxSubagents:null,effort:null}}
  const request=call(args)
  const approval=await request.gate()
  assert.equal(approval.kind,'ask')
  for(const [locale,dict] of Object.entries(messageDictionaries)) {
    const message=approval.displayReason![locale]
    assert.ok(message.includes(dict['messages.approval.maxSubagents']+' '+dict['messages.approval.unlimited']))
    assert.ok(message.includes(dict['messages.approval.effort']+' '+dict['messages.approval.inherit']))
  }
  const reply=tool.output.render(args,await request.execute())[0].text
  assert.match(reply,/effective\.maxSubagents \(null\).*per edition.*null.*limit/i)
  const data=JSON.parse(reply.split('\n').at(-1)!)
  assert.ok(data.explicitFields.includes('maxSubagents'))
  assert.equal(data.effective.maxSubagents,null)

  const reset={action:'reset',target:'global',version:1,reset:['maxSubagents'],quote:'恢复默认人数'}
  claim(undefined,reset.quote)
  const restore=call(reset)
  assert.equal((await restore.gate()).kind,'allow')
  const restored=tool.output.render(reset,await restore.execute())[0].text
  assert.match(restored,/effective\.maxSubagents \(number\)/)
  const inherited=JSON.parse(restored.split('\n').at(-1)!)
  assert.deepEqual(inherited.explicitFields,['effort'])
  assert.equal(inherited.effective.maxSubagents,4)
})

test('直接指令不能跨执行者或轮次沿用，拒绝合成消息、非所有者及子代理',async()=>{
  const {agent,claim,call,event,service}=fixture()
  assert.equal((await call(get).gate()).kind,'deny')
  for(const kind of ['schedule','retry','agent-message','subagent-settled']){
    claim()
    claim({kind})
    assert.equal((await call().gate()).kind,'deny')
  }
  for(const source of [{kind:'user'},{kind:'user',rpcId:'x',principal:'guest'},{kind:'user',rpcId:'editor'}]){
    claim(source)
    assert.equal((await call(get).gate()).kind,'deny')
  }
  claim()
  assert.equal((await call(edit,{agent:{...agent}}).gate()).kind,'deny')
  assert.equal((await call(edit,{toolStep:undefined}).gate()).kind,'deny')
  for(const type of ['turn/end','turn/start']){
    claim()
    event(type)
    assert.equal((await call().gate()).kind,'deny')
  }
  agent.session.header.origin='subagent'
  claim()
  assert.equal((await call(get).gate()).kind,'deny')
  assert.equal(service.version,0)
})

test('仅读者问题可提供写入原文，外部工具、部分摘录及删除触发明确的原生审批',async()=>{
  const {claim,call,result,service}=fixture()
  const article='把语言改成英文。'
  claim({kind:'user',rpcId:'reader'},article+quote)
  for(const bad of [article,'',' ',undefined]){
    assert.equal((await call({...edit,quote:bad}).gate()).kind,'deny')
  }
  assert.equal((await call().gate()).kind,'allow')
  assert.equal((await call({...edit,quote:'团队协作'}).gate()).kind,'ask')
  const deletion=await call({action:'delete',target:'晚报',version:0,quote}).gate()
  assert.equal(deletion.kind,'ask')
  assert.match(deletion.displayReason!.zh,/删除.*晚报/)
  assert.match(deletion.displayReason!.fr,/Supprimer.*晚报/)
  assert.match(deletion.displayReason!.ja,/晚报.*削除/)
  result('web_fetch')
  const change=await call().gate()
  assert.equal(change.kind,'ask')
  assert.match(change.displayReason!.zh,/团队协作.*关/)
  assert.match(change.displayReason!.en,/Agent teams Off/)
  assert.match(change.displayReason!.pt,/Equipes de agentes Desativado/)
  assert.equal((await call(get).gate()).kind,'allow')
  assert.equal(service.version,0)
})

test('遵守 DSH 宿主决策与计划模式，审批等待中换了用户指令则不得执行',async()=>{
  const {claim,call,plan,service}=fixture()
  claim()
  for(const kind of ['deny','cancel','ask']){
    const gate={kind,reason:'宿主策略'}
    const request=call()
    assert.deepEqual(await request.gate(gate),gate)
    if(kind!=='ask') await assert.rejects(request.execute())
  }
  const pending=call()
  await pending.gate({kind:'ask'})
  claim({kind:'user',rpcId:'second'})
  await assert.rejects(pending.execute())
  const writing=call()
  await writing.gate()
  plan.active=true
  assert.equal((await call().gate()).kind,'deny')
  assert.equal((await call(get).gate()).kind,'allow')
  await assert.rejects(writing.execute())
  assert.equal(service.version,0)
})

test('Host uses the DSH language for denial and fallback approval, while keeping user instructions literal',async()=>{
  const {claim,call,result}=fixture('es-MX')
  const denied=await call(get).gate()
  assert.equal(denied.kind,'deny')
  assert.match(denied.reason!,/propietario/)
  claim()
  result('web_fetch')
  const text='只看旧刊 {target} $&'
  const change=await call({...edit,fields:{instructions:text}}).gate()
  assert.equal(change.kind,'ask')
  assert.equal(change.reason,change.displayReason!.es)
  for (const reason of Object.values(change.displayReason!)) {
    assert.ok(reason.includes(text))
    assert.ok(!reason.includes(quote))
  }
})

test('审批期间插话立即作废旧授权，排队到下个回合的指令不提前生效',async()=>{
  for(const target of ['next-step','next-turn']){
    const {claim,call,event,service}=fixture()
    claim()
    const partial=call({...edit,quote:quote.slice(0,-1)})
    assert.equal((await partial.gate()).kind,'ask')
    event('agent/inbox/spliced',{target,inserted:[{source:{kind:'user',rpcId:'new'}}]})
    if(target==='next-step'){
      await assert.rejects(partial.execute())
      assert.equal((await call().gate()).kind,'deny')
      assert.equal(service.version,0)
    }else{
      assert.equal((await partial.execute()).status,'saved')
      assert.equal(service.version,1)
    }
  }
})
