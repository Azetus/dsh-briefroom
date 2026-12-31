import assert from 'node:assert/strict'
import test from 'node:test'
import { Newsroom } from '../src/host/newsroom.ts'
import { manageSources } from '../src/host/source-identity.ts'
import { SourceStore, type SourceState, type SourceTable } from '../src/host/source-store.ts'
import type { Storage, Table } from '../src/host/storage.ts'
import { issues } from './fixtures.ts'

const href = 'https://news.example/release'
const channel = {name:'Release Desk',canonicalUrl:'https://news.example/desk'}

function table<T>():Table<T> {
  const items = new Map<string,T>()
  return {get:key=>items.get(key), entries:()=>items.entries(), async put(key,value){items.set(key,structuredClone(value))}}
}

async function fixture() {
  let state:SourceState
  const memory:SourceTable = {
    get:()=>state,
    async put(_,value){state=structuredClone(value)},
    async update(key,change) {
      await memory.put(key,change(state))
      return state
    },
  }
  const store = new SourceStore(memory)
  await store.init()
  const storage:Storage = {jobs:table(),issues:table(),exchanges:table()}

  // Hold the editorial turn between the successful fetch and submission.
  async function start() {
    let ready!:()=>void, finish!:()=>void
    const fetched = new Promise<void>(resolve=>{ready=resolve})
    const hold = new Promise<string>(resolve=>{finish=()=>resolve('')})
    const room = new Newsroom(storage,{
      ensure:async()=>'editor', cancel:()=>false, recover:async()=>undefined,
      async run(sessionId,attemptId,_,progress,edition) {
        progress({fetched:href})
        edition!.observe!({attemptId,sessionId,activationId:attemptId,callSeq:1,at:Date.now(),
          tool:'web_fetch',outcome:'success',statusCode:200,url:href,requestUrl:'https://news.example/go?signature=private'})
        ready()
        return hold
      },
    },id=>id)
    room.attachSources(store)
    await room.load()
    const runId = await room.generate()
    await fetched
    const story = {...issues[0].stories[0],id:runId+'-1',sources:[{title:'Release',publisher:'Studio',href}]}
    return async()=>{
      try {
        await room.publish('editor',runId,{...issues[0],id:runId,stories:[story]},[{href,channel,storyId:story.id}])
      } finally {
        finish()
        await room.close()
      }
      assert.equal(storage.jobs.get('editor')?.status,'completed')
      assert.equal(storage.issues.get(runId)?.stories[0].sources[0].href,href)
    }
  }
  return {store,memory,start}
}

test('来源学习不保存请求中的签名，清空后在途采编仍能交稿但不能恢复旧来源',async()=>{
  const {store,start} = await fixture()
  const publish = await start()
  await publish()
  assert.equal(store.state.channels.length,1)
  assert.doesNotMatch(JSON.stringify(store.state),/signature|private/)
  const later = await start()
  await store.update(s=>manageSources(s,{action:'clear',version:s.version}))
  assert.equal(store.state.channels.length,0)
  const cleared = structuredClone(store.state)
  await later()
  assert.deepEqual(store.state,cleared)
})

test('来源记忆关闭后重开，旧采编失去写入权',async()=>{
  const {store,start} = await fixture()
  const publish = await start()
  await store.update(s=>manageSources(s,{action:'update',enabled:false,version:s.version}))
  await store.update(s=>manageSources(s,{action:'update',enabled:true,version:s.version}))
  const reopened = structuredClone(store.state)
  await publish()
  assert.deepEqual(store.state,reopened)
})

test('来源学习写入失败不影响正式刊物和出刊回执',async t=>{
  const {start,memory} = await fixture()
  const publish = await start()
  const write = t.mock.method(memory,'put',async()=>{throw new Error('disk')})
  await publish()
  assert.equal(write.mock.callCount(),1)
})
