import test from 'node:test'
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { EventService } from '../src/host/events.ts'
import { readerLibrary } from './personalization-fixtures.ts'
import { registerTracking } from '../src/host/tracking.ts'
import { Newsroom } from '../src/host/newsroom.ts'
import { editorPrompt,registerEditor } from '../src/host/editor.ts'
import type { Table } from '../src/host/storage.ts'
import type { EventSnapshot } from '../src/events.ts'
import { defaults } from '../src/settings.ts'

function table<T>():Table<T>{
  const map=new Map<string,T>()
  return {entries:()=>map.entries(),get:id=>map.get(id),async put(id,row){map.set(id,structuredClone(row))}}
}
const source={publisher:'研究团队',title:'原文',href:'https://example.org/report'}
const story={topic:'科技',title:'计划开放',label:'计划',intro:'今天发布。',questions:['进度如何？','何时落地？'],details:['详情。'],sources:[source]}
const signal=new AbortController().signal

test('注册后的追踪与核查回执区分对象、实际保存和待刊，复杂字段只说明一次',async()=>{
  const events=new EventService({global:{get:()=>({version:0,events:[]}),async set(){}},async close(){}})
  type Tool={
    name:string
    execute(input:object,exec:object):Promise<unknown>
    output:{render(args:object,value:unknown):{text:string}[]}
  }
  const tools=new Map<string,Tool>()
  const registry={register(tool:Tool){tools.set(tool.name,tool)}}
  const hooks=new Map<string,(...args:unknown[])=>unknown>()
  const ctx={get:()=>registry,tools:registry,inject(){},on:(name:string,fn:(...args:unknown[])=>unknown)=>hooks.set(name,fn)}
  registerTracking(ctx as unknown as Context,events,{
    settingsRequest:()=> '查看追踪记录',
    checkEvent:(_session:string,runId:string,data:unknown)=>events.check(runId,data),
  } as unknown as Newsroom)
  const agent={id:'reader',session:{id:'reader',header:{}}}
  hooks.get('agent/inbox/claimed')!({agent,message:{source:{kind:'user',rpcId:'r'},content:[{type:'text',text:'查看追踪记录'}]}})
  async function invoke(name:'follow'|'check',args:object) {
    const tool=tools.get('briefroom_'+name)!
    const exec={agent,signal,toolStep:{},name:tool.name,token:Symbol(),arguments:args}
    if(name==='follow') await hooks.get('tools/pre-execute')!(exec,async()=>({kind:'allow'}))
    const value=await tool.execute(args,exec)
    const text=tool.output.render(args,value)[0].text
    if(text.startsWith('Fields')) assert.deepEqual(JSON.parse(text.split('\n').at(-1)!),value)
    return text
  }
  assert.match(await invoke('follow',{action:'list'}),/No tracked events.*version: 0/)
  assert.match(await invoke('follow',{action:'get',eventId:'missing'}),/not_found/)
  for(const condition of ['日期','售价','终端']) await events.action({action:'add',name:'游戏',condition})
  const {id:eventId,follows}=events.snapshot().events[0]
  const [date,price,platform]=follows.map(f=>f.id)
  const runId='edition'
  events.plan(runId,undefined,defaults)
  const check=(...results:object[])=>invoke('check',{runId,eventId,results})
  const failed={conditionIds:[date],kind:'failed',summary:'官方没有回应'}
  assert.match(await check(failed),/Check saved.*Verification failed.*checkId.*No pending change/)
  assert.match(await check(failed),/Already recorded/)
  const shared={conditionIds:[price,platform],kind:'met',summary:'售价与平台已公布',
    sources:[{href:source.href,reading:'partial',claims:[{supports:'平台',upstream:'https://studio.example/notice'}]}]}
  assert.match(await check({...shared,sources:[]}),/No checks saved.*invalid/)
  const batch=await check(failed,shared)
  assert.match(batch,/results\[\]\.duplicate/)
  assert.match(batch,/results\[\]\.changeId/)
  assert.match(await check(shared),/Pending, not published/)
  assert.match(await check({...shared,summary:'改价'}),/Current conflicting assessments/)
  const list=await invoke('follow',{action:'list'})
  assert.match(list,/events\[\]\.eventId/)
  assert.match(list,/events\[\]\.follows\[\]\.followId/)
  assert.match(list,/events\[\]\.checks\[\]\.sources\[\]\.claims\[\]\.upstream/)
  assert.equal(list.split(shared.summary).length,2)
  const detail=await invoke('follow',{action:'get',eventId})
  assert.match(detail,/event\.checks\[\]\.checkId/)
  assert.match(detail,/event\.follows\[\]\.latestCheckId/)
  assert.doesNotMatch(detail,/noteDigest|查看追踪记录/)
  await events.close()
})

test('跨会话零期刊追踪、首报、同一主编取页证明及事件与时间检索',async()=>{
  let state:EventSnapshot={version:0,events:[]}
  const events=new EventService({global:{get:()=>state,async set(next){state=next}},async close(){}})
  const added=await events.action({action:'add',name:'甲计划',condition:'开源时报道'})
  const eventId=added.event!.id
  let resolve!:(value:string)=>void
  const started=new Promise<string>(done=>{resolve=done})
  let finish!:(value:string)=>void
  const room=new Newsroom({jobs:table(),exchanges:table(),issues:table()},{
    ensure:async()=>'editor',cancel:()=>false,recover:async()=>undefined,
    run:async(_sid,_id,_prompt,progress,edition)=>{
      progress({fetched:source.href})
      edition?.observe?.({attemptId:_id,sessionId:_sid,activationId:_id,at:1,callSeq:1,
        tool:'web_search',outcome:'success',hits:[{url:source.href,position:1}]})
      resolve(edition!.render({provider:'test',model:'mock',delegate:false,board:false}))
      return new Promise<string>(done=>{finish=done})
    },
  },editorPrompt)
  room.attachEvents(events)
  const paused=await events.action({action:'add',name:'乙计划',condition:'上线时报道'})
  const pausedEvent=paused.event!
  await events.action({action:'pause',eventId:pausedEvent.id,followId:pausedEvent.follows[0].id})
  const {library}=readerLibrary()
  library.hints=(_fields,ignored)=>'忽略收藏 '+JSON.stringify(ignored)
  room.attachLibrary(library)
  assert.equal(room.snapshot().edition,undefined)
  const tools=new Map<string,{execute(args:unknown,call:object):Promise<unknown>}>()
  const ctx={get:()=>({register(tool:{name:string;execute(args:unknown,call:object):Promise<unknown>}){tools.set(tool.name,tool)}})}
  registerEditor(ctx as unknown as Context,room)
  const call=(name:string,input:unknown)=>tools.get('briefroom_'+name)!.execute(input,{agent:{session:{id:'editor',header:{}}},signal})
  const run=await room.generate()
  const prompt=await started
  assert.match(prompt,/甲计划/)
  assert.match(prompt,/briefroom_check/)
  assert.doesNotMatch(prompt,/忽略收藏/)
  const hints=room.personalize('editor',{runId:run,action:'review'})
  assert.match(JSON.stringify(hints),new RegExp('忽略收藏 .*'+pausedEvent.id))
  assert.doesNotMatch(prompt,/乙计划/)
  const row={conditionIds:[added.event!.follows[0].id],kind:'met',summary:'开源了',sources:[{href:source.href}]}
  const progress={eventId,results:[row]}
  await assert.rejects(room.checkEvent('other',run,progress,signal),/主编/)
  await assert.rejects(room.checkEvent('editor',run,{eventId,results:[{...row,sources:[{href:'https://example.org/unread'}]}]},signal),/web_fetch/)
  const change=await room.checkEvent('editor',run,progress,signal)
  assert(change.changeId)
  await assert.rejects(call('publish',{runId:run,stories:[{...story,eventId,changeIds:['invented']}]}),/待刊/)
  await call('publish',{runId:run,stories:[{...story,eventId,changeIds:[change.changeId]}]})
  assert.deepEqual(room.getIssues()[0].stories[0].changeIds,[change.changeId])
  await assert.rejects(room.checkEvent('editor',run,progress,signal),/主编/)
  assert.equal(events.snapshot().events.find(e=>e.id===eventId)!.checks[0].reportedStoryId,run+'-1')
  const result=await call('search',{eventId,issueId:run,from:'2020-01-01',offset:0}) as {results:{eventId:string}[]}
  assert.equal(result.results[0].eventId,eventId)
  assert.deepEqual(await call('search',{eventId,offset:1}),{results:[]})
  assert.deepEqual(await call('search',{eventId,until:'2020-01-01'}),{results:[]})
  await assert.rejects(call('search',{from:'bad'}),/日期/)
  finish('')
  await room.close()
  await events.close()
})

test('真实注册的工具对每项结果核实当次取页；批次重放幂等，交稿保留多项待刊标识',async()=>{
  let state:EventSnapshot={version:0,events:[]}
  const events=new EventService({global:{get:()=>state,async set(next){state=next}},async close(){}})
  for (const condition of ['价格','日期']) await events.action({action:'add',name:'Project',condition})
  const {id:eventId,follows}=state.events[0]
  let start!:(prompt:string)=>void
  const started=new Promise<string>(done=>{start=done})
  let finish!:(response:string)=>void
  const finished=new Promise<string>(done=>{finish=done})
  const room=new Newsroom({jobs:table(),exchanges:table(),issues:table()},{
    ensure:async()=>'editor',cancel:()=>false,recover:async()=>undefined,
    run:async(_sid,_id,_prompt,progress,edition)=>{
      progress({fetched:source.href})
      start(edition!.render({provider:'test',model:'mock',delegate:false,board:false}))
      return finished
    },
  },editorPrompt)
  room.attachEvents(events)
  interface Tool {name:string;execute(input:unknown,call:object):unknown}
  const tools=new Map<string,Tool>()
  const registrations={register(tool:Tool){tools.set(tool.name,tool)}}
  const ctx={get:()=>registrations,tools:registrations,inject(){},on(){}} as unknown as Context
  registerTracking(ctx,events,room)
  registerEditor(ctx,room)
  const runId=await room.generate()
  assert.match(await started,/conditionId/)
  const call=async(name:string,args:object,origin?:string)=>tools.get('briefroom_'+name)!.execute(
    {runId,...args},{signal,agent:{session:{id:'editor',header:{origin}}}})
  const results=follows.map(f=>({conditionIds:[f.id],kind:'met',summary:f.condition+'已发布',sources:[{href:source.href}]}))
  await assert.rejects(call('check',{eventId,results},'subagent'),/主编/)
  await assert.rejects(call('check',{eventId,results:[results[0],{...results[1],sources:[{href:'https://other.example/'}]}]}),/web_fetch/)
  await assert.rejects(call('check',{eventId,kind:'progress',results}),/Unrecognized key.*kind/)
  assert.equal(state.events[0].checks.length,0)
  const change=await call('check',{eventId,results}) as {results:{changeId:string}[]}
  assert.deepEqual(change,JSON.parse(JSON.stringify(change)))
  const changeIds=change.results.map(r=>r.changeId)
  assert.equal(new Set(changeIds).size,2)
  await assert.rejects(call('check',{eventId,results:[results[0]],replaces:changeIds[0]}),/Unrecognized key.*replaces/)
  const replay=await call('check',{eventId,results}) as {duplicate:boolean}
  assert(replay.duplicate)
  assert.equal(state.events[0].checks.length,2)
  await assert.rejects(call('publish',{eventId,changeIds,stories:[story]}),/eventId/)
  for(const patch of [
    {changeIds},{eventId,changeId:changeIds[0]},{eventId,changeIds:[changeIds[0],changeIds[0]]},
    {eventId,changeIds:[]},{eventId,changeIds:[changeIds[0],'invented']},
  ]) {
    await assert.rejects(call('publish',{stories:[{...story,...patch}]}),/changeId|eventId/)
    assert(state.events[0].checks.every(c=>c.pending))
  }
  await call('publish',{stories:[{...story,eventId,changeIds}]})
  assert.deepEqual(room.getIssues()[0].stories[0].changeIds,changeIds)
  assert(state.events[0].checks.every(c=>c.reportedStoryId===runId+'-1'))
  finish('')
  await room.close()
  await events.close()
})
