import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { assertWindows, issues } from './fixtures.ts'
import { readerLibrary } from './personalization-fixtures.ts'
import { Newsroom, questionPrompt } from '../src/host/newsroom.ts'
import { editorPrompt } from '../src/host/editor.ts'
import { resolveSettings } from '../src/settings.ts'
import { commandSchema } from '../src/host/http.ts'
import { personalizationSchema,registerPersonalization } from '../src/host/personalization.ts'
import type { Context } from '@deepseek-ai/cordis'
import { active } from '../src/shared.ts'
import { openStorage, type Storage, type Table } from '../src/host/storage.ts'
import type { ZodType } from 'zod'
import type { SessionProgress } from '../src/host/sessions.ts'
import type { SettingsDocument } from '../src/settings.ts'

function table<T>(): Table<T> {
  const values = new Map<string,T>()
  return { get: key => values.get(key), entries: () => values.entries(),
    async put(key,value) { values.set(key,structuredClone(value)) } }
}
const storage = (): Storage => ({issues:table(), exchanges:table(), jobs:table()})
async function seed(room:Newsroom,store:Storage) {
  await store.issues.put(issues[0].id,{...issues[0],sessionId:'published',runId:issues[0].id,publishedAt:1})
  await room.load()
}
const input = {issueId:issues[0].id,storyIds:[issues[0].stories[0].id],question:'为什么？',after:1}
const configuration={version:1,fields:resolveSettings({language:'en'})}

test('采编必须保存尝试 ID 和配置快照，追问只保留共用状态与问答内容',async()=>{
  const host = {storageDomain:{async open({tables}:{tables:Record<string,{valueSchema:ZodType}>}) {
    const job=tables.jobs.valueSchema
    const state={id:'run',status:'running',startedAt:1}
    const editorial={attemptId:'retry',configuration,instructions:'brief',memberCount:1,pageCount:3}
    assert.deepEqual(job.parse({...state,...editorial}),{...state,...editorial})
    const {maxSubagents,...oldFields}=configuration.fields
    assert.equal(maxSubagents,4)
    const old={...editorial,configuration:{...configuration,fields:oldFields}}
    assert.deepEqual(job.parse({...state,...old}),{...state,...editorial,configuration:{
      ...configuration,fields:{...oldFields,maxSubagents:null},
    }})
    const interrupted={...state,...editorial,memberIds:['desk'],memberCountUncertain:true}
    assert.deepEqual(job.parse(interrupted),interrupted)
    const manualWindow={through:'2026-12-29T17:12:53.353Z',timeZone:'Asia/Hong_Kong'}
    const manual={...state,...editorial,configuration:{...configuration,manualWindow}}
    assert.deepEqual(job.parse(manual),manual)
    assert(!job.safeParse({...manual,configuration:{...configuration,manualWindow:{...manualWindow,through:'yesterday'}}}).success)
    assert(!job.safeParse({...state,configuration}).success)
    assert(!job.safeParse({...state,attemptId:'retry'}).success)
    const question={...state,...input,answer:''}
    assert.deepEqual(tables.exchanges.valueSchema.parse({...question,...editorial}),question)
    return {table:()=>table(),async close(){}}
  }}}
  const store=await openStorage(host as unknown as Context)
  await store.close()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done,fail) => { resolve = done; reject = fail })
  return {resolve,reject,promise}
}

async function waitForIdle(room: Newsroom) {
  await new Promise<void>(resolve => {
    const check = () => {
      const {edition,exchanges} = room.snapshot()
      if (active(edition) || exchanges.some(active)) return
      unsubscribe()
      resolve()
    }
    const unsubscribe = room.subscribe(check)
    check()
  })
}

function fixture(store = storage(),tools=['web_fetch']) {
  const sent: string[] = []
  const prompts: string[] = []
  const stop = deferred<string>()
  const ready = deferred<void>()
  const runner = {
    ensure: async (id?: string) => id ?? randomUUID(),
    async run(session: string, id: string, prompt: string, progress: (p: SessionProgress)=>void) {
      sent.push(session)
      prompts.push(prompt)
      for(const tool of tools) progress({status:'searching',tool})
      for (const source of issues[0].stories[0].sources) progress({status:'running',fetched:source.href})
      ready.resolve()
      return stop.promise
    },
    cancel() { stop.reject(new Error('取消')); return true },
    recover: async () => '原生历史恢复',
  }
  return {store, sent, prompts, ready: ready.promise, finish: stop.resolve, room: new Newsroom(store, runner, id=>id)}
}

test('追问可按需查证与比较时间线，只有获准的手写或编辑问题获得兴趣观察指南',async()=>{
  const observation=readFileSync(new URL('../guidance/interest-observation.md',import.meta.url),'utf8').trim()
  assert.match(observation,/shortInterest/)
  for(const origin of ['manual','edited','suggestion','unknown'] as const) for(const version of [0,1,undefined]) {
    const {store,prompts,ready,finish,room}=fixture()
    const {library}=readerLibrary()
    library.ticket=()=>version
    room.attachLibrary(library)
    await seed(room,store)
    await room.ask({...input,origin,memoryVersion:0},'turn')
    await ready
    const text=prompts[0]
    const eligible=version===0 && (origin==='manual'||origin==='edited')
    assert.equal(text.includes(observation),eligible)
    assert.equal(text.includes('Do not call briefroom_personalization'),!eligible)
    assert.match(text,/skill tool.*investigation.*timeline/)
    assert.doesNotMatch(text,/news editor|assigned lead|briefroom_publish|purpose=learn/)
    assert(text.endsWith('Reader question: '+input.question))
    finish('答复')
    await waitForIdle(room)
    await room.close()
  }
})

test('当前问答只能为可见报道暂记一条观察，完成后才落盘，原问题和账号不会成为观察',async()=>{
  const {room,store,sent,ready,finish}=fixture()
  const saved:unknown[]=[]
  const {library}=readerLibrary()
  library.answered=async(...args)=>{saved.push(args)}
  room.attachLibrary(library)
  await seed(room,store)
  const storyId=input.storyIds[0]
  const args={action:'observe',storyId,observation:'轨道与观测成本',shortInterest:'观测成本'}
  for(const text of ['https://example.com','@owner','隐私\n细节','a'.repeat(121)]) {
    assert(!personalizationSchema.safeParse({...args,observation:text}).success)
  }
  assert(!personalizationSchema.safeParse({...args,sessionId:'x'}).success)
  const listeners=new Map<string,(event:unknown)=>void>()
  let tool!:{execute:(args:unknown,context:unknown)=>Promise<unknown>}
  registerPersonalization({
    on:(name:string,fn:(event:unknown)=>void)=>listeners.set(name,fn),
    get:()=>({register(value:typeof tool){tool=value}}),
  } as unknown as Context,room)
  await room.ask({...input,memoryVersion:0,origin:'manual'},'turn')
  await ready
  const agent={id:sent[0],session:{id:sent[0],header:{}}}
  const call=(overrides={})=>tool.execute({...args,...overrides},{agent,signal:new AbortController().signal})
  const claim=(rpcId:string)=>listeners.get('agent/inbox/claimed')!({agent,message:{source:{kind:'user',rpcId}}})
  claim('foreign')
  await assert.rejects(call(),/current/)
  claim('turn')
  await assert.rejects(call({storyId:'foreign'}),/visible/)
  await assert.rejects(call({observation:input.question}),/quoting/)
  await assert.rejects(call({shortInterest:input.question}),/quoting/)
  assert.deepEqual(await call(),{status:'pending_answer'})
  await call()
  await assert.rejects(call({observation:'不同'}),/one observation/)
  assert.deepEqual(saved,[])
  finish('回答完毕')
  await waitForIdle(room)
  await room.close()
  assert.deepEqual(saved,[[0,storyId,{exchangeId:'turn',origin:'manual',observation:args.observation,shortInterest:args.shortInterest}]])
  await assert.rejects(call(),/eligible/)
})

test('未成功、取消或多选而指向不明时不学习，建议只留弱行为，存储失败不改变答案',async()=>{
  for(const mode of ['cancel','empty','multi','suggestion','unknown','disabled','error']) {
    const {room,store,sent,ready,finish}=fixture()
    const saved:unknown[]=[]
    const {library}=readerLibrary()
    library.ticket=()=>mode==='disabled'?undefined:0
    library.answered=async(...args)=>{
      if(mode==='error') throw new Error('storage unavailable')
      saved.push(args)
    }
    room.attachLibrary(library)
    await seed(room,store)
    const origin=mode==='suggestion'||mode==='unknown'?mode:'manual'
    await room.ask({...input,origin,memoryVersion:0,
      storyIds:mode==='multi'?issues[0].stories.map(s=>s.id):input.storyIds},'turn')
    await ready
    if(['cancel','empty'].includes(mode)) room.observeQuestion(sent[0],'turn',input.storyIds[0],'阅读角度')
    if(mode==='cancel') await room.cancel('turn')
    else finish(mode==='empty'?'':'完整回答')
    await waitForIdle(room)
    await room.close()
    assert.deepEqual(saved,origin==='manual'?[]:[[0,input.storyIds[0],{exchangeId:'turn',origin}]])
    if(mode==='error') assert.equal(room.snapshot().exchanges[0].status,'completed')
  }
})

test('页内设置只采信当前问题，排除提示词、报道、已结束的追问和错误请求号', async()=>{
  const {room,sent,ready,finish,store}=fixture()
  await assert.rejects(room.ask(input,'unknown'),/找不到/)
  await seed(room,store)
  const prompt=questionPrompt(issues,input)
  await room.ask(input,'reader')
  await ready
  assert.equal(room.settingsRequest(sent[0],'reader',prompt),input.question)
  assert.equal(room.settingsRequest(sent[0],'other',prompt),undefined)
  finish('回答')
  await waitForIdle(room)
  assert.equal(room.settingsRequest(sent[0],'reader',prompt),undefined)
  assert.equal(room.settingsRequest(sent[0],'another','原生新消息'),'原生新消息')
  await room.close()
})

test('单期要求与时间窗跨重启和连续重试保留，不外溢到下一期，采编指令不授权写设置',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-31T23:42:11Z')})
  const store=storage()
  const prompts:string[]=[]
  const sessions={
    ensure:async(id?:string)=>id ?? randomUUID(),
    async run(_session:string,_id:string,prompt:string){ prompts.push(prompt); return '' },
    cancel:()=>false,recover:async()=>undefined,
  }
  const room=new Newsroom(store,sessions,editorPrompt)
  const instructions='只看独立游戏，不要剧透'
  const id=await room.generate(randomUUID(),undefined,instructions)
  await waitForIdle(room)
  const sessionId=room.snapshot().edition!.sessionId!
  assert.equal(room.settingsRequest(sessionId,id,prompts[0]),undefined)
  await room.close()
  const reopened=new Newsroom(store,sessions,editorPrompt)
  await reopened.load()
  t.mock.timers.tick(3_600_000)
  await reopened.retry(id)
  await waitForIdle(reopened)
  t.mock.timers.tick(3_600_000)
  await reopened.retry(reopened.snapshot().edition!.attemptId)
  await waitForIdle(reopened)
  await reopened.generate()
  await waitForIdle(reopened)
  assert.deepEqual(prompts.map(p=>p.includes(instructions)),[true,true,true,false])
  const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone
  for(const prompt of prompts.slice(0,3)) {
    assertWindows(prompt,{from:'2026-12-30T23:42:11.000Z',through:'2026-12-31T23:42:11.000Z',timeZone})
  }
  assertWindows(prompts[3],{from:'2026-12-31T01:42:11.000Z',through:'2027-01-01T01:42:11.000Z',timeZone})
  assert.equal(reopened.snapshot().edition?.instructions,undefined)
  await reopened.close()
})

test('只允许指定采编轮次交稿，来源需要本轮读取，重复发布及重启恢复只保留一份',async()=>{
  const {room,sent,ready,finish,store} = fixture()
  const [id,again] = await Promise.all([room.generate(),room.generate()])
  assert.equal(id,again)
  await ready
  assert.equal(sent.length,1)
  assert.equal(room.settingsRequest(sent[0],'other','改设置'),undefined)
  await assert.rejects(room.generate(undefined,'reader','另一份要求'),/未应用/)
  for(const maxSubagents of [null,0,3]){
    await assert.rejects(room.generate(undefined,'reader',undefined,undefined,undefined,{maxSubagents}),/未应用/)
  }
  const issue = {...issues[0],id,stories:[issues[0].stories[0]]}
  await assert.rejects(room.publish('other',id,issue))
  await assert.rejects(room.publish(sent[0],id,{...issues[0],id}),/web_fetch/)
  assert.equal(room.getIssues().length,0)
  await Promise.all([room.publish(sent[0],id,issue),room.publish(sent[0],id,issue)])
  assert.equal(room.getIssues().length,1)
  const restart = fixture(store).room
  await restart.load()
  assert.equal(restart.snapshot().edition?.status,'completed')
  assert.equal(restart.getIssues()[0].id,id)
  finish('已发布')
  await room.close()
})

test('多页面提交不创建重复会话，用户重试可继续同一问答，取消不伪造回答',async()=>{
  const {room,sent,ready,store} = fixture()
  await seed(room,store)
  const id = randomUUID()
  await Promise.all([room.ask(input,id),room.ask(input,id)])
  await ready
  await assert.rejects(room.ask(input,randomUUID()),/正在处理/)
  assert.equal(sent.length,1)
  await room.cancel(id)
  await room.close()
  assert.equal(room.snapshot().exchanges[0].status,'cancelled')
  const next = fixture(store)
  await next.room.load()
  await next.room.ask(input,randomUUID())
  await next.ready
  assert.equal(next.sent[0],sent[0])
  next.finish('回答')
  await next.room.close()
  assert.deepEqual(next.room.snapshot().exchanges.map(v=>v.answer),['','回答'])
})

test('重启后按请求读取原生结果，不重新投递模型',async()=>{
  const {store,room,sent} = fixture()
  await store.exchanges.put('q',{...input,id:'q',startedAt:1,sessionId:'bound',status:'running',answer:''})
  await room.load()
  assert.equal(room.snapshot().exchanges[0].answer,'原生历史恢复')
  assert.equal(sent.length,0)
})

test('重启时同名已刊任务不能替代失去原生结果的追问',async()=>{
  const {store,room}=fixture()
  const id=issues[0].id
  await store.exchanges.put(id,{...input,id,startedAt:1,status:'starting',answer:''})
  await store.jobs.put('editor',{id,attemptId:'retry',configuration,status:'running',startedAt:1})
  await seed(room,store)
  assert.equal(room.snapshot().edition?.status,'completed')
  assert.equal(room.snapshot().exchanges[0].status,'failed')
  await room.close()
})

test('两期分配不同采编，按期续问，重启后可继续访问此前的采编会话',async()=>{
  const store = storage()
  const old = {...issues[0],id:'old',runId:'old',sessionId:'previous',publishedAt:1}
  await store.issues.put(old.id,old)
  await store.jobs.put('editor',{id:old.id,attemptId:old.id,configuration,sessionId:old.sessionId,status:'completed',startedAt:1})
  const calls: {session:string; prompt:string}[] = []
  const titles: string[] = []
  let room: Newsroom
  const source = issues[0].stories[0]
  const runner = {
    async ensure(existing: string | undefined,title: string) {
      if (existing) return existing
      titles.push(title)
      return randomUUID()
    },
    async run(session:string,id:string,prompt:string,progress:(p:SessionProgress)=>void) {
      calls.push({session,prompt})
      if (prompt === id) {
        for (const item of source.sources) progress({fetched:item.href})
        await room.publish(session,id,{...issues[0],id,greeting:undefined,stories:[
          {...source,id:id+'-1',note:undefined,linkIn:undefined},
        ]})
      }
      return '已完成'
    },
    cancel:()=>false, recover:async()=>undefined,
  }
  const restart = async () => {
    room = new Newsroom(store,runner,id=>id)
    await room.load()
    return room
  }
  const first = await restart()
  const a = await first.generate()
  await waitForIdle(first)
  await first.close()
  const second = await restart()
  const b = await second.generate(undefined,'another-workspace')
  await waitForIdle(second)
  await second.close()
  const reader = await restart()
  assert.equal(reader.getIssues().length,3)
  assert.equal(reader.getIssues().find(i=>i.id===old.id)?.sessionId,old.sessionId)
  assert.equal(new Set([old.sessionId,...calls.map(c=>c.session)]).size,3)
  assert.deepEqual(calls.map(c=>c.prompt),[a,b])
  assert.equal(reader.snapshot().exchanges.length,0)
  for (const title of titles) assert.match(title,/Briefroom · Editing · .+\d+:\d+/)
  await reader.generate(a)
  assert.equal(calls.length,2)
  await reader.close()
  for (const issueId of [a,a,b]) {
    const r = await restart()
    await r.ask({...input,issueId,storyIds:[issueId+'-1']},randomUUID())
    await waitForIdle(r)
    await r.close()
  }
  assert.equal(calls[2].session,calls[3].session)
  assert.equal(new Set(calls.map(c=>c.session)).size,4)
  assert.equal(titles.length,4)
})

test('准备时取消，迟到的启动写入或写入失败不能接管下一期',async()=>{
  for(const failed of [false,true]) {
    const {room,store,sent,ready,finish}=fixture()
    const gate=deferred<void>()
    const original=store.jobs.put.bind(store.jobs)
    store.jobs.put=async(key,job)=>{
      if(job.id==='old' && job.status==='starting') return gate.promise
      await original(key,job)
    }
    const first=room.generate('old')
    await room.cancel('old')
    await room.generate('new')
    await ready
    if(failed) {
      gate.reject(new Error('write failed'))
      await assert.rejects(first,/write failed/)
    } else {gate.resolve();await first}
    await new Promise<void>(resolve=>setImmediate(resolve))
    assert.equal(sent.length,1)
    assert.equal(room.current(sent[0]),'new')
    finish('')
    await room.close()
  }
})

test('重启后无法验证旧主编，显式重试换会话和 DSH 请求号，重新核实后只刊出一份',async()=>{
  const store = storage()
  const id = randomUUID()
  await store.jobs.put('editor',{id,attemptId:id,configuration,sessionId:'mine',status:'running',startedAt:1})
  const {room,ready,sent,finish} = fixture(store)
  await room.load()
  assert.equal(room.snapshot().edition?.status,'failed')
  await room.generate(id)
  assert.equal(sent.length,0)
  await room.retry(id)
  await ready
  const retry = room.snapshot().edition!
  assert.notEqual(retry.attemptId,id)
  assert.equal(retry.id,id)
  await room.cancel(id) // A delayed stop from the previous attempt cannot cancel this one.
  assert.equal(room.current('mine'),undefined)
  assert.equal(room.current(sent[0]),id)
  await assert.rejects(room.retry(id),/已更新/)
  assert.equal(sent.length,1)
  assert.notEqual(sent[0],'mine')
  const issue = {...issues[0],id,stories:[issues[0].stories[0]]}
  await room.publish(sent[0],id,issue)
  finish('已发布')
  await room.close()
  const restarted = fixture(store)
  await restarted.room.load()
  await restarted.room.retry(retry.attemptId)
  assert.equal(restarted.sent.length,0)
  assert.equal(restarted.room.getIssues().length,1)
  assert.ok(commandSchema.safeParse({action:'retry',id}).success)
  assert.ok(!commandSchema.safeParse({action:'retry',id,sessionId:'other'}).success)
})

test('失败任务重试时不继承前一次尝试的取页凭据',async()=>{
  const store = storage()
  const id = randomUUID()
  const story = issues[0].stories[0]
  const issue = {...issues[0],id,stories:[story]}
  const attempts: string[] = []
  const sessions: string[] = []
  const runner = {
    async ensure(existing?:string) { return existing ?? randomUUID() },
    async run(session:string,request:string,prompt:string,progress:(p:SessionProgress)=>void) {
      sessions.push(session)
      attempts.push(request)
      assert.equal(prompt,id)
      progress({environment:{provider:'dsh',model:'flash',delegate:false,board:false}})
      if (attempts.length === 2) {
        await assert.rejects(room.publish(session,id,issue),/web_fetch/)
        for (const item of story.sources) progress({fetched:item.href})
        await room.publish(session,id,issue)
        return '已发布'
      }
      progress({fetched:story.sources[0].href})
      throw new Error('交稿前中断')
    },
    cancel:()=>false, recover:async()=>undefined,
  }
  const room = new Newsroom(store,runner,run=>run)
  await room.load()
  await room.generate(id)
  await waitForIdle(room)
  assert.equal(room.snapshot().edition?.status,'failed')
  await room.retry(attempts[0])
  await waitForIdle(room)
  assert.equal(attempts[0],id)
  assert.notEqual(attempts[1],id)
  assert.notEqual(sessions[0],sessions[1])
  assert.deepEqual(room.getIssues().map(i=>i.id),[id])
  await room.close()
})

test('未勾选时把当前报道作为指代线索，保留整期上下文，显式选中优先',()=>{
  const focusId=issues[0].stories[1].id
  const here={...input,storyIds:[],focusId,question:'请追踪这条的后续'}
  const parsed=commandSchema.parse({action:'ask',id:randomUUID(),input:here})
  assert.equal(parsed.action==='ask' && parsed.input.focusId,focusId)
  const prompt=questionPrompt(issues,here)
  assert.ok(prompt.includes('Current story ID: '+JSON.stringify(focusId)))
  assert.ok(prompt.includes(issues[0].stories[0].title))
  assert.doesNotMatch(questionPrompt(issues,{...input,focusId}),/正在阅读的报道/)
  assert.throws(()=>questionPrompt(issues,{...here,focusId:issues[1].stories[0].id}),/不属于本期/)
})

test('跨期引用包含期号、受限说明和更正，拒绝失效的引用和客户端伪造会话 ID',()=>{
  const ids = issues.flatMap(i=>i.stories.map(s=>s.id))
  const prompt = questionPrompt(issues,{...input,storyIds:ids})
  for (const issue of issues) assert.ok(prompt.includes(issue.id))
  assert.match(prompt,/restricted/)
  assert.match(prompt,/correction/)
  assert.throws(()=>questionPrompt(issues,{...input,storyIds:['missing']}))
  assert.equal(commandSchema.safeParse({action:'ask',id:randomUUID(),input:{...input,sessionId:'user'}}).success,false)
})

test('重启时缺少协作状态须换新主编，保留原配置；插件退出不再等待成员',async()=>{
  const store=storage()
  const id=randomUUID()
  await store.jobs.put('editor',{id,attemptId:id,sessionId:'crashed',status:'running',startedAt:1,
    configuration:{version:8,fields:resolveSettings({topics:['自定义专题']})}})
  const {room,ready,sent}=fixture(store)
  await room.load()
  await room.retry(id)
  await ready
  assert.notEqual(sent[0],'crashed')
  assert.deepEqual(room.limits(sent[0])?.topics,['自定义专题'])
  await room.close()
  assert.equal(room.snapshot().edition?.status,'failed')
})

test('停止交稿后的成员收尾不会撤回已发布的简报',async()=>{
  const {room,ready,sent}=fixture()
  const id=await room.generate()
  await ready
  await room.publish(sent[0],id,{...issues[0],id,stories:[issues[0].stories[0]]})
  await room.cancel(id)
  await room.close()
  assert.equal(room.snapshot().edition?.status,'completed')
  assert.deepEqual(room.getIssues().map(i=>i.id),[id])
})

test('原生会话在交稿写盘途中被打断，先等写入回执再判定结果且不重复采编',async()=>{
  const store=storage()
  const written=deferred<void>()
  const pending=deferred<void>()
  const save=store.issues.put
  store.issues.put=async(key,value)=>{await written.promise;await save(key,value)}
  const calls:string[]=[]
  const runner={
    ensure:async()=>randomUUID(), recover:async()=>undefined, cancel:()=>false,
    async run(session:string,id:string,_prompt:string,progress:(p:SessionProgress)=>void):Promise<string>{
      calls.push(session)
      const story=issues[0].stories[0]
      for(const source of story.sources)progress({fetched:source.href})
      void room.publish(session,id,{...issues[0],id,stories:[story]})
      progress({interrupted:'原生会话插话'})
      pending.resolve()
      throw new Error('原生会话插话')
    },
  }
  const room=new Newsroom(store,runner,editorPrompt)
  const id=await room.generate()
  await pending.promise
  await room.retry(id)
  assert.equal(calls.length,1)
  assert.ok(active(room.snapshot().edition))
  written.resolve()
  await waitForIdle(room)
  assert.equal(room.snapshot().edition?.status,'completed')
  assert.equal(room.getIssues().length,1)
  await room.close()
})

test('单期人数覆盖时段、不改设置，重试保留，另一期按时段或全局重新取值',async()=>{
  const doc:SettingsDocument={version:0,global:{maxSubagents:4},
    slots:[{id:'film',time:'19:00',days:[1],timeZone:'Asia/Shanghai',name:'电影',overrides:{maxSubagents:2}}]}
  const original=structuredClone(doc)
  const sessions={
    ensure:async(id?:string)=>id??randomUUID(),recover:async()=>undefined,cancel:()=>false,run:async()=>'',
  }
  const room=new Newsroom(storage(),sessions,editorPrompt,()=>doc)
  const check=async(expected:number|null)=>{
    await waitForIdle(room)
    assert.equal(room.snapshot().edition?.configuration.fields.maxSubagents,expected)
    assert.deepEqual(doc,original)
  }
  for (const maxSubagents of [0,null,8]){
    const id=await room.generate(randomUUID(),'reader',undefined,'film',0,{maxSubagents,language:'ja'})
    await check(maxSubagents)
    await room.retry(id)
    await check(maxSubagents)
    await room.generate(randomUUID(),undefined,undefined,'film',0)
    await check(2)
  }
  await room.generate()
  await check(4)
  await room.close()
})

test('异常退出保留已确认人数，恢复不假定余额，不向阅读页泄露成员 ID，新一期重新计数',async()=>{
  const store=storage()
  await store.jobs.put('editor',{id:'first',attemptId:'first',configuration,status:'running',startedAt:1,
    memberCount:1,memberIds:['writer']})
  const prompts:string[]=[]
  const room=new Newsroom(store,{
    ensure:async()=>randomUUID(),recover:async()=>undefined,cancel:()=>false,
    async run(_session,_id,_prompt,progress,edition){
      prompts.push(edition!.render({provider:'ds',model:'flash',delegate:true,board:true}))
      progress({createdMemberId:'writer'})
      progress({createdMemberId:'writer'})
      return ''
    },
  },editorPrompt)
  await room.load()
  assert.equal(room.snapshot().edition?.memberCountUncertain,true)
  assert.equal(room.snapshot().edition?.memberIds,undefined)
  await room.retry('first')
  await waitForIdle(room)
  assert.match(prompts[0],/counts are incomplete \(1 confirmed\)/)
  assert.equal(room.snapshot().edition?.memberCount,1)
  assert.deepEqual(store.jobs.get('editor')?.memberIds,['writer'])
  await room.generate()
  await waitForIdle(room)
  assert.doesNotMatch(prompts[1],/counts are incomplete|Already created/)
  assert.equal(room.snapshot().edition?.memberCountUncertain,undefined)
  assert.equal(room.snapshot().edition?.memberCount,1)
  await room.close()
})

test('本期语言优先于时段和全局，重试不重新解析跟随项，也不转发停用的自定义文风',async()=>{
  let ui='ja'
  const prompts:string[]=[]
  const doc:SettingsDocument={
    version:0, global:{language:'de',persona:{preset:'analysis',text:'',customText:'未启用的草稿'}},
    slots:[{id:'film',time:'19:00',days:[1],timeZone:'Asia/Shanghai',name:'电影',overrides:{language:'fr'}}],
  }
  const sessions={
    ensure:async(id?:string)=>id??randomUUID(), recover:async()=>undefined, cancel:()=>false,
    async run(_session:string,_id:string,prompt:string){ prompts.push(prompt); return '' },
  }
  const room=new Newsroom(storage(),sessions,editorPrompt,()=>doc,()=>ui)
  const check=async(expected:string)=>{
    await waitForIdle(room)
    const fields=room.snapshot().edition?.configuration.fields
    assert.equal(fields?.language,expected)
    assert.equal(fields?.persona.customText,undefined)
    assert.ok(prompts.at(-1)?.includes('REQUIRED OUTPUT LANGUAGE: "'+expected+'"'))
    assert.doesNotMatch(prompts.at(-1)!,/未启用的草稿/)
  }
  await room.generate(randomUUID(),undefined,undefined,'film',0,{language:'日本語'})
  await check('日本語')
  await room.generate(randomUUID(),undefined,undefined,'film',0)
  await check('fr')
  await room.generate()
  await check('de')
  doc.global.language='auto'
  const previous=await room.generate(randomUUID(),undefined,undefined,undefined,0,{locale:'pt'})
  await check('pt-BR')
  ui='es'
  await room.retry(previous)
  await check('pt-BR')
  await room.generate()
  await check('es')
  assert.equal(doc.global.persona?.customText,'未启用的草稿')
  await room.close()
})

test('配置预览只能指定已保存的版本与时段，采编中的设定和篇幅保持不变',async()=>{
  const doc:SettingsDocument={
    version:7,global:{topics:['科技'],language:'日本語',team:true},
    slots:[{id:'film',time:'19:00',days:[1],timeZone:'Asia/Shanghai',name:'游戏影视',
      overrides:{scope:'only',topics:['游戏','影视'],team:false,minStories:2,maxStories:2}}],
  }
  const store=storage()
  const received=deferred<string>()
  const done=deferred<string>()
  const runner={
    ensure:async()=>randomUUID(), recover:async()=>undefined, cancel:()=>false,
    async run(_session:string,_id:string,prompt:string,progress:(p:SessionProgress)=>void){
      for(const s of issues[0].stories.slice(0,3)) for(const source of s.sources) progress({fetched:source.href})
      received.resolve(prompt)
      return done.promise
    },
  }
  const room=new Newsroom(store,runner,editorPrompt,()=>doc)
  await assert.rejects(room.generate(randomUUID(),undefined,undefined,'film',6),/已更新/)
  await assert.rejects(room.generate(randomUUID(),undefined,undefined,'missing'),/找不到/)
  assert.equal(room.snapshot().edition,undefined)
  const request={action:'generate',id:randomUUID(),selection:{slotId:'film',version:7}}
  assert.ok(commandSchema.safeParse(request).success)
  assert.ok(!commandSchema.safeParse({...request,selection:{...request.selection,fields:{team:true}}}).success)
  const run=await room.generate(request.id,undefined,'仅这次用短句','film',7)
  await assert.rejects(room.generate(),/未应用/)
  const session=room.snapshot().edition!.sessionId!
  const prompt=await received.promise
  const {startedAt,configuration:config}=room.snapshot().edition!
  assert.equal(config.coverage,undefined)
  assertWindows(prompt,{from:new Date(startedAt-86_400_000).toISOString(),through:new Date(startedAt).toISOString(),
    timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone})
  doc.version++
  doc.slots[0].overrides={topics:['体育']}
  assert.match(prompt,/ゲーム.*映画・テレビ/)
  assert.match(prompt,/仅这次用短句/)
  assert.equal(room.limits(session)?.team,false)
  assert.equal(room.limits(session)?.language,'日本語')
  assert.deepEqual(room.limits(session)?.topics,['游戏','影视'])
  assert.equal(room.limits('other'),undefined)
  const issue={...issues[0],id:run,stories:issues[0].stories.slice(0,3)}
  await assert.rejects(room.publish(session,run,issue),/篇幅/)
  await room.publish(session,run,{...issue,stories:issue.stories.slice(0,1)})
  done.resolve('')
  await waitForIdle(room)
  assert.equal(room.getIssues()[0].settingsVersion,7)
  assert.equal(room.getIssues()[0].slotId,'film')
  assert.equal(room.getIssues()[0].coverage,undefined)
  assert.equal(room.getIssues()[0].edition,'游戏影视')
  await room.generate()
  await waitForIdle(room)
  const next=room.snapshot().edition!
  assert.equal(next.configuration.version,8)
  assert.equal(next.instructions,undefined)
  assert.deepEqual(next.configuration.fields.topics,['科技'])
  assert.equal(next.configuration.fields.team,true)
  await room.close()
})

test('协作被打断后重试隔离主编，旧尝试的证据及交稿不能用于本次',async()=>{
  const store=storage()
  const sessions:string[]=[]
  const callbacks:((p:SessionProgress)=>void)[]=[]
  const pending=deferred<string>()
  const ready=deferred<void>()
  const story=issues[0].stories[0]
  const runner={
    ensure:async(previous?:string)=>previous??randomUUID(),recover:async()=>undefined,cancel:()=>true,
    async run(session:string,_id:string,_prompt:string,progress:(p:SessionProgress)=>void) {
      sessions.push(session)
      callbacks.push(progress)
      progress({environment:{provider:'dsh',model:'flash',delegate:true,board:false}})
      if (sessions.length===1) {
        progress({status:'waiting',tool:'subagent'})
        progress({interrupted:'用户插话'})
        throw new Error('用户插话')
      }
      ready.resolve()
      return pending.promise
    },
  }
  const room=new Newsroom(store,runner,editorPrompt)
  const run=await room.generate()
  await waitForIdle(room)
  assert.equal(room.snapshot().edition?.status,'failed')
  await room.retry(run)
  await ready.promise
  assert.notEqual(sessions[0],sessions[1])
  const issue={...issues[0],id:run,stories:[story]}
  for(const s of story.sources) callbacks[0]({fetched:s.href})
  await assert.rejects(room.publish(sessions[0],run,issue),/当前采编/)
  await assert.rejects(room.publish(sessions[1],run,issue),/web_fetch/)
  callbacks[1]({fetched:story.sources[0].href})
  callbacks[1]({fetched:story.sources[0].href+'#same-page'})
  assert.equal(room.snapshot().edition?.pageCount,1)
  await assert.rejects(room.publish(sessions[1],run,issue),/第二阶段/)
  callbacks[1]({fetched:story.sources[1].href})
  await room.publish(sessions[1],run,issue)
  pending.resolve('')
  await room.close()
  assert.equal(room.getIssues().length,1)
  assert.equal(room.getIssues()[0].environment?.board,false)
})

test('没有主动观察时，管理工具调用不为当前报道补记普通追问',async()=>{
  for(const tool of ['briefroom_memory','briefroom_settings','briefroom_source_memory','briefroom_follow']){
    const {room,store,ready,finish}=fixture(storage(),[tool])
    const {library,stored}=readerLibrary(()=>room.getIssues())
    room.attachLibrary(library)
    await seed(room,store)
    await room.ask({...input,question:'帮我查看一下当前配置',memoryVersion:0,origin:'manual'},'turn')
    await ready
    finish('已查看')
    await waitForIdle(room)
    await room.close()
    assert.equal(stored(),undefined,tool)
    const saved=store.exchanges.get('turn')!
    assert(!('tools' in saved) && !('management' in saved))
  }
})

test('同轮查过设置等管理工具，主动观察仍在回答保存后生效，短期兴趣可选',async()=>{
  for(const tool of ['briefroom_settings','briefroom_memory','briefroom_source_memory','briefroom_follow']){
    const {room,store,sent,ready,finish}=fixture(storage(),['skill','briefroom_search',tool,'briefroom_personalization'])
    const {library,stored}=readerLibrary(()=>room.getIssues())
    room.attachLibrary(library)
    await seed(room,store)
    const storyId=input.storyIds[0]
    const observation='如果增派人员联合巡逻，双方如何分担新增开销'
    const shortInterest=tool==='briefroom_settings'?'联合巡逻的费用分担':undefined
    await room.ask({...input,question:'如果柬泰增派人员联合巡逻，额外费用怎么分？',memoryVersion:0,origin:'manual'},'turn')
    await ready
    assert.deepEqual(room.observeQuestion(sent[0],'turn',storyId,observation,shortInterest),{status:'pending_answer'})
    assert.equal(stored(),undefined)
    finish('已回答')
    await waitForIdle(room)
    await room.close()
    const data=stored()
    assert(data && !Array.isArray(data),tool)
    assert.equal(data.signals.length,1)
    assert.equal(data.signals[0].storyId,storyId)
    assert.equal(data.signals[0].observation,observation)
    assert.deepEqual(data.items.map(i=>[i.topic,i.stage,i.refs]),shortInterest?[[shortInterest,'short',[data.signals[0].id]]]:[])
  }
})

test('已暂存观察不能在用户纠正、遗忘、清空或关闭再开启个性化后写回',async()=>{
  for(const action of ['correct','forget','clear','update']){
    const {room,store,sent,ready,finish}=fixture(storage(),['briefroom_memory'])
    const {library,stored}=readerLibrary(()=>room.getIssues())
    room.attachLibrary(library)
    await seed(room,store)
    const storyId=input.storyIds[0],topic='望远镜建造成本'
    await library.answered(0,storyId,{exchangeId:'prior',origin:'manual',observation:'建设费用',shortInterest:topic})
    await room.ask({...input,memoryVersion:0,origin:'edited'},'turn')
    await ready
    room.observeQuestion(sent[0],'turn',storyId,'建造开销',topic)
    if(action==='update'){
      await library.memory({action,version:0,enabled:false})
      await library.memory({action,version:1,enabled:true})
    }else if(action==='clear') await library.memory({action,version:0})
    else await library.memory({action,version:0,topic,...(action==='correct'&&{replacement:'设备运维成本'})})
    const expected=stored()
    finish('已处理')
    await waitForIdle(room)
    await room.close()
    assert.deepEqual(stored(),expected,action)
  }
})
