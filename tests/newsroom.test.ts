import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { issues } from '../src/client/issues.ts'
import { Newsroom, questionPrompt } from '../src/host/newsroom.ts'
import { editorPrompt } from '../src/host/editor.ts'
import { commandSchema } from '../src/host/http.ts'
import { active } from '../src/shared.ts'
import type { Storage, Table } from '../src/host/storage.ts'
import type { SessionProgress } from '../src/host/sessions.ts'

function table<T>(): Table<T> {
  const values = new Map<string,T>()
  return { get: key => values.get(key), entries: () => values.entries(),
    async put(key,value) { values.set(key,structuredClone(value)) } }
}
const storage = (): Storage => ({issues:table(), exchanges:table(), jobs:table()})
const input = {issueId:issues[0].id,storyIds:[issues[0].stories[0].id],question:'为什么？',after:1}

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

function fixture(store = storage()) {
  const sent: string[] = []
  const stop = deferred<string>()
  const ready = deferred<void>()
  const runner = {
    ensure: async (id?: string) => id ?? randomUUID(),
    async run(session: string, id: string, prompt: string, progress: (p: SessionProgress)=>void) {
      sent.push(session)
      progress({status:'searching',tool:'web_fetch'})
      progress({status:'running',fetched:issues[0].stories[0].sources[0].href})
      ready.resolve()
      return stop.promise
    },
    cancel() { stop.reject(new Error('取消')); return true },
    recover: async () => '原生历史恢复',
  }
  return {store, sent, ready: ready.promise, finish: stop.resolve, room: new Newsroom(store, runner, id=>id)}
}

test('页内设置只采信当前问题，排除提示词、报道、已结束的追问和错误请求号', async()=>{
  const {room,sent,ready,finish}=fixture()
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

test('单期要求随同一期失败重试，不外溢到下一期，采编指令不授权写设置',async()=>{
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
  await reopened.retry(id)
  await waitForIdle(reopened)
  await reopened.generate()
  await waitForIdle(reopened)
  assert.deepEqual(prompts.map(p=>p.includes(instructions)),[true,true,false])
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
  await store.exchanges.put('q',{...input,id:'q',startedAt:1,sessionId:'bound',status:'running',answer:'',tools:[]})
  await room.load()
  assert.equal(room.snapshot().exchanges[0].answer,'原生历史恢复')
  assert.equal(sent.length,0)
})

test('两期分配不同采编，按期续问，重启后可继续访问旧编辑部',async()=>{
  const store = storage()
  const old = {...issues[0],id:'old',runId:'old',sessionId:'legacy',publishedAt:1}
  await store.issues.put(old.id,old)
  await store.jobs.put('editor',{id:old.id,sessionId:'legacy',status:'completed',startedAt:1,tools:[]})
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
        progress({fetched:source.sources[0].href})
        await room.publish(session,id,{...issues[0],id,greeting:undefined,stories:[
          {...source,id:id+'-1',note:undefined,chat:{...source.chat,linkIn:undefined}},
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
  assert.equal(reader.getIssues().find(i=>i.id===old.id)?.sessionId,'legacy')
  assert.equal(new Set(['legacy',...calls.map(c=>c.session)]).size,3)
  assert.deepEqual(calls.map(c=>c.prompt),[a,b])
  assert.equal(reader.snapshot().exchanges.length,0)
  for (const title of titles) assert.match(title,/采编 · \d+ 月 \d+ 日 [晨午晚]报 \d+:\d+/)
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

test('中断后仅显式重试复用采编会话，换 DSH 请求号，重新核实后只刊出一份',async()=>{
  const store = storage()
  const id = randomUUID()
  await store.jobs.put('editor',{id,attemptId:id,sessionId:'mine',status:'running',startedAt:1,tools:[]})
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
  assert.equal(room.current('mine'),id)
  await assert.rejects(room.retry(id),/已更新/)
  assert.deepEqual(sent,['mine'])
  const issue = {...issues[0],id,stories:[issues[0].stories[0]]}
  await room.publish('mine',id,issue)
  finish('已发布')
  await room.close()
  const restarted = fixture(store)
  await restarted.room.load()
  await restarted.room.retry(retry.attemptId!)
  assert.equal(restarted.sent.length,0)
  assert.equal(restarted.room.getIssues().length,1)
  assert.ok(commandSchema.safeParse({action:'retry',id}).success)
  assert.ok(!commandSchema.safeParse({action:'retry',id,sessionId:'other'}).success)
})

test('旧编辑部的失败任务重试时隔离，后一次尝试不继承前一次的取页凭据',async()=>{
  const store = storage()
  const id = randomUUID()
  await store.jobs.put('editor',{id,sessionId:'legacy',status:'failed',startedAt:1,tools:[]})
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
      if (attempts.length === 2) {
        await assert.rejects(room.publish(session,id,issue),/web_fetch/)
        progress({fetched:story.sources[0].href})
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
  await room.retry(id)
  await waitForIdle(room)
  assert.equal(room.snapshot().edition?.status,'failed')
  await room.retry(attempts[0])
  await waitForIdle(room)
  assert.equal(new Set([id,...attempts]).size,3)
  assert.notEqual(sessions[0],'legacy')
  assert.equal(sessions[0],sessions[1])
  assert.deepEqual(room.getIssues().map(i=>i.id),[id])
  await room.close()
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
