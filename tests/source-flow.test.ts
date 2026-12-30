import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { EventSnapshot } from '../src/events.ts'
import { editorPrompt, registerEditor } from '../src/host/editor.ts'
import { EventService } from '../src/host/events.ts'
import { Newsroom } from '../src/host/newsroom.ts'
import { BriefroomSessions } from '../src/host/sessions.ts'
import { manageSources } from '../src/host/source-identity.ts'
import { sourceView } from '../src/host/source-learning.ts'
import { registerResearch } from '../src/host/source-query.ts'
import type { Storage, Table } from '../src/host/storage.ts'
import { resolveSettings } from '../src/settings.ts'
import { clock, FixtureTable } from './source-fixtures.ts'
import { assertWindows } from './fixtures.ts'
import { readerLibrary } from './personalization-fixtures.ts'
import { workspace } from './workspace-fixture.ts'

const href='https://news.example/release'
const channel={name:'Release Desk',canonicalUrl:'https://news.example/desk'}
const citation={title:'Release notes',publisher:'Studio',href,reading:'full',
  supports:'The studio announced the release date.',channel,insight:'Release history is at the bottom.'}
const story={topic:'Games',label:'Studio',title:'Release',intro:'Released today.',
  questions:['What changed?','Which edition?'],details:['Details'],sources:[citation]}
const lookup={action:'lookup',purpose:'Check date',event:'Release',leadUrl:href,sourceHint:channel}
const fields=resolveSettings({model:{provider:'demo',model:'test'},effort:'high',team:false})
const signal=new AbortController().signal
const scheduledWindow={from:new Date(clock-6*3_600_000).toISOString(),through:new Date(clock).toISOString(),timeZone:'UTC'}

function table<T>():Table<T> {
  const items=new Map<string,T>()
  return {get:key=>items.get(key),entries:()=>items.entries(),async put(key,value){items.set(key,structuredClone(value))}}
}

// Exercise the production session adapter and editorial tools. Only the host,
// workspace allocation and storage media are simulated. A turn is held open
// until the test has finished delivering its native tool events.
async function setup(t:TestContext,delegation:'solo'|'member'|'team'='solo',listen=false) {
  const memory=new FixtureTable(),store=await memory.open()
  const storage:Storage={jobs:table(),issues:table(),exchanges:table()}
  const bus=new EventEmitter()
  type Tool={name:string;execute(input:object,exec:object):Promise<unknown>}
  const tools=new Map<string,Tool>()
  const agents=new Map<string,ReturnType<typeof agent>>()
  const members:string[]=[]
  const {workspaceRegistry,workingDirectory}=workspace(members)
  let hold:Promise<void>,release!:()=>void,admitted!:()=>void
  let turn=0,prompt='',rootId='',board=false
  function agent(id:string) {
    return {id,status:'idle',session:{id,seq:0,header:{}},
      model:{select(){},current:()=>({...fields.model,reasoningEffort:fields.effort})},whenIdle:()=>hold,
      inbox:{nextTurn:[] as {id:string;source:{kind:string}}[],nextStep:[],remove(){}}}
  }
  function create() {
    const next=agent('editor-'+agents.size)
    agents.set(next.id,next)
    members.push(next.id)
    return next
  }
  function claim(sessionId:string,text:string,source:object) {
    prompt=text
    rootId=sessionId
    const input={agent:agents.get(sessionId),message:{source,id:'wake'},turn}
    bus.emit('agent/inbox/inserted',input)
    bus.emit('agent/inbox/claimed',input)
    admitted()
  }
  const llm={
    listProviders:()=>[{id:'demo'}],listModels:async()=>[{id:'test'}],
    resolveModelInfo:async()=>({reasoning:{efforts:[{id:'high'}]}}),resolveCallConfig:async(value:unknown)=>value,
  }
  const registry={register:(tool:Tool)=>tools.set(tool.name,tool),
    getAll:()=>[{name:'subagent'},{name:'team_task_create'}]}
  const services:Record<string,unknown>={
    llm,tools:registry,workingDirectory,
    subagents:delegation==='solo'?undefined:{
      getProvider:()=>({}),resolveMaxDepth:()=>1,capacityOf:()=>({running:0,limit:2}),
      rootOf:()=>agents.get(rootId),waitForTreeWork:async()=>false,
    },
    agentTeams:delegation==='team'?{
      setEnabled:async(_:unknown,value:boolean)=>{board=value},isEnabled:()=>board,
    }:undefined,
  }
  const ctx={
    agents,workspaceRegistry,
    on:(key:string,fn:(...args:unknown[])=>void)=>{bus.on(key,fn);return ()=>bus.off(key,fn)},
    get:(key:string)=>services[key],tools:registry,
    sessionController:{
      resolveAgent:async(id:string)=>({agent:agents.get(id)}),cancel(){},
      prompt:async(p:{sessionId:string;requestId:string;content:{text:string}[]})=>
        claim(p.sessionId,p.content[0].text,{kind:'user',rpcId:p.requestId}),
    },
  } as unknown as Context
  const sessions=new BriefroomSessions(ctx)
  if(listen) t.after(sessions.notices.listen(ctx))
  const persistent=bus.eventNames()
  sessions.binding=async()=>'ready'
  sessions.ensure=async existing=>existing ?? create().id
  const room=new Newsroom(storage,sessions,editorPrompt,()=>({version:0,global:{...fields,team:delegation==='team'},slots:[]}))
  let state:EventSnapshot={version:0,events:[]}
  const events=new EventService({global:{get:()=>state,async set(next){state=next}},async close(){}},()=>clock)
  room.attachSources(store)
  room.attachEvents(events)
  await room.load()
  registerEditor(ctx,room)
  registerResearch(ctx,room)
  t.after(async()=>{release?.();await room.close();await events.close()})
  const call=(name:string,args:object,id:string,origin='user')=>tools.get('briefroom_'+name)!.execute(args,{
    signal,agent:{session:{id,header:{origin}}},
  })
  async function start(mode:'manual'|'delegated'|'scheduled'|'retry'='manual') {
    hold=new Promise<void>(done=>{release=done})
    const started=new Promise<void>(done=>{admitted=done})
    turn++
    prompt=''
    if (mode==='scheduled') {
      const scheduled=create()
      scheduled.inbox.nextTurn.push({id:'wake',source:{kind:'schedule'}})
      const coverage=[{taskId:'task',slotId:'daily',scope:'daily',scheduledAt:scheduledWindow.through,...scheduledWindow}]
      await room.scheduled('scheduled',scheduled.id,{fields,version:0,coverage},{
        messageId:'wake',signal,ready:setup=>{
          scheduled.inbox.nextTurn.shift()
          claim(scheduled.id,setup.prompt,{kind:'schedule'})
        },
      })
    } else if (mode==='delegated') await call('generate',{instructions:'ONE_ISSUE_ONLY'},'ordinary')
    else if (mode==='retry') await room.retry(room.snapshot().edition!.attemptId!)
    else await room.generate()
    await started
    await setImmediate()
    const job=room.snapshot().edition!
    assert.equal(job.status,'running',job.error)
    assert.ok(prompt.includes(job.id))
    const runId=job.id,session=agents.get(job.sessionId!)!.session
    function web(search=false,owner=session,url=href,round=turn,finalUrl=url) {
      const seq=owner.seq,callId='C'+seq
      const send=(event:object)=>bus.emit('session/event',owner,event)
      send({type:'tool/call',seq:owner.seq++,time:clock,
        data:{turn:round,step:1,callId,name:search?'web_search':'web_fetch',arguments:JSON.stringify(search?{queries:['games']}:{url})}})
      send({type:'tool/result',seq:owner.seq++,time:clock,surfaceOp:'append',sourceEventSeqs:[seq],
        data:{turn:round,step:1,message:{toolCallId:callId,source:{kind:'tool',callId},isError:false},
          meta:search?{sources:[{url}]}:{url:finalUrl,statusCode:200}}})
    }
    function catalog(childId:string) {
      bus.emit('session/event',session,{type:'subagent/catalog',seq:session.seq++,time:clock,data:{childId}})
    }
    function contributor() {
      const child=create()
      catalog(child.id)
      let round=0
      return (...requests:{url:string;search?:boolean;finalUrl?:string}[])=>{
        round++
        const activation={id:child.id,runId:'child-run-'+round,parentSessionId:session.id,local:true}
        bus.emit('subagent/start',activation)
        bus.emit('session/event',child.session,{type:'turn/start',data:{turn:round}})
        for(const {search,url,finalUrl} of requests) web(search,child.session,url,round,finalUrl)
        bus.emit('subagent/end',activation)
      }
    }
    function memberFetch(search=false) {
      const research=contributor()
      research({url:href,search})
    }
    async function finish(status='completed') {
      release()
      await setImmediate()
      assert.equal(room.snapshot().edition!.status,status,room.snapshot().edition!.error)
      assert.deepEqual(bus.eventNames(),persistent)
    }
    return {prompt,runId,attempt:job.attemptId,session:session.id,web,memberFetch,contributor,catalog,finish,
      publish:(extra:object={})=>call('publish',{runId,stories:[{...story,...extra}]},session.id),
      research:(args:object=lookup,id=session.id,origin='user')=>call('sources',{runId,...args},id,origin),
    }
  }
  return {room,events,store,memory,storage,start,agents,sessions,bus,create,view:()=>sourceView(store,room.hasEvidence)}
}

test('主编在交稿前复核本地成员的观察，定时与委托入口补证，不查记忆仍可正常交稿',async t=>{
  const f=await setup(t,'member')
  const first=await f.start()
  const review={action:'review'}
  await assert.rejects(first.research(review))
  first.memberFetch()
  await assert.rejects(first.research(review,'other'))
  await assert.rejects(first.research(review,first.session,'subagent'))
  const read=async(edition:typeof first)=>await edition.research(review) as {
    observations:{ref:string}[];methods:{lessonId:string;revision:number}[]
  }
  const [v]=(await read(first)).observations
  const lesson={action:'create',technique:{when:'ゲームの発売日',approach:'地域別に発表日と配信日を区別する'},observations:[v.ref]}
  const report={action:'report',lessons:[lesson]}
  assert.equal((await first.research(report) as {status:string}).status,'queued')
  const plain={sources:[{href,publisher:'Studio',title:'Release notes'}]}
  await first.publish(plain)
  await assert.rejects(first.research(report))
  await first.finish()
  const method=f.view().methods[0]
  assert.equal(method.technique?.when,lesson.technique.when)
  for(const mode of ['scheduled','delegated'] as const) {
    const edition=await f.start(mode)
    assert.ok(edition.prompt.includes(lesson.technique.approach))
    edition.web()
    const {methods:[current],observations:[obs]}=await read(edition)
    assert.equal(current.lessonId,method.id)
    await assert.rejects(edition.research(report))
    await edition.research({action:'report',lessons:[{
      action:'confirm',lessonId:current.lessonId,revision:current.revision,observations:[obs.ref],
    }]})
    await edition.publish(plain)
    await edition.finish()
  }
  assert.equal(f.view().methods[0].groups.length,3)
  const direct=await f.start()
  direct.web()
  await direct.publish(plain)
  await direct.finish()
  assert.equal(f.view().methods[0].groups.length,3)
})

test('手动交稿积累有据经验，普通会话委托和定时入箱按本期线索查询，初始提示仅带通用方法',async t=>{
  const f=await setup(t)
  const first=await f.start()
  first.web()
  const {observations}=await first.research({action:'review'}) as {observations:{ref:string}[]}
  await first.research({action:'report',lessons:[{action:'create',observations:[observations[0].ref],
    technique:{when:'Release',approach:'Compare announcements against independent coverage.'}}]})
  await first.publish()
  await first.publish()
  await assert.rejects(first.research())
  await first.finish()
  const prior=f.view()
  assert.equal(prior.channels[0].observations.length,1)
  assert.equal(prior.channels[0].insights[0].text,citation.insight)
  assert.equal(prior.methods.length,1)
  for(const mode of ['delegated','scheduled'] as const) {
    const next=await f.start(mode)
    assert.notEqual(next.session,first.session)
    assert.equal(next.prompt.includes('ONE_ISSUE_ONLY'),mode==='delegated')
    assert.ok(next.prompt.includes(prior.methods[0].technique.approach))
    assert.doesNotMatch(next.prompt,/Release Desk|news\.example|Release history/)
    await assert.rejects(next.research())
    next.web(true)
    const result=await next.research() as {results:{sourceId:string}[]}
    assert.equal(result.results[0].sourceId,prior.channels[0].id)
    await assert.rejects(next.publish(),/web_fetch/)
    next.web()
    await next.publish({sources:[{...citation,channel:{...channel,name:'发布中心'}}]})
    await next.finish()
  }
  assert.equal(f.storage.issues.get('scheduled')?.coverage?.[0].slotId,'daily')
  assert.equal(f.view().channels.length,1)
  assert.deepEqual(f.view().channels[0].aliases,['发布中心'])
  assert.equal(f.view().channels[0].observations.length,5)
})

test('采编重试重新读取正式引用，未读的上游线索可保留且不能替代正文',async t=>{
  const f=await setup(t)
  const first=await f.start()
  first.web()
  await first.finish('failed')
  const retry=await f.start('retry')
  assert.match(retry.prompt,/unrestricted citation href.*sources.*new or revised checks/)
  const upstream='https://studio.example/original'
  const relay={...citation,upstream,supports:'据工作室公告，游戏今日发售。'}
  await assert.rejects(retry.publish({sources:[relay]}),/web_fetch/)
  retry.web()
  await assert.rejects(retry.publish({sources:[{...relay,href:upstream,upstream:href}]}),/web_fetch/)
  await retry.publish({sources:[relay]})
  await retry.finish()
  assert.equal(f.room.getIssues()[0].stories[0].sources[0].upstream,upstream)
})

test('转载的证据归属须有实际渠道主页，未确认时保留报道但不认领渠道',async t=>{
  const f=await setup(t,'member')
  const relay={publisher:'Original Wire',title:'Release date',href,supports:'The wire report cites the studio announcement.'}
  for(const hint of [undefined,{name:'Wire'}, {name:'Wire',canonicalUrl:'https://original.example/'}]) {
    const edition=await f.start()
    assert.match(edition.prompt,/channel\.canonicalUrl/)
    edition.memberFetch()
    await edition.publish({sources:[hint ? {...relay,channel:hint} : relay]})
    await edition.finish()
    assert.equal(f.storage.issues.get(edition.runId)?.stories[0].sources[0].supports,relay.supports)
    assert.equal(f.view().channels.length,0)
  }
  const confirmed=await f.start()
  confirmed.memberFetch()
  await confirmed.publish({sources:[{...relay,channel}]})
  await confirmed.finish()
  const view=f.view()
  assert.equal(view.channels.length,1)
  assert.deepEqual(view.channels[0].identifiers,[channel.canonicalUrl])
  assert.equal(view.channels[0].observations.length,1)
  assert.equal(view.unassigned,3)
  assert.equal(view.methods.length,0)
})

test('清空或关闭后重新启用，旧采编可以迟到交稿但不能重建记忆，引用独立保留',async t=>{
  const f=await setup(t)
  const first=await f.start()
  first.web()
  await first.publish()
  await first.finish()
  for(const clear of [false,true]) {
    const next=await f.start()
    next.web()
    if (clear) await f.store.update(s=>manageSources(s,{action:'clear',version:s.version}))
    else for(const enabled of [false,true]) await f.store.update(s=>manageSources(s,{action:'update',enabled,version:s.version}))
    const after=structuredClone(f.store.state)
    assert.deepEqual(await next.research(),{status:'unavailable'})
    next.web()
    await next.publish()
    await next.finish()
    assert.deepEqual(f.store.state,after)
  }
  assert.equal(f.view().channels.length,0)
  assert.equal(f.room.getIssues().length,3)
  for(const [,issue] of f.storage.issues.entries()) {
    const [source]=issue.stories[0].sources
    assert.equal(source.href,href)
    assert.equal(source.reading,'full')
    assert.ok(!('channel' in source || 'method' in source || 'insight' in source))
  }
})

test('学习写入失败仍然有独立成刊回执',async t=>{
  const f=await setup(t)
  const a=await f.start()
  const write=t.mock.method(f.memory,'put')
  f.memory.fail=true
  a.web()
  await a.publish()
  await a.finish()
  assert.equal(write.mock.callCount(),1)
  assert.equal(f.store.state.version,0)
  assert.equal(f.storage.issues.get(a.runId)?.stories[0].sources[0].href,href)
  assert.equal(f.storage.jobs.get('editor')?.status,'completed')
})

test('个性化提示与来源学习独立开关，四种组合都能核实、交稿和回读旧引用',async t=>{
  const f=await setup(t)
  const first=await f.start()
  first.web()
  await first.publish()
  await first.finish()
  for(const personalized of [true,false]) for(const enabled of [true,false]) {
    const {library}=readerLibrary()
    library.ticket=()=>personalized?0:undefined
    library.hints=()=>'READER_INTEREST'
    f.room.attachLibrary(library)
    await f.store.update(s=>manageSources(s,{action:'update',enabled,version:s.version}))
    const before=f.store.state.version
    const next=await f.start()
    assert(!next.prompt.includes('READER_INTEREST'))
    assert.equal(next.prompt.includes('purpose=suggest'),personalized)
    const review=()=>f.room.personalize(next.session,{runId:next.runId,action:'review',purpose:'suggest'})
    assert.deepEqual(review(),{status:personalized?'discover_first':'unavailable'})
    assert.equal(next.prompt.includes('Source memory is enabled'),enabled)
    assert.equal(next.prompt.includes('channel.canonicalUrl'),enabled)
    next.web()
    assert.deepEqual(review(),{status:personalized?'discover_first':'unavailable'})
    next.web(true)
    assert.throws(()=>f.room.personalize(next.session,{runId:next.runId,action:'review',purpose:'learn'}),/purpose=suggest/)
    assert.deepEqual(review(),personalized?{status:'ok',hints:'READER_INTEREST'}:{status:'unavailable'})
    assert.equal((await next.research() as {status:string}).status,enabled?'ok':'unavailable')
    await next.publish()
    await next.finish()
    assert.equal(f.store.state.version,before+Number(enabled))
    assert.equal(f.storage.issues.get(first.runId)?.stories[0].sources[0].href,href)
  }
})

test('受托、定时与团队只在当次有效搜索后向主编提供兴趣，不能借另一会话回查或越过重试',async t=>{
  for(const mode of ['manual','delegated','scheduled'] as const) {
    const f=await setup(t,mode==='delegated'?'team':'solo')
    const {library}=readerLibrary()
    library.hints=()=>'Private reminder'
    f.room.attachLibrary(library)
    const next=await f.start(mode)
    const input={runId:next.runId,action:'review' as const}
    assert(!next.prompt.includes('Private reminder'))
    assert.deepEqual(f.room.personalize(next.session,input),{status:'discover_first'})
    if(mode==='delegated') next.memberFetch(true)
    else next.web(true)
    assert.throws(()=>f.room.personalize('other',input))
    assert.throws(()=>f.room.personalize(next.session,{...input,runId:'old'}))
    assert.deepEqual(f.room.personalize(next.session,input),{status:'ok',hints:'Private reminder'})
    if(mode==='manual') {
      await next.finish('failed')
      library.ticket=()=>1 // The prior personalized context has been cleared.
      const retry=await f.start('retry')
      assert.notEqual(retry.session,next.session)
      assert(!retry.prompt.includes('Private reminder'))
      assert.deepEqual(f.room.personalize(retry.session,input),{status:'discover_first'})
      assert.throws(()=>f.room.personalize(next.session,input))
      retry.web()
      await retry.publish()
      await retry.finish()
    } else {
      next.web()
      await next.publish()
      assert.throws(()=>f.room.personalize(next.session,input))
      await next.finish()
    }
  }
})

test('三种协作方式下追踪和记忆与独立发现并存，恢复保留原窗并按本次证据交稿',async t=>{
  t.mock.timers.enable({apis:['Date'],now:clock})
  for(const mode of ['solo','member','team'] as const) {
    const f=await setup(t,mode)
    const {library}=readerLibrary()
    library.ticket=()=>0
    f.room.attachLibrary(library)
    const {id}=(await f.events.action({action:'add',name:'Upcoming release',condition:'Once released'})).event!
    const window={from:new Date(Date.now()-86_400_000).toISOString(),through:new Date().toISOString(),
      timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone}
    const first=await f.start()
    first.web()
    await first.finish('failed')
    t.mock.timers.tick(60_000)
    const retry=await f.start('retry')
    for(const {prompt} of [first,retry]) {
      assertWindows(prompt,window)
      assert.ok(prompt.includes('briefroom_search({})'))
      assert.equal(prompt.includes('Work solo'),mode==='solo')
      assert.equal(prompt.includes('team_task_create'),mode==='team')
      assert.equal(prompt.includes('subagent'),mode!=='solo')
      assert.ok(prompt.includes(id) && prompt.includes('briefroom_check'))
      const instructions=prompt.split('\n').find(line=>line.includes('purpose=suggest')) ?? ''
      assert.match(instructions,/web_search/)
      assert.match(instructions,/local contributor/i)
      assert.match(prompt,/Discover current events first.*briefroom_sources/i)
    }
    assert.match(retry.prompt,/earlier reports and links are leads only.*do not repeat saved checks/i)
    await assert.rejects(retry.publish(),/web_fetch/)
    if(mode==='solo') retry.web()
    else retry.memberFetch()
    await retry.publish()
    await retry.finish()
  }
})

test('本地成员和团队查得的线索对主编有效，同一报道多次成功取页只关联一次采用',async t=>{
  for(const mode of ['member','team'] as const) {
    const f=await setup(t,mode)
    const run=await f.start()
    const env=f.room.snapshot().edition!.environment!
    assert.equal(env.delegate,true)
    assert.equal(env.board,mode==='team')
    run.memberFetch()
    await run.research()
    if (mode==='team') run.web()
    await run.publish()
    await run.finish()
    const visits=f.store.state.channels[0].visits
    assert.equal(visits.length,mode==='team'?2:1)
    const refs=visits.flatMap(v=>v.refs)
    assert.equal(refs.length,1)
    assert.equal(refs[0].candidates.length,visits.length)
  }
})

test('候选摘要不能直接引用，原成员再次激活补证后可与首轮已读来源一起交稿',async t=>{
  const f=await setup(t,'team')
  const run=await f.start()
  const research=run.contributor()
  const update={publisher:'Platform',title:'Release timing',href:'https://platform.example/update'}
  const sources=[citation,update]
  research({url:href},{url:update.href,search:true})
  await assert.rejects(run.publish({sources}),/web_fetch.*Release timing/)
  research({url:update.href})
  await run.publish({sources})
  await run.finish()
})

test('成员取页成功但仅见标题仍需公开依据，另一成员取到正文后主编可直接引用终址',async t=>{
  const f=await setup(t,'team')
  const run=await f.start()
  const headline={publisher:'Wire',title:'Release date',href:'https://wire.example/story',reading:'title'}
  const restricted={...headline,restricted:true}
  const link='https://news.example/latest'
  const scout=run.contributor()
  scout({url:headline.href})
  await assert.rejects(run.publish({sources:[headline]}),/restricted/)
  await assert.rejects(run.publish({sources:[restricted]}),/公开来源/)

  const verifier=run.contributor()
  verifier({url:link,finalUrl:href})
  await assert.rejects(run.publish({sources:[restricted,{...citation,href:link}]}),/web_fetch.*Release notes/)
  await run.publish({sources:[restricted,citation]})
  await run.finish()
  assert.deepEqual(f.room.getIssues()[0].stories[0].sources.map(s=>s.href),[headline.href,href])
})

test('原会话重试可单独唤醒上次的下级成员，仅接收本轮新建记录、回报和取页',async t=>{
  const f=await setup(t,'team',true)
  const first=await f.start()
  const parent=f.create(),child=f.create()
  const activate=(agent:typeof parent,parentSessionId:string,round:number)=>{
    const activation={id:agent.id,runId:'active-'+round,parentSessionId,local:true}
    f.bus.emit('subagent/start',activation)
    f.bus.emit('session/event',agent.session,{type:'turn/start',data:{turn:round}})
    return ()=>f.bus.emit('subagent/end',activation)
  }
  const catalog=(owner:typeof parent,childId:string)=>f.bus.emit('session/event',owner.session,
    {type:'subagent/catalog',seq:owner.session.seq++,data:{childId}})
  first.catalog(parent.id)
  const endParent=activate(parent,first.session,1)
  catalog(parent,child.id)
  const endChild=activate(child,parent.id,1)
  first.web(false,child.session,href,1)
  endChild()
  endParent()
  await first.finish('failed')
  const retry=await f.start('retry')
  assert.equal(retry.session,first.session)
  assert.equal(f.room.snapshot().edition?.memberCount,2)
  const done=activate(child,parent.id,2)
  await assert.rejects(retry.publish(),/web_fetch/)
  catalog(child,f.create().id)
  assert.equal(f.room.snapshot().edition?.memberCount,3)
  retry.web(false,child.session,href,2)
  done()
  f.bus.emit('agent/inbox/inserted',{agent:f.agents.get(first.session),message:{
    id:'update',source:{kind:'agent-message',senderSessionId:child.id},
  }})
  await retry.publish()
  await retry.finish()
})

test('原主编和换会话重试累计同一期的创建人数，复用不加人，超额仍可交稿，下期重新计数',async t=>{
  const f=await setup(t,'team',true)
  const first=await f.start()
  const scout=first.contributor()
  scout({url:href})
  first.memberFetch()
  first.memberFetch()
  await first.finish('failed')
  const ids=f.storage.jobs.get('editor')!.memberIds!
  assert.equal(new Set(ids).size,3)
  assert.equal(f.room.snapshot().edition!.memberCount,3)
  assert.equal(f.room.snapshot().edition!.memberIds,undefined)

  const resumed=await f.start('retry')
  assert.equal(resumed.session,first.session)
  assert.match(resumed.prompt,/Already created 3.*at most 1 additional subagent/)
  // A repeated catalog entry and a new activation of an existing member
  // both leave the cumulative count intact. Only fresh evidence is valid.
  resumed.catalog(ids[0])
  await assert.rejects(resumed.publish(),/web_fetch/)
  scout({url:href})
  assert.equal(f.room.snapshot().edition!.memberCount,3)
  resumed.memberFetch()
  await resumed.finish('failed')
  assert.equal(f.room.snapshot().edition!.memberCount,4)

  f.agents.get(resumed.session)!.session.seq++
  const replacement=await f.start('retry')
  assert.notEqual(replacement.session,first.session)
  assert.equal(replacement.runId,first.runId)
  assert.match(replacement.prompt,/limit of 4.*reached.*Do not create any more subagents/)
  await assert.rejects(replacement.publish(),/web_fetch/)
  replacement.memberFetch()
  assert.equal(f.room.snapshot().edition!.memberCount,5)
  await replacement.publish()
  await replacement.finish()
  const stored=f.storage.jobs.get('editor')!
  assert.equal(stored.memberCount,5)
  assert.equal(new Set(stored.memberIds).size,5)
  assert.deepEqual(stored.memberIds!.slice(0,3),ids)

  const next=await f.start()
  assert.notEqual(next.runId,first.runId)
  assert.match(next.prompt,/Create at most 4 subagents/)
  assert.doesNotMatch(next.prompt,/Already created|has been reached/)
  assert.equal(f.room.snapshot().edition!.memberCount ?? 0,0)
  next.memberFetch()
  assert.equal(f.room.snapshot().edition!.memberCount,1)
  await next.finish('failed')
})

test('重试连点中仅最先通过核对的请求可以占用原主编，后者不能改写准入 ID',async t=>{
  const f=await setup(t,'team',true)
  const a=await f.start()
  await a.finish('failed')
  const retry=f.start('retry')
  await assert.rejects(f.room.retry(a.attempt!),/状态已更新/)
  const b=await retry
  assert.equal(b.session,a.session)
  assert.equal(f.room.current(b.session),a.runId)
  b.web()
  await b.publish()
  await b.finish()
})

test('手动采编跨日换会话重试沿用首次窗口，新一期重新取窗且不推进定时覆盖',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-30T01:12:53.353+08:00')})
  const f=await setup(t)
  const first=await f.start()
  const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone
  const initial={from:'2026-12-28T17:12:53.353Z',through:'2026-12-29T17:12:53.353Z',timeZone}
  assertWindows(first.prompt,initial)
  await first.finish('failed')
  f.agents.get(first.session)!.session.seq++
  t.mock.timers.tick(86_400_000)
  const retry=await f.start('retry')
  assert.notEqual(retry.session,first.session)
  assert.equal(f.room.snapshot().edition!.startedAt,Date.now())
  assertWindows(retry.prompt,initial)
  retry.web()
  await retry.publish()
  await retry.finish()
  assert.equal(f.storage.issues.get(first.runId)!.coverage,undefined)

  t.mock.timers.tick(3_600_000)
  const next=await f.start()
  assertWindows(next.prompt,{from:'2026-12-29T18:12:53.353Z',through:'2026-12-30T18:12:53.353Z',timeZone})
  await next.finish('failed')
})

test('委托和定时采编原会话重试沿用各自窗口，保留要求、单独授权和重新取页',async t=>{
  t.mock.timers.enable({apis:['Date'],now:clock+86_400_000})
  for(const mode of ['delegated','scheduled'] as const) {
    const f=await setup(t,'team')
    const a=await f.start(mode)
    const expected=mode==='scheduled' ? scheduledWindow : {
      from:new Date(Date.now()-86_400_000).toISOString(),through:new Date().toISOString(),
      timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,
    }
    assertWindows(a.prompt,expected)
    a.memberFetch()
    await a.finish('failed')
    t.mock.timers.tick(3_600_000)
    const b=await f.start('retry')
    assertWindows(b.prompt,expected)
    assert.equal(b.session,a.session)
    assert.equal(b.runId,a.runId)
    assert.notEqual(b.attempt,a.attempt)
    assert.ok(b.prompt.includes(b.attempt!))
    if(mode==='delegated') assert.match(b.prompt,/ONE_ISSUE_ONLY/)
    else assert.equal(f.room.snapshot().edition?.configuration?.coverage?.[0].slotId,'daily')
    await assert.rejects(b.publish(),/web_fetch/)
    b.web()
    await b.publish()
    await b.finish()
  }
})

test('旧主编被接管、有待处理消息、已归档或模型改变时重试新建会话',async t=>{
  for(const reason of ['used','pending','archived','model','busy']) {
    const f=await setup(t,'member')
    const a=await f.start()
    await a.finish('failed')
    const agent=f.agents.get(a.session)!
    if(reason==='used') agent.session.seq++
    if(reason==='pending') agent.inbox.nextTurn.push({id:'user',source:{kind:'user'}})
    if(reason==='archived') f.sessions.binding=async()=>'archived'
    if(reason==='model') agent.model.current=()=>({model:'other',reasoningEffort:'high'})
    if(reason==='busy') agent.status='running'
    const b=await f.start('retry')
    assert.notEqual(a.session,b.session)
    await b.finish('failed')
  }
})

test('单人重试沿用会话，但重新发现线索和取页后才能查询与交稿',async t=>{
  const f=await setup(t)
  f.room.attachLibrary(readerLibrary().library)
  const a=await f.start()
  a.web()
  a.web(true)
  assert.deepEqual(f.room.personalize(a.session,{action:'review',runId:a.runId}),{status:'ok',hints:''})
  await a.research()
  await a.finish('failed')
  const b=await f.start('retry')
  assert.equal(b.session,a.session)
  assert.equal(b.runId,a.runId)
  assert.notEqual(b.attempt,a.attempt)
  assert.deepEqual(f.room.personalize(b.session,{action:'review',runId:b.runId}),{status:'discover_first'})
  await assert.rejects(b.research())
  await assert.rejects(b.publish(),/web_fetch/)
  b.web()
  await b.research()
  await b.publish()
  await b.finish()
  assert.equal(f.view().channels[0].observations.length,1)
})

test('记忆关闭后主编仍能凭已分配的待刊变化回查历史证据，历史不能代替当期读取',async t=>{
  const f=await setup(t)
  const {id:eventId,follows}=(await f.events.action({action:'add',name:'Upcoming release',condition:'Once released'})).event!
  const a=await f.start()
  a.web()
  const change=await f.room.checkEvent(a.session,a.runId,{
    eventId,results:[{conditionIds:[follows[0].id],kind:'met',summary:'Available now',
      sources:[{href,channel,reading:'full',insight:citation.insight}]}],
  },signal)
  assert.ok(change.changeId)
  await a.finish('failed')
  assert.equal(f.view().channels[0].insights[0].text,citation.insight)
  await f.store.update(s=>manageSources(s,{action:'update',enabled:false,version:s.version}))
  const b=await f.start('retry')
  assert.ok(b.prompt.includes(change.changeId))
  assert.ok(!b.prompt.includes(href))
  const request={action:'pending',eventId,changeId:change.changeId}
  await assert.rejects(b.research(request,'other'))
  await assert.rejects(b.research(request,b.session,'subagent'))
  await assert.rejects(b.research({...request,changeId:'fake'}))
  assert.deepEqual(await b.research(request),{historical:true,sources:[href]})
  assert.deepEqual(await b.research(),{status:'unavailable'})
  const extra={eventId,changeIds:[change.changeId]}
  await assert.rejects(b.publish(extra),/web_fetch/)
  b.web()
  await b.publish(extra)
  await b.finish()
  assert.equal(f.view().channels[0].observations.length,1)
  assert.equal(f.events.snapshot().events[0].checks[0].reportedStoryId,b.runId+'-1')
})

test('补核重放逐项去重，重试修订须重取页且只撤回对应核查的旁注',async t=>{
  const f=await setup(t)
  for(const condition of ['Release date','Price'])
    await f.events.action({action:'add',name:'Release',condition})
  const {id:eventId,follows}=f.events.snapshot().events[0]
  const [date,price]=follows.map(({id},i)=>({
    conditionIds:[id],kind:'progress',summary:i?'Price announced':'Date announced',
    sources:[{href,channel,insight:i?'Price table':'Release date table'}],
  }))
  const a=await f.start()
  a.web()
  const first=await f.room.checkEvent(a.session,a.runId,{eventId,results:[date]},signal)
  const batch=await f.room.checkEvent(a.session,a.runId,{eventId,results:[date,price]},signal)
  assert.equal(batch.results?.length,2)
  await a.finish('failed')
  assert.equal(f.store.state.channels[0].visits[0].refs.length,2)
  const b=await f.start('retry')
  const historical={action:'pending',eventId,changeId:first.changeId}
  assert.deepEqual(await b.research(historical),{historical:true,sources:[href]})
  const update={eventId,results:[{...date,replaces:first.changeId,kind:'unchanged',summary:'Not confirmed',
    sources:[{href,channel,insight:'The date is a placeholder.'}]}]}
  await assert.rejects(f.room.checkEvent(b.session,b.runId,update,signal),/web_fetch/)
  b.web()
  assert.ok((await f.room.checkEvent(b.session,b.runId,update,signal)).ok)
  await assert.rejects(b.research(historical),/pending/)
  assert.deepEqual(await b.research({...historical,changeId:batch.results![1].changeId}),{historical:true,sources:[href]})
  assert.deepEqual(f.view().channels[0].insights.map(i=>i.text),['Price table'])
  await b.publish({eventId,changeIds:[batch.results![1].changeId],sources:[{href,title:'News',publisher:'Desk'}]})
  await b.finish()
  const view=f.view().channels[0]
  assert.equal(view.observations.length,2)
  assert.deepEqual(view.insights.map(i=>i.text).sort(),['Price table','The date is a placeholder.'])
})

test('本地成员先后带回材料，主编可先报未核实，按新证据修订再补查另一条件',async t=>{
  const f=await setup(t,'member')
  for(const condition of ['Approval','Consideration'])
    await f.events.action({action:'add',name:'Acquisition',condition})
  const {id:eventId,follows}=f.events.snapshot().events[0]
  const [approval,price]=follows.map(f=>f.id)
  const a=await f.start()
  const submit=(results:object[])=>f.room.checkEvent(a.session,a.runId,{eventId,results},signal)
  const initial=await submit([{conditionIds:[approval],kind:'failed',summary:'No official statement yet'}])
  assert(initial.checkId && !initial.changeId)
  const decision={conditionIds:[approval],replaces:initial.checkId,kind:'met',summary:'Approved',sources:[{href}]}
  await assert.rejects(submit([decision]),/web_fetch/)
  a.memberFetch()
  const approved=await submit([decision])
  assert(approved.changeId)
  a.memberFetch()
  const increased=await submit([{conditionIds:[price],kind:'progress',summary:'Offer increased',sources:[{href}]}])
  assert(increased.changeId)
  await a.publish({eventId,changeIds:[increased.changeId]})
  await assert.rejects(submit([{...decision,replaces:approved.checkId}]),/主编/)
  await a.finish()
  assert.deepEqual(f.events.plan('next',undefined,fields).pending.map(c=>c.changeId),[approved.changeId])
})

test('已排队的核查在实际写入前取消采编，不得记录结果',async t=>{
  const f=await setup(t)
  const {id:eventId,follows}=(await f.events.action({action:'add',name:'Release',condition:'Price'})).event!
  const a=await f.start()
  a.web()
  const queued=f.room.checkEvent(a.session,a.runId,{eventId,results:[{
    conditionIds:[follows[0].id],kind:'met',summary:'Available',sources:[{href}],
  }]},signal)
  await Promise.all([assert.rejects(queued,/主编/), f.room.cancel(a.attempt!)])
  await a.finish('cancelled')
  assert.deepEqual(f.events.snapshot().events[0].checks,[])
})
