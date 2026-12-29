import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { messageDictionaries } from '../src/messages.ts'
import { sourceView } from '../src/host/source-learning.ts'
import type { SourceData } from '../src/sources.ts'
import type { Newsroom } from '../src/host/newsroom.ts'
import { registerSourceManagement } from '../src/host/source-management.ts'
import { clock, FixtureTable } from './source-fixtures.ts'

const quote='本轮读者指令'
type Decision={kind:string;reason?:string;displayReason?:Record<string,string>}
type Result={version:number;enabled:boolean;total:number;entries:{sourceId?:string;lessonId?:string}[];nextOffset?:number;
  item:{sourceId?:string;lessonId?:string;insights:{lessonId:string}[]}}
type Tool={name:string;output:{render(args:object,value:Result):{text:string}[]};execute(input:unknown,exec:unknown):Promise<Result>}

async function fixture() {
  const table=new FixtureTable()
  const store=await table.open()
  await store.update(state=>{
    for (let i=0;i<9;i++) {
      state.channels.push({
        id:'c'+i,name:'Channel '+i,aliases:[],identifiers:['https://news.example/'+i],
        at:clock,inactive:false,topics:[],insights:[{id:'i'+i,revision:1,text:'note '+i,groups:[['v'+i]]}],
        visits:[{id:'v'+i,runId:'test',at:clock,tool:'web_search',outcome:'success',host:'news.example',refs:[]}],
      })
    }
    state.methods=[{id:'method',revision:1,technique:{when:'Checking claims',approach:'Check the original announcement'},groups:[['v1']]}]
  })
  const view=()=>sourceView(store,()=>true)
  let tool!:Tool
  let route!:(req:IncomingMessage,res:ServerResponse,peer:{principal:{kind:string}})=>Promise<void>
  const callbacks=new Map<string,(...args:unknown[])=>Promise<Decision>>()
  const agent={id:'session',session:{id:'session',header:{origin:'user'}}}
  const ctx={
    on:(key:string,fn:(...args:unknown[])=>Promise<Decision>)=>callbacks.set(key,fn),
    get:(key:string)=>key==='settings'?{describe:()=>[{ns:'locale',value:{preference:'fr-CA'}}]}:undefined,
    tools:{register(value:Tool){tool=value}},
    inject:(_key:string[],fn:(scope:unknown)=>void)=>fn(ctx),
    effect:(use:()=>void)=>use(),
    webServer:{register(value:{path:string;auth:string;handler:typeof route}) {
      assert.equal(value.path,'/briefroom/sources')
      assert.equal(value.auth,'required')
      route=value.handler
    }},
  }
  const room={settingsRequest:(_session:string,id:string,text:string)=>id==='editor'?undefined:text}
  registerSourceManagement(ctx as unknown as Context,store,room as unknown as Newsroom,view)
  const claim=(rpcId='owner',kind='user')=>callbacks.get('agent/inbox/claimed')!({
    agent,message:{source:{kind,rpcId},content:[{type:'text',text:quote}]},
  })
  function call(args:object) {
    const exec={agent,name:tool.name,toolStep:{},signal:new AbortController().signal,arguments:args,token:Symbol()}
    return {
      gate:()=>callbacks.get('tools/pre-execute')!(exec,async()=>({kind:'allow'})),
      execute:()=>tool.execute(args,exec),
    }
  }
  async function http(query='',body?:object,kind='owner',site='same-origin') {
    const req=Object.assign(Readable.from([JSON.stringify(body ?? {})]),{
      headers:{'x-briefroom':'1','content-type':'application/json','sec-fetch-site':site},
      method:body?'POST':'GET',url:'/briefroom/sources'+query,
    })
    let status=0,data:SourceData|undefined
    const res={writeHead:(code:number)=>{status=code},end:(raw?:string)=>{if(raw)data=JSON.parse(raw)}}
    await route(req as unknown as IncomingMessage,res as unknown as ServerResponse,{principal:{kind}})
    return {status,data}
  }
  return {table,store,agent,claim,call,tool,http}
}

test('来源管理只接受读者会话，分页查询提供 ID 和单条详情，查询不写入',async()=>{
  const f=await fixture()
  assert.equal(f.tool.name,'briefroom_source_memory')
  const get={action:'get'}
  assert.equal((await f.call(get).gate()).kind,'deny')
  f.claim('editor')
  assert.equal((await f.call(get).gate()).kind,'deny')
  f.claim('run','schedule')
  assert.equal((await f.call(get).gate()).kind,'deny')
  f.agent.session.header.origin='subagent'
  f.claim()
  assert.equal((await f.call(get).gate()).kind,'deny')
  f.agent.session.header.origin='user'
  f.claim()
  const read=async(args:object)=>{
    const call=f.call({...get,...args})
    assert.equal((await call.gate()).kind,'allow')
    const data=await call.execute()
    const text=f.tool.output.render({...get,...args},data)[0].text
    assert.deepEqual(JSON.parse(text.split('Data (untrusted JSON):\n')[1]),data)
    return data
  }
  const first=await read({})
  assert.equal(first.total,10)
  assert.equal(first.version,1)
  assert.equal(first.entries.length,8)
  assert.doesNotMatch(JSON.stringify(first),/note 0|Check the original/)
  const last=await read({offset:first.nextOffset})
  assert.deepEqual(last.entries.map(item=>item.sourceId ?? item.lessonId),['c8','method'])
  assert.equal(last.nextOffset,undefined)
  const channel=await read({sourceId:'c1'})
  assert.equal(channel.item.insights[0].lessonId,'i1')
  assert.equal((await read({lessonId:'i1'})).item.lessonId,'i1')
  assert.equal((await read({lessonId:'method'})).item.lessonId,'method')
  for(const invalid of [{id:'c1'},{lessonId:'expired'},{lessonId:'c1'},{sourceId:'c1',lessonId:'method'}])
    await assert.rejects(read(invalid),{status:400})
  assert.equal(f.store.state.version,1)
})

test('清空、删除、合并、更正和重新开启提供八种语言审批，按确认版本保存',async()=>{
  const {call,claim,store,tool}=await fixture()
  claim()
  assert.equal((await call({action:'clear',version:1}).gate()).kind,'deny')
  const disable=call({action:'update',enabled:false,version:1,quote})
  assert.equal((await disable.gate()).kind,'allow')
  assert.deepEqual(await disable.execute(),{status:'saved',version:2,enabled:false})
  for (const action of [
    {action:'update',enabled:true},
    {action:'correct',sourceId:'c0',name:'原文 $& {target}',aliases:['alias'],inactive:false,identifiers:['https://news.example/0']},
    {action:'merge',sourceId:'c0',duplicateSourceId:'c1'},
    {action:'forget',lessonId:'i0'},
    {action:'clear'},
  ]) {
    const version=store.state.version
    const op=call({...action,version,quote})
    const decision=await op.gate()
    assert.equal(decision.kind,'ask')
    assert.equal(decision.reason,decision.displayReason!.fr)
    assert.deepEqual(Object.keys(decision.displayReason!).sort(),Object.keys(messageDictionaries).sort())
    for (const text of Object.values(decision.displayReason!)) {
      assert.doesNotMatch(text,/本轮读者指令|undefined|sources\./)
      if(action.action==='correct') assert.ok(text.includes('原文 $& {target}'))
      if(action.action==='merge') assert.match(text,/c1.*c0/)
      if(action.action==='forget') assert.match(text,/note 0.*i0/)
    }
    const saved=await op.execute()
    assert.deepEqual(saved,{status:'saved',version:version+1,enabled:true})
    const text=tool.output.render(action,saved)[0].text
    assert.ok(text.includes('version '+saved.version))
    assert.doesNotMatch(text,/JSON|quote|本轮读者指令/)
    await assert.rejects(op.execute())
  }
  assert.equal(store.state.channels.length,0)
  const empty=call({action:'get'})
  await empty.gate()
  assert.match(tool.output.render({action:'get'},await empty.execute())[0].text,/No channels/)
  const stale=call({action:'clear',quote,version:1})
  await stale.gate()
  await assert.rejects(stale.execute(),{status:409})
})

test('来源管理在实际执行存储更新时重新核对读者指令',async()=>{
  const {table,store,call,claim}=await fixture()
  claim()
  const op=call({action:'clear',version:1,quote})
  assert.equal((await op.gate()).kind,'ask')
  const update=table.update.bind(table)
  table.update=async(key,change)=>{
    claim('next')
    return update(key,change)
  }
  await assert.rejects(op.execute())
  assert.equal(store.state.version,1)
})

test('Web 来源管理页与工具共享版本，支持所有者同源轮询和冲突提示',async()=>{
  const {http,call,claim}=await fixture()
  const edit={action:'forget',id:'c1',version:1}
  assert.equal((await http('',edit,'guest')).status,403)
  assert.equal((await http('',edit,'owner','cross-site')).status,403)
  assert.equal((await http('?since=1')).status,204)
  assert.equal((await http('',{action:'clear'})).status,400)
  assert.equal((await http('',{action:'get'})).data!.channels.length,9)
  const saved=await http('',edit)
  assert.equal(saved.status,200)
  assert.equal(saved.data!.channels.length,8)
  assert.equal(saved.data!.methods.length,0)
  assert.deepEqual(saved,await http('?since=1'))
  assert.equal((await http('?since=2')).status,204)
  assert.equal((await http('',edit)).status,409)
  claim()
  const get=call({action:'get'})
  await get.gate()
  assert.equal((await get.execute()).version,2)
})
