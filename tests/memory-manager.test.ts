import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { editorPrompt } from '../src/host/editor.ts'
import { MemoryManager } from '../src/host/memory-manager.ts'
import type { ReviewTask } from '../src/host/memory-session.ts'
import { defaults,type SettingsSlot } from '../src/settings.ts'
import { Newsroom } from '../src/host/newsroom.ts'
import { personalizationSchema,registerPersonalization } from '../src/host/personalization.ts'
import type { Storage,Table } from '../src/host/storage.ts'
import { issues } from './fixtures.ts'
import { readerLibrary } from './personalization-fixtures.ts'

const observation='询问运输附加费用如何分摊'
const topic='最终成本由谁负担'
const exchangeId='PRIVATE_EXCHANGE'
const href='https://example.org/article'
const suggest={action:'review',purpose:'suggest'}
const learn={action:'review',purpose:'learn'}

function table<T>():Table<T> {
  const data=new Map<string,T>()
  return {get:id=>data.get(id),entries:()=>data.entries(),async put(id,row){data.set(id,structuredClone(row))}}
}
function deferred<T>() {
  let resolve!:(value:T)=>void
  const promise=new Promise<T>(done=>{resolve=done})
  return {resolve,promise}
}
type Receipt={status?:string;hints?:string;guidance?:string;evidence?:{evidenceId:string}[];history?:{evidenceId:string}[];interests?:{interestId:string;version:number}[]}

// Exercise the actual tool, edition admission, library and publication order.
// The editor and memory session have separate completion gates, as do durable writes.
async function setup(t:TestContext,available=false,slots:SettingsSlot[]=[]) {
  const storage:Storage={jobs:table(),exchanges:table(),issues:table()}
  const story={...issues[0].stories[0],id:'prior-story',eventId:'prior-story',topic:'航运',
    sources:[{title:'Public source',publisher:'PRIVATE_PUBLISHER',href}]}
  await storage.issues.put('prior',{...issues[0],id:'prior',runId:'prior',sessionId:'old',publishedAt:Date.now(),stories:[story]})
  let serial=0,prompt='',discover!:()=>void,turn=deferred<string>()
  const sessions:ConstructorParameters<typeof Newsroom>[1]={
    ensure:async id=>id ?? 'lead-'+(++serial),
    async run(sessionId,attemptId,_,progress,edition){
      const environment={provider:'test',model:'test',delegate:available,board:false}
      progress({status:'running',environment,fetched:href})
      prompt=edition!.render(environment)
      discover=()=>edition!.observe!({attemptId,sessionId,activationId:attemptId,callSeq:1,at:Date.now(),
        tool:'web_search',outcome:'success',hits:[{position:1,url:href}]})
      return turn.promise
    },
    cancel(){turn.resolve('');return true},recover:async()=>undefined,
  }
  const room=new Newsroom(storage,sessions,editorPrompt,()=>({version:0,global:{},slots}))
  await room.load()
  const {library,stored}=readerLibrary(()=>room.getIssues())
  room.attachLibrary(library)
  await library.answered(0,story.id,{exchangeId,origin:'manual',observation})
  const record=()=>{
    const data=stored()
    assert(data && !Array.isArray(data))
    return data
  }
  const evidence=record().signals[0].id
  const changes=[{action:'create',topic,evidenceIds:[evidence]}]
  const calls:(ReviewTask & {finish:(outcome:'completed'|'stopped'|'failed')=>void})[]=[]
  const roots:string[]=[],retired:string[]=[]
  let detach!:(id:string)=>void
  const manager=new MemoryManager(library,{
    async ensure(existing,title) {
      assert.match(title,/记忆管理/)
      const id=existing ?? 'root-'+roots.length
      roots.push(id)
      return id
    },
    retire(_,id){retired.push(id)},
    onDetached(cb){detach=cb;return ()=>{}},
    run(task){
      return new Promise(resolve=>{
        const finish=(outcome:'completed'|'stopped'|'failed')=>{task.ended?.();resolve(outcome)}
        calls.push({...task,finish})
        task.signal.addEventListener('abort',()=>finish('stopped'),{once:true})
      })
    },
  },()=>'zh',()=>[])
  room.attachManager(manager)
  let tool!:{execute:(input:object,exec:object)=>Promise<Receipt>
    output:{render:(input:object,value:Receipt)=>{text:string}[]}}
  registerPersonalization({on(){},get:()=>({register(value:typeof tool){tool=value}})} as unknown as Context,room)
  const invoke=async(input:object,id:string,origin='user')=>{
    const value=await tool.execute(input,{agent:{id,session:{id,header:{origin}}},signal:new AbortController().signal})
    assert.deepEqual(JSON.parse(JSON.stringify(value)),value,'DSH requires lossless JSON')
    const [{text}]=tool.output.render(input,value)
    if(value.guidance){
      const {guidance,...page}=value
      assert(text.startsWith(guidance))
      assert.deepEqual(JSON.parse(text.split('\n').at(-1)!),page)
      if(value.evidence?.length) assert.match(text,/evidence\[\]\.evidenceId \(string\)/)
      if(value.interests?.length) assert.match(text,/interests\[\]\.interestId \(string\)/)
    } else if(value.status==='already_saved') assert.match(text,/already saved/)
    else if(value.status==='discover_first') {
      assert.match(text,/web_search/)
      assert.match(text,/local contributor/i)
    }
    else if(value.status==='unavailable') assert.match(text,/without suggestions/i)
    else if(value.status==='ok') assert(!text.includes(exchangeId))
    return value
  }
  function memory(index=0) {
    const task=calls[index]
    const {requestId:runId,sessionId}=task
    const call=(input:object=learn,id=sessionId,origin='user')=>invoke({runId,...input},id,origin)
    const claim=()=>{
      const prompt=task.prompt()
      assert(prompt?.includes(runId))
      privateFree(prompt)
      task.claimed()
    }
    return {task,claim,call,report:()=>call({action:'report',changes,reviewed:[]})}
  }
  t.after(async()=>{
    turn.resolve('')
    await room.close()
    await library.close()
  })
  const privateFree=(value:unknown)=>{
    const text=JSON.stringify(value)
    for(const raw of [observation,exchangeId,evidence,topic]) assert(!text.includes(raw))
  }
  async function start(retry?:string,slotId?:string) {
    turn=deferred<string>()
    const runId=retry?await room.retry(retry):await room.generate(undefined,undefined,undefined,slotId)
    await setImmediate()
    const job=room.snapshot().edition!
    assert.equal(job.status,'running',job.error)
    assert.doesNotMatch(prompt,/PRIVATE_EXCHANGE|询问运输附加费用如何分摊|briefroom-review-/)
    const session=job.sessionId!,attempt=job.attemptId!
    const call=(input:object,id=session,origin='user')=>invoke({runId,...input},id,origin)
    const publish=()=>room.publish(session,runId,{...issues[0],id:runId,stories:[
      {...story,id:runId+'-1',eventId:runId+'-1',topic:job.configuration?.fields.topics[0] ?? story.topic},
    ]})
    async function finish(status='completed') {
      turn.resolve('')
      await setImmediate()
      assert.equal(room.snapshot().edition?.status,status,room.snapshot().edition?.error)
      privateFree(room.snapshot().edition)
      if(status==='completed') assert.equal(storage.issues.get(runId)?.runId,runId)
    }
    return {runId,attempt,session,call,discover,publish,finish}
  }
  const issue=(runId:string,provider='test')=>({...room.getIssues()[0],runId,
    environment:{provider,model:'test',board:false,delegate:false}})
  const publish=(runId:string,provider?:string)=>manager.published(issue(runId,provider))
  return {start,room,library,manager,storage,record,calls,roots,retired,changes,evidence,memory,detach,issue,publish,story}
}

test('交稿写入后才投递，无子代理也可运行。主编只读建议，旧委派及跨会话归纳无效',async t=>{
  const f=await setup(t)
  await f.library.action({action:'save',storyId:f.story.id,value:true,version:0})
  const a=await f.start()
  assert.equal((await a.call(suggest)).status,'discover_first')
  a.discover()
  const suggestions=await a.call(suggest)
  assert.equal(suggestions.status,'ok')
  assert.equal(suggestions.guidance,undefined)
  await assert.rejects(a.call(learn))
  await assert.rejects(a.call({action:'report',changes:f.changes}))
  assert(!personalizationSchema.safeParse({runId:a.runId,action:'delegate'}).success)
  const gate=deferred<void>()
  const put=f.storage.issues.put
  f.storage.issues.put=async(id,row)=>{await gate.promise;await put(id,row)}
  const pending=[a.publish(),a.publish()]
  await setImmediate()
  assert.equal(f.calls.length,0)
  gate.resolve()
  await Promise.all(pending)
  await setImmediate()
  assert.equal(f.record().exposures?.[0]?.issueId,a.runId)
  assert.equal(f.calls.length,1)
  const b=f.memory()
  assert.equal(f.library.reviewer()?.status,'waiting')
  await assert.rejects(b.call())
  b.claim()
  assert.equal(f.room.settingsRequest(b.task.sessionId,b.task.requestId,'删除兴趣'),undefined)
  assert.equal(f.room.settingsRequest(b.task.sessionId,'reader','为什么'), '为什么')
  await assert.rejects(b.call(learn,a.session))
  await assert.rejects(b.call(learn,undefined,'subagent'))
  await assert.rejects(b.report())
  const review=await b.call()
  assert.equal(review.evidence?.[0]?.evidenceId,f.evidence)
  const guide=readFileSync(new URL('../guidance/interest-review.md',import.meta.url),'utf8').trim()
  assert.equal(review.guidance,guide)
  assert.match(guide,/Do not search, delegate/)
  assert.match(guide,/reader intervenes/)
  await a.finish()
  await a.publish()
  assert.equal(f.record().items.length,0)
  const next=await f.start()
  next.discover()
  assert.equal((await b.report()).status,'saved')
  assert.equal((await b.report()).status,'already_saved')
  assert(!(await next.call(suggest)).hints?.includes(topic))
  b.task.finish('completed')
  await setImmediate()
  assert.equal(f.library.reviewer()?.status,'idle')
  await assert.rejects(b.call())
  await next.publish()
  await next.finish()
  assert.equal(f.calls.length,1)
  const third=await f.start()
  third.discover()
  assert((await third.call(suggest)).hints?.includes(topic))
})

test('未成功交稿、取消和失败不触发。成功重试无需主编索取建议，重复通知不重放',async t=>{
  for(const failedWrite of [true,false]){
    const f=await setup(t,true)
    const a=await f.start()
    if(failedWrite){
      const put=f.storage.issues.put
      f.storage.issues.put=async()=>{throw Error('write failed')}
      await assert.rejects(a.publish(),/write failed/)
      f.storage.issues.put=put
      await a.finish('failed')
    }else{
      await f.room.cancel(a.attempt)
      await a.finish('cancelled')
    }
    assert.equal(f.calls.length,0)
    const b=await f.start(a.attempt)
    assert.equal(a.runId,b.runId)
    await b.publish()
    await b.finish()
    const m=f.memory()
    m.claim()
    await m.call()
    m.task.finish('failed')
    await setImmediate()
    f.publish(a.runId)
    await setImmediate()
    assert.equal(f.calls.length,1)
    assert.equal(f.library.reviewer()?.status,'failed')
    assert.equal(f.record().signals[0].reviewedAt,undefined)
  }
})

test('分别出刊的严格时段可跨题材归纳，范围只约束主编建议，明确排除也约束回顾',async t=>{
  const f=await setup(t,false,['航运','财经','游戏'].map((id,index)=>({
    id,name:id,time:['07:00','17:00','20:00'][index],timeZone:'UTC',days:[1],
    overrides:{scope:'only',topics:[id]},
  })))
  const evening=await f.start(undefined,'财经')
  await evening.publish()
  await evening.finish()
  assert.equal(f.calls.length,1,'仅财经的晚报仍应触发航运追问的回顾')
  const first=f.memory()
  first.claim()
  assert.equal((await first.call()).evidence?.[0]?.evidenceId,f.evidence)
  await first.report()
  first.task.finish('completed')
  await setImmediate()

  await f.library.answered(0,evening.runId+'-1',{exchangeId:'tariff',origin:'manual',observation:'进口税会转嫁给消费者吗'})
  const morning=await f.start(undefined,'航运')
  morning.discover()
  assert((await morning.call(suggest)).hints?.includes(topic))
  await morning.publish()
  await morning.finish()
  assert.equal(f.calls.length,2)
  const second=f.memory(1)
  second.claim()
  const page=await second.call()
  assert.deepEqual(page.history?.map(s=>s.evidenceId),[f.evidence])
  assert.equal(page.evidence?.length,1)
  const [item]=page.interests!
  await second.call({action:'report',changes:[
    {action:'update',interestId:item.interestId,version:item.version,evidenceIds:[page.evidence![0].evidenceId]},
  ]})
  second.task.finish('completed')
  await setImmediate()

  const games=await f.start(undefined,'游戏')
  games.discover()
  assert.equal((await games.call(suggest)).hints,'')
  await f.library.answered(0,f.story.id,{exchangeId:'extra',origin:'manual',observation:'绕行会延迟多久'})
  await games.publish()
  await games.finish()
  const third=f.memory(2)
  third.claim()
  const combined=await third.call()
  assert.equal(combined.interests?.[0]?.interestId,item.interestId)
  assert.equal(combined.history?.length,2)
  await f.library.memory({action:'exclude',version:0,topic:'财经'})
  const refreshed=await third.call()
  assert.deepEqual(refreshed.interests,[])
  assert.deepEqual(refreshed.history,[])
  assert.equal(refreshed.evidence?.length,1)
  assert.equal(f.library.hints(defaults),'')
  await third.call({action:'report',changes:[],reviewed:[refreshed.evidence![0].evidenceId]})
  third.task.finish('completed')
})

test('忙时合并同一模型的待办，开始后冻结依据，后续模型切换到独立根',async t=>{
  const f=await setup(t)
  const story={...f.story,id:'games',topic:'游戏'}
  await f.storage.issues.put('games',{...f.issue('games'),id:'games',stories:[story]})
  await f.room.load()
  f.publish('one')
  await setImmediate()
  const a=f.memory()
  await f.library.answered(0,'games',{exchangeId:'second',origin:'manual',observation:'补贴覆盖范围'})
  f.publish('two')
  f.publish('other','external')
  a.claim()
  await f.library.answered(0,'games',{exchangeId:'third',origin:'manual',observation:'谁承担费用'})
  const rows=(await a.call()).evidence!
  assert.equal(rows.length,2)
  await a.call({action:'report',changes:[],reviewed:rows.map(s=>s.evidenceId)})
  assert.equal(f.calls.length,1)
  a.task.finish('completed')
  await setImmediate()
  const b=f.memory(1)
  b.claim()
  assert.equal((await b.call()).evidence?.length,1)
  assert.notEqual(a.task.sessionId,b.task.sessionId)
  assert.equal(b.task.environment.provider,'external')
  assert.equal(f.calls.length,2)
})

test('插话使旧提交作废，明确纠正优先，未冲突的依据可重读后继续处理',async t=>{
  const f=await setup(t)
  await f.library.answered(0,f.story.id,{exchangeId:'2',origin:'manual',observation:'运费保险',shortInterest:'航运保险'})
  f.publish('first')
  await setImmediate()
  const a=f.memory()
  a.claim()
  const page=await a.call()
  const old=page.interests![0]
  a.task.interrupted(true)
  await assert.rejects(a.call(),/reader/)
  await assert.rejects(a.report(),/reader/)
  a.task.interrupted(false)
  await assert.rejects(a.report(),/Refresh/)
  await a.call()
  await f.library.memory({action:'correct',topic:'航运保险',replacement:'保险费用的承担者',version:0})
  await assert.rejects(a.report(),/Refresh/)
  assert.deepEqual((await a.call()).interests,[])
  await assert.rejects(a.call({action:'report',changes:[{action:'update',stage:'long',interestId:old.interestId,version:old.version,evidenceIds:[f.evidence]}]}))
  await a.report()
  a.task.finish('stopped')
  await setImmediate()
  const snapshot=f.library.snapshot()
  assert(snapshot.interests.find(i=>i.topic==='保险费用的承担者')?.corrected)
  assert(snapshot.interests.find(i=>i.topic===topic))
  assert.equal(snapshot.reviewer?.status,'stopped')
  assert.equal(snapshot.reviewer?.lastReviewedAt,f.library.lastReview()?.at)
})

test('停止、归档、关闭、清空及卸载都撤回授权，未处理记录仅在下次正式刊回顾',async t=>{
  for(const action of ['archive','disable','clear','stop','close']){
    const f=await setup(t)
    f.publish('first')
    await setImmediate()
    const a=f.memory()
    a.claim()
    await a.call()
    if(action==='disable') await f.library.memory({action:'update',enabled:false,version:0})
    if(action==='clear') await f.library.memory({action:'clear',version:0})
    if(action==='archive') f.detach(a.task.sessionId)
    if(action==='stop') a.task.finish('stopped')
    if(action==='close') await f.manager.close()
    await setImmediate()
    await assert.rejects(a.report())
    assert.equal(f.record().items.length,0)
    assert.equal(f.calls.length,1)
    if(action==='disable'){
      f.publish('off')
      await f.library.memory({action:'update',enabled:true,version:1})
    }
    f.publish('next')
    await setImmediate()
    if(action==='clear'||action==='close'){
      assert.equal(f.calls.length,1)
      if(action==='clear') assert.equal(f.library.reviewer(),undefined)
    }else{
      assert.equal(f.calls.length,2)
      assert.equal(f.roots[0]===f.roots[1],action!=='archive')
    }
  }
})

test('预订更换只影响下一次，已保存后中断不重放，冷启动按回执核对',async t=>{
  const f=await setup(t)
  f.publish('one')
  await setImmediate()
  const a=f.memory()
  a.claim()
  await a.call()
  await f.library.memory({action:'replaceSession',version:0})
  await a.report()
  a.task.finish('stopped')
  await setImmediate()
  await f.library.updateReviewer(s=>({...s,status:'running'}))
  await f.manager.restore()
  assert.equal(f.library.reviewer()?.status,'idle')
  f.publish('empty')
  await setImmediate()
  assert.equal(f.roots.length,1)
  assert(f.library.reviewer()?.replaceNext)
  await f.library.answered(0,f.story.id,{exchangeId:'next',origin:'manual',observation:'绕行后船期怎么调整'})
  f.publish('two')
  await setImmediate()
  assert.notEqual(f.roots[0],f.roots[1])
  assert.equal(f.library.reviewer()?.replaceNext,false)
  assert.equal(f.record().items.length,1)
  f.memory(1).task.finish('failed')
  await setImmediate()
  await f.library.updateReviewer(s=>({...s,status:'waiting'}))
  await f.manager.restore()
  await f.manager.restore()
  assert.deepEqual(f.retired.slice(-2),[f.calls[1].requestId,f.calls[1].requestId])
  assert.equal(f.library.reviewer()?.status,'stopped')
  assert.equal(f.calls.length,2)
})

test('等候空闲不计时，归纳可超过三分钟，十五分钟异常停止后不能写回',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const f=await setup(t)
  f.publish('long')
  await setImmediate()
  const a=f.memory()
  t.mock.timers.tick(20*60_000)
  assert(!a.task.signal.aborted)
  a.claim()
  await a.call()
  t.mock.timers.tick(181_000)
  assert(!a.task.signal.aborted)
  t.mock.timers.tick(12*60_000)
  assert(a.task.signal.aborted)
  await assert.rejects(a.report())
  await setImmediate()
  assert.equal(f.library.reviewer()?.status,'stopped')
  assert.equal(f.record().signals[0].reviewedAt,undefined)
})

test('归纳已存而状态写入失败时，重启以同一请求回执恢复，下一期不重复处理',async t=>{
  const f=await setup(t)
  f.publish('one')
  await setImmediate()
  const a=f.memory()
  a.claim()
  await a.call()
  await a.report()
  const fail=t.mock.method(f.library,'updateReviewer',async()=>{throw Error('metadata offline')})
  a.task.finish('completed')
  await setImmediate()
  assert.equal(f.library.reviewer()?.status,'running')
  assert.equal(f.record().items.length,1)
  fail.mock.restore()
  await f.manager.restore()
  assert.equal(f.library.reviewer()?.status,'idle')
  assert.equal(f.library.reviewer()?.lastReviewedAt,f.library.lastReview()?.at)
  f.publish('two')
  await setImmediate()
  assert.equal(f.calls.length,1)
})

test('建议已交付后主编原地重交保留曝光，记忆服务故障独立于正式刊结果',async t=>{
  const f=await setup(t)
  await f.library.action({action:'save',storyId:f.story.id,value:true,version:0})
  const a=await f.start()
  a.discover()
  assert((await a.call(suggest)).hints)
  const put=f.storage.issues.put
  f.storage.issues.put=async()=>{throw Error('first save failed')}
  await assert.rejects(a.publish(),/first save failed/)
  f.storage.issues.put=put
  t.mock.method(f.library,'updateReviewer',async()=>{throw Error('unavailable')})
  await a.publish()
  await a.finish()
  assert.equal(f.calls.length,0)
  assert.equal(f.record().exposures?.[0]?.issueId,a.runId)
  assert.equal(f.record().signals[0].reviewedAt,undefined)
  assert.equal(f.room.getIssues()[0].runId,a.runId)
})
