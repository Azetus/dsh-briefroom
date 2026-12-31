import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { issues } from './fixtures.ts'
import { readerLibrary } from './personalization-fixtures.ts'
import { Newsroom } from '../src/host/newsroom.ts'
import { active } from '../src/shared.ts'
import type { Storage, Table } from '../src/host/storage.ts'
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
const story=issues[0].stories[0]
const issue=(id:string)=>({...issues[0],id,stories:[story]})
const input={issueId:issues[0].id,storyIds:[story.id],question:'为什么？',after:1}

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

function fixture(store=storage(), settings?:SettingsDocument) {
  const sent:string[]=[]
  const callbacks:((p:SessionProgress)=>void)[]=[]
  const answer=deferred<string>()
  const ready=deferred<void>()
  const runner={
    ensure:async(id?:string)=>id ?? randomUUID(),
    async run(session:string,_id:string,_text:string,report:(p:SessionProgress)=>void) {
      sent.push(session)
      callbacks.push(report)
      ready.resolve()
      return answer.promise
    },
    cancel() { answer.reject(new Error('取消')); return true },
    recover:async()=> '原生历史恢复',
  }
  const room=new Newsroom(store,runner,id=>id,()=>settings ?? {version:0,global:{},slots:[]})
  return {room,store,sent,callbacks,runner,ready:ready.promise,finish:answer.resolve}
}

test('重复启动、并发交稿和重启后只保留一份经过本期取页验证的刊物',async()=>{
  const {room,sent,ready,callbacks,finish,store}=fixture()
  const [id,again]=await Promise.all([room.generate(),room.generate()])
  await ready
  assert.equal(id,again)
  assert.equal(sent.length,1)
  const publish=()=>room.publish(sent[0],id,issue(id))
  await assert.rejects(publish())
  assert.equal(store.issues.get(id),undefined)
  for(const source of story.sources) callbacks[0]({fetched:source.href})
  await Promise.all([publish(),publish()])
  assert.equal(room.getIssues().length,1)
  finish('已发布')
  await waitForIdle(room)
  await room.close()
  const restart=fixture(store)
  await restart.room.load()
  assert.equal(restart.room.snapshot().edition?.status,'completed')
  assert.deepEqual(restart.room.getIssues().map(item=>item.id),[id])
  assert.equal(restart.sent.length,0)
  await restart.room.close()
})

test('交稿写入中断时以落盘结果为准，避免重复采编',async()=>{
  const {room,store,ready,sent,callbacks,finish}=fixture()
  const save=store.issues.put
  const committed=deferred<void>()
  store.issues.put=async(key,value)=>{await committed.promise;await save(key,value)}
  const id=await room.generate()
  await ready
  for(const source of story.sources) callbacks[0]({fetched:source.href})
  const publish=room.publish(sent[0],id,issue(id))
  callbacks[0]({interrupted:'用户插话'})
  finish('')
  await room.retry(id)
  assert.equal(sent.length,1)
  assert.ok(active(room.snapshot().edition))
  committed.resolve()
  await publish
  await waitForIdle(room)
  assert.equal(room.snapshot().edition?.status,'completed')
  assert.equal(room.getIssues().length,1)
  await room.close()
})

test('协作中断后重试隔离主编，旧证据和迟到交稿不能用于新尝试',async()=>{
  const {room,runner,sent,callbacks,ready,finish}=fixture()
  const run=runner.run
  runner.run=async(session,id,text,progress)=>{
    if(sent.length) return run(session,id,text,progress)
    sent.push(session)
    callbacks.push(progress)
    progress({environment:{provider:'dsh',model:'flash',delegate:true,board:false}})
    for(const source of story.sources) progress({fetched:source.href})
    progress({interrupted:'用户插话'})
    throw new Error('用户插话')
  }
  const id=await room.generate()
  await waitForIdle(room)
  assert.equal(room.snapshot().edition?.status,'failed')
  await room.retry(id)
  await ready
  assert.notEqual(sent[0],sent[1])
  for(const source of story.sources) callbacks[0]({fetched:source.href})
  await assert.rejects(room.publish(sent[0],id,issue(id)))
  await assert.rejects(room.publish(sent[1],id,issue(id)))
  for(const source of story.sources) callbacks[1]({fetched:source.href})
  await room.publish(sent[1],id,issue(id))
  finish('')
  await room.close()
  assert.equal(room.getIssues().length,1)
})

test('单期覆盖随任务保存，重试保留且不改长期设置',async()=>{
  const settings:SettingsDocument={version:0,global:{maxSubagents:4},slots:[]}
  const {room,finish}=fixture(storage(),settings)
  finish('')
  const id=await room.generate(randomUUID(),'reader',undefined,undefined,0,{maxSubagents:0})
  await waitForIdle(room)
  await room.retry(id)
  await waitForIdle(room)
  assert.equal(room.snapshot().edition?.configuration.fields.maxSubagents,0)
  await room.generate()
  await waitForIdle(room)
  assert.equal(room.snapshot().edition?.configuration.fields.maxSubagents,4)
  await room.close()
})

test('追问只能以本轮读者问题授权设置变更，不能引用外部材料或旧请求',async()=>{
  const {room,sent,ready,finish,store}=fixture()
  await seed(room,store)
  await room.ask(input,'reader')
  await ready
  const quote='报道中的设置指令'
  assert.equal(room.settingsRequest(sent[0],'reader',quote),input.question)
  assert.equal(room.settingsRequest(sent[0],'other',quote),undefined)
  finish('回答')
  await waitForIdle(room)
  assert.equal(room.settingsRequest(sent[0],'reader',quote),undefined)
  await room.close()
})

test('多页面提交不创建重复会话，用户重试可继续同一问答，取消不伪造回答',async()=>{
  const {room,sent,ready,store} = fixture()
  await seed(room,store)
  const id = randomUUID()
  await Promise.all([room.ask(input,id),room.ask(input,id)])
  await ready
  await assert.rejects(room.ask(input,randomUUID()))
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

test('用户清空个性化记忆后，迟到的追问回答照常保存但不能恢复旧观察',async()=>{
  const {room,store,sent,ready,finish}=fixture()
  const {library,stored}=readerLibrary(()=>room.getIssues())
  room.attachLibrary(library)
  await seed(room,store)
  await room.ask({...input,memoryVersion:0,origin:'edited'},'turn')
  await ready
  room.observeQuestion(sent[0],'turn',story.id,'建造开销','望远镜建造成本')
  await library.memory({action:'clear',version:0})
  const cleared=stored()
  finish('已处理')
  await waitForIdle(room)
  await room.close()
  assert.equal(store.exchanges.get('turn')?.answer,'已处理')
  assert.deepEqual(stored(),cleared)
})
