import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { editorPrompt } from '../src/host/editor.ts'
import { InterestReview } from '../src/host/interest-review.ts'
import { MemoryDelegation } from '../src/host/memory-delegation.ts'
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
const delegate={action:'delegate'}

function table<T>():Table<T> {
  const data=new Map<string,T>()
  return {get:id=>data.get(id),entries:()=>data.entries(),async put(id,row){data.set(id,structuredClone(row))}}
}
function deferred<T>() {
  let resolve!:(value:T)=>void,reject!:(error:Error)=>void
  const promise=new Promise<T>((done,fail)=>{resolve=done;reject=fail})
  return {resolve,reject,promise}
}
type Receipt={status:string;pending?:{observations:number;interests:number};hints?:string;evidence?:{id:string}[]}

// Exercise the actual tool, edition admission, library and publication order.
// The session and worker have separate completion gates, as do durable writes.
async function setup(t:TestContext,available=true) {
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
  const room=new Newsroom(storage,sessions,editorPrompt)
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
  const changes=[{action:'create',topic,evidence:[evidence]}]
  const result=JSON.stringify({changes,reviewed:[evidence]})
  const worker=deferred<string>()
  const calls:{parent:string;attempt:string;prompt:string;signal:AbortSignal}[]=[]
  if(available) room.attachWorker({
    async run(parent:string,attempt:string,prompt:string,signal:AbortSignal) {
      calls.push({parent,attempt,prompt,signal})
      return worker.promise
    },
  })
  let tool!:{execute:(input:object,exec:object)=>Promise<Receipt>}
  registerPersonalization({on(){},get:()=>({register(value:typeof tool){tool=value}})} as unknown as Context,room)
  t.after(async()=>{
    worker.resolve('')
    turn.resolve('')
    await room.close()
    await library.close()
  })
  const privateFree=(value:unknown)=>{
    const text=JSON.stringify(value)
    for(const raw of [observation,exchangeId,evidence,topic]) assert(!text.includes(raw))
  }
  async function start(retry?:string) {
    turn=deferred<string>()
    const runId=retry?await room.retry(retry):await room.generate()
    await setImmediate()
    const job=room.snapshot().edition!
    assert.equal(job.status,'running',job.error)
    privateFree(prompt)
    const session=job.sessionId!,attempt=job.attemptId!
    const call=(input:object,id=session,origin='user')=>tool.execute({runId,...input},{
      agent:{id,session:{id,header:{origin}}},signal:new AbortController().signal,
    })
    async function launch() {
      discover()
      const receipt=await call(suggest)
      assert.deepEqual(receipt.pending,{observations:1,interests:0})
      privateFree(receipt)
      const submitted=await call(delegate)
      assert.equal(submitted.status,'started')
      privateFree(submitted)
      await setImmediate()
      assert.equal(calls.length,1)
      assert.equal(calls[0].parent,session)
      assert.equal(calls[0].attempt,attempt)
      const page=JSON.parse(calls[0].prompt.split('\n').at(-1)!)
      assert.equal(page.evidence.length,1)
      assert.equal(page.evidence[0].angle,observation)
      assert.equal(page.evidence[0].id,evidence)
      assert.deepEqual(page.interests,[])
      assert.doesNotMatch(calls[0].prompt,/PRIVATE_EXCHANGE|PRIVATE_PUBLISHER|example\.org|exchangeId/)
    }
    const publish=()=>room.publish(session,runId,{...issues[0],id:runId,stories:[
      {...story,id:runId+'-1',eventId:runId+'-1'},
    ]})
    async function finish(status='completed') {
      turn.resolve('')
      await setImmediate()
      assert.equal(room.snapshot().edition?.status,status,room.snapshot().edition?.error)
      privateFree(room.snapshot().edition)
      if(status==='completed') assert.equal(storage.issues.get(runId)?.runId,runId)
    }
    return {runId,attempt,session,call,discover,launch,publish,finish}
  }
  return {start,worker,room,library,storage,record,privateFree,calls,result,changes,evidence}
}

test('委派只接受本期编号，不能指定子会话、附带材料或替专员提交判断',()=>{
  const request={...delegate,runId:'edition'}
  assert(personalizationSchema.safeParse(request).success)
  assert(!personalizationSchema.safeParse(delegate).success)
  for(const extra of [
    {childId:'member'},{parentSessionId:'other'},{attemptId:'run'},{prompt:'supplied'},
    {purpose:'learn'},{offset:0},{storyId:'prior-story'},{observation},{shortInterest:topic},
    {changes:[]},{reviewed:['signal']},
  ]) assert(!personalizationSchema.safeParse({...request,...extra}).success)
})

test('模拟宿主超时后释放专员资格，仍在返回途中的有效答案不可提交',async t=>{
  const timeout=new AbortController()
  const timer=t.mock.method(AbortSignal,'timeout',()=>timeout.signal)
  const review=new InterestReview('new',0)
  const reset=t.mock.method(review,'resetOffers')
  const worker=deferred<string>()
  let signal!:AbortSignal,submits=0
  const task=new MemoryDelegation()
  task.start({run:async(_,__,___,active)=>{signal=active;return worker.promise}},
    'parent',review,{},()=>true,()=>{submits++})
  assert(task.ownsReview)
  assert.equal(timer.mock.calls[0].arguments[0],180_000)
  timeout.abort()
  assert(signal.aborted)
  assert(!task.ownsReview)
  worker.resolve('{"changes":[],"reviewed":["ok"]}')
  await setImmediate()
  assert.equal(submits,0)
  assert.equal(reset.mock.callCount(),1)
})

test('搜索后仅主编可委派，回执不含私人资料，记忆等正式刊写入成功再提交',async t=>{
  const f=await setup(t)
  const first=await f.start()
  assert.notEqual((await first.call(delegate)).status,'started')
  first.discover()
  await assert.rejects(first.call(delegate,'other'))
  await assert.rejects(first.call(delegate,first.session,'subagent'))
  await assert.rejects(first.call({...delegate,runId:'other'}))
  assert.equal(f.calls.length,0)
  await first.launch()
  f.privateFree(await first.call(delegate))
  assert.equal(f.calls.length,1)
  f.privateFree(await first.call(learn))
  f.privateFree(await first.call({action:'report',changes:[{...f.changes[0],topic:'主编自行判断'}]}))
  f.worker.resolve(f.result)
  await setImmediate()
  f.privateFree(await first.call(suggest))
  const gate=deferred<void>()
  const save=f.storage.issues.put
  f.storage.issues.put=async(id,row)=>{await gate.promise;await save(id,row)}
  const publication=first.publish()
  await setImmediate()
  try {
    assert.equal(f.storage.issues.get(first.runId),undefined)
    assert.equal(f.record().items.length,0)
    assert.equal(f.record().signals[0].reviewedAt,undefined)
    await assert.rejects(first.call(delegate))
  } finally { gate.resolve() }
  await publication
  await first.finish()
  assert.deepEqual(f.record().items.map(i=>i.topic),[topic])
  assert.deepEqual(f.record().items[0].refs,[f.evidence])
  const next=await f.start()
  next.discover()
  const receipt=await next.call(suggest)
  assert(receipt.hints?.includes(topic))
  assert(!JSON.stringify(receipt).includes(observation))
  await next.publish()
  await next.finish()
})

test('主编先自行提交时不重复委派，已处理且尚未到期的记录也不触发空任务',async t=>{
  const f=await setup(t)
  const a=await f.start()
  a.discover()
  assert.equal((await a.call(learn)).evidence?.[0].id,f.evidence)
  await a.call({action:'report',reviewed:[f.evidence]})
  assert.notEqual((await a.call(delegate)).status,'started')
  await a.publish()
  await a.finish()
  assert(f.record().signals[0].reviewedAt)
  const next=await f.start()
  next.discover()
  assert.equal((await next.call(suggest)).pending?.observations ?? 0,0)
  assert.notEqual((await next.call(delegate)).status,'started')
  assert.equal(f.calls.length,0)
  await next.publish()
  await next.finish()
})

test('无变更也可明确处理，未完成、格式错误和虚构依据不推进回顾，不阻塞出刊',async t=>{
  for(const outcome of ['unchanged','failed','malformed','foreign']) {
    const f=await setup(t)
    const a=await f.start()
    await a.launch()
    if(outcome==='failed') f.worker.reject(Error(observation))
    else if(outcome==='malformed') f.worker.resolve('{"changes":[')
    else if(outcome==='foreign') f.worker.resolve(JSON.stringify({changes:f.changes,reviewed:['other']}))
    else f.worker.resolve(JSON.stringify({changes:[],reviewed:[f.evidence]}))
    await setImmediate()
    assert.equal(f.record().signals[0].reviewedAt,undefined)
    await a.publish()
    await a.finish()
    assert.equal(f.record().items.length,0)
    assert.equal(!!f.record().signals[0].reviewedAt,outcome==='unchanged',outcome)
  }
})

test('交稿无需等待专员，取消后到达的回执不能写回',async t=>{
  const f=await setup(t)
  const a=await f.start()
  await a.launch()
  const published=a.publish()
  await setImmediate()
  assert.equal(f.storage.issues.get(a.runId)?.runId,a.runId)
  assert(f.calls[0].signal.aborted)
  f.worker.resolve(f.result)
  await published
  await a.finish()
  assert.equal(f.record().items.length,0)
  assert.equal(f.record().signals[0].reviewedAt,undefined)
})

test('清空、关闭再开启及并发新增问答均以用户最新操作为准',async t=>{
  for(const change of ['clear','disable','append']) {
    const f=await setup(t)
    const a=await f.start()
    await a.launch()
    if(change==='clear') await f.library.memory({action:'clear',version:0})
    if(change==='disable') {
      await f.library.memory({action:'update',enabled:false,version:0})
      await f.library.memory({action:'update',enabled:true,version:1})
    }
    if(change==='append') await f.library.answered(0,'prior-story',{exchangeId:'later',origin:'edited',observation:'燃料附加费'})
    assert.equal(f.calls[0].signal.aborted,change!=='append')
    f.worker.resolve(f.result)
    await setImmediate()
    await a.publish()
    await a.finish()
    assert.equal(f.record().items.length,Number(change==='append'))
    if(change==='clear') assert.equal(f.record().signals.length,0)
    if(change==='disable') assert.equal(f.record().signals[0].reviewedAt,undefined)
    if(change==='append') {
      const later=f.record().signals.find(s=>s.exchangeId==='later')
      assert(later && !later.reviewedAt)
      assert.deepEqual(f.record().items[0].refs,[f.evidence])
    }
  }
})

test('取消的委派及交稿失败的已验收结果不传给同一期重试',async t=>{
  for(const failedWrite of [true,false]) {
    const f=await setup(t)
    const a=await f.start()
    await a.launch()
    if(failedWrite) {
      f.worker.resolve(f.result)
      await setImmediate()
      const save=f.storage.issues.put
      f.storage.issues.put=async()=>{throw Error('write failed')}
      await assert.rejects(a.publish(),/write failed/)
      f.storage.issues.put=save
      await a.finish('failed')
    } else {
      await f.room.cancel(a.attempt)
      await a.finish('cancelled')
      assert(f.calls[0].signal.aborted)
    }
    const retry=await f.start(a.attempt)
    assert.equal(retry.runId,a.runId)
    assert.notEqual(retry.attempt,a.attempt)
    f.worker.resolve(f.result)
    await setImmediate()
    retry.discover()
    assert.equal((await retry.call(suggest)).pending?.observations,1)
    await retry.publish()
    await retry.finish()
    assert.equal(f.record().items.length,0)
    assert.equal(f.record().signals[0].reviewedAt,undefined)
  }
})

test('正式刊写入失败后，同一主编原地重新交稿也不能提交旧的归纳或再委派',async t=>{
  for(const delegated of [true,false]) {
    const f=await setup(t)
    const a=await f.start()
    if(delegated) {
      await a.launch()
      f.worker.resolve(f.result)
      await setImmediate()
    } else {
      a.discover()
      assert.equal((await a.call(suggest)).pending?.observations,1)
    }
    const save=f.storage.issues.put
    f.storage.issues.put=async()=>{throw Error('write failed')}
    await assert.rejects(a.publish(),/write failed/)
    f.storage.issues.put=save
    assert.equal(f.record().items.length,0)
    assert.notEqual((await a.call(delegate)).status,'started')
    assert.equal(f.calls.length,Number(delegated))
    await a.publish()
    await a.finish()
    assert.equal(f.record().items.length,0)
    assert.equal(f.record().signals[0].reviewedAt,undefined)
  }
})

test('无原生委派能力时仍允许主编按原路径自行回顾和交稿',async t=>{
  const f=await setup(t,false)
  const a=await f.start()
  a.discover()
  f.privateFree(await a.call(suggest))
  assert.notEqual((await a.call(delegate)).status,'started')
  const page=await a.call(learn)
  assert.equal(page.evidence?.[0].id,f.evidence)
  await a.call({action:'report',changes:f.changes})
  assert.equal(f.record().items.length,0)
  await a.publish()
  await a.finish()
  assert.equal(f.calls.length,0)
  assert.deepEqual(f.record().items.map(i=>i.topic),[topic])
})

test('专员失败后主编需要重新读取本批资料，不能凭未提供给主编的编号写入',async t=>{
  const f=await setup(t)
  const a=await f.start()
  await a.launch()
  f.worker.reject(Error(observation))
  await setImmediate()
  f.privateFree(await a.call(suggest))
  await assert.rejects(a.call({action:'report',changes:f.changes}))
  assert.equal((await a.call(learn)).evidence?.[0].id,f.evidence)
  await a.call({action:'report',changes:f.changes})
  await a.publish()
  await a.finish()
  assert.deepEqual(f.record().items.map(i=>i.topic),[topic])
})

test('专员不能借用主编在其他分页见过的依据，读取不清空待办',async t=>{
  const f=await setup(t)
  for(let i=0;i<32;i++) await f.library.answered(0,'prior-story',{
    origin:'manual',exchangeId:'q'+i,observation:'运单费用 '+i,
  })
  const a=await f.start()
  a.discover()
  assert.equal((await a.call({...learn,offset:32})).evidence?.[0].id,f.evidence)
  assert.equal((await a.call(suggest)).pending?.observations,33)
  assert.equal((await a.call(delegate)).status,'started')
  await setImmediate()
  assert(!f.calls[0].prompt.includes(f.evidence))
  f.worker.resolve(f.result)
  await setImmediate()
  await a.publish()
  await a.finish()
  assert.equal(f.record().items.length,0)
  assert.equal(f.record().signals.filter(s=>!s.reviewedAt).length,33)
})
