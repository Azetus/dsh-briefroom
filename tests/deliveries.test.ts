import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { Deliveries,type Receipt } from '../src/host/deliveries.ts'
import { Newsroom } from '../src/host/newsroom.ts'
import { SettingsService } from '../src/host/settings.ts'
import { issues } from './fixtures.ts'
import type { SettingsDocument } from '../src/settings.ts'
import type { Table,Storage } from '../src/host/storage.ts'
import type { BriefroomSessions } from '../src/host/sessions.ts'

function table<T>():Table<T> {
  const map=new Map<string,T>()
  return {entries:()=>map.entries(),get:id=>map.get(id),async put(id,row){map.set(id,structuredClone(row))}}
}
function persistence(){
  const storage:Storage={issues:table(),jobs:table(),exchanges:table()}
  return {storage,receipts:table<Receipt>()}
}
function delivery(slotId='a',manual=false) {
  return {slotId,taskId:'task-'+slotId,messageId:randomUUID(),sessionId:randomUUID(),manual,
    scheduledAt:new Date().toISOString()}
}
function barrier(){
  let release!:()=>void
  const wait=new Promise<void>(resolve=>{release=resolve})
  return {release,wait}
}

async function fixture(store=persistence(),retirement?:Promise<void>){
  let doc:SettingsDocument={version:0,global:{},slots:['a','b'].map(id=>({
    id,name:'报'+id,time:'07:00',timeZone:'UTC',days:[1,2,3,4,5],
    overrides:{},schedule:{id:'task-'+id,workspaceId:'desk',enabled:true},
  }))}
  const settings=new SettingsService({global:{get:()=>doc,async set(next){doc=next}},async close(){}})
  const requests:string[]=[]
  let finish!:()=>void
  const runner:Pick<BriefroomSessions,'run'|'ensure'|'recover'|'cancel'>={
    async ensure(){throw new Error('scheduled sessions must already exist')},
    async run(session,_id,_text,progress,edition){
      requests.push(session)
      if (edition?.control && retirement) edition.control.retirement=retirement
      const environment={provider:'ds',model:'flash',delegate:true,board:false}
      progress({environment})
      for(const s of issues[0].stories[0].sources)progress({fetched:s.href})
      edition?.incoming?.ready({environment,prompt:'test'})
      return new Promise<string>(resolve=>{finish=()=>resolve('')})
    },
    async recover(){return undefined},cancel(){finish();return true},
  }
  const room=new Newsroom(store.storage,runner,id=>id,()=>settings.read())
  await room.load()
  const queue=new Deliveries(room,settings,store.receipts)
  const disconnect=settings.connect({
    available:true,async inspect(slot){return slot},async apply(slot){return slot},
  },queue.summary)
  room.newerDelivery=queue.hasNewer
  const accept=(d:ReturnType<typeof delivery>)=>queue.accept(d,new AbortController().signal)
  async function publish(){
    const {id,sessionId}=room.snapshot().edition!
    await room.publish(sessionId!,id,{...issues[0],id,stories:[issues[0].stories[0]]})
    finish()
    await setImmediate()
    return id
  }
  async function close(){disconnect();await room.close();await queue.close()}
  return {queue,room,requests,accept,publish,close}
}

const start=Date.parse('2026-12-28T00:00:00Z')
const day=86_400_000

test('并发投递和重启后重放都不能让同一期重复采编',async()=>{
  const store=persistence()
  const f=await fixture(store)
  const first=delivery()
  const pending=f.accept(first)
  assert.equal(await f.accept({...first,sessionId:randomUUID()}),undefined)
  assert.ok(await pending)
  assert.deepEqual(f.requests,[first.sessionId])
  const id=await f.publish()
  await f.close()

  // Simulate a crash before the receipt was finalized.
  const [key,row]=[...store.receipts.entries()][0]
  await store.receipts.put(key,{...row,status:'running'})
  const restored=await fixture(store)
  assert.equal(restored.queue.summary().a.status,'published')
  assert.equal(await restored.accept(first),undefined)
  assert.deepEqual(restored.requests,[])
  assert.deepEqual(restored.room.getIssues().map(issue=>issue.id),[id])
  await restored.close()
})

test('首期失败后重启，下一期从最早未刊范围继续',async t=>{
  t.mock.timers.enable({apis:['Date'],now:start})
  const store=persistence()
  const f=await fixture(store)
  const first=delivery()
  assert.ok(await f.accept(first))
  const window=f.room.snapshot().edition!.configuration.coverage![0]
  f.queue.fail(first,'setup failed')
  await f.close()
  assert.equal(f.queue.summary().a.status,'failed')

  t.mock.timers.tick(5*day)
  const restored=await fixture(store)
  const next=delivery()
  assert.ok(await restored.accept(next))
  await restored.publish()
  const coverage=restored.room.getIssues()[0].coverage![0]
  assert.equal(coverage.from,window.from)
  assert.equal(coverage.through,next.scheduledAt)
  await restored.close()
})

test('两个时段同时补报，合刊只启动一名主编且重启后两份回执都关联正式刊物',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:start})
  const store=persistence()
  const f=await fixture(store)
  const morning=delivery('a'),evening=delivery('b')
  t.mock.timers.tick(2*3_600_000)
  const pending=Promise.all([f.accept(morning),f.accept(evening)])
  await setImmediate()
  t.mock.timers.runAll()
  const [primary,secondary]=await pending
  assert.ok(primary)
  assert.equal(secondary,undefined)
  assert.deepEqual(f.requests,[morning.sessionId])
  const id=await f.publish()
  await f.close()
  const restored=await fixture(store)
  const {a,b}=restored.queue.summary()
  assert.deepEqual([a.runId,b.runId],[id,id])
  assert.deepEqual([a.status,b.status],['published','published'])
  assert.deepEqual(restored.room.getIssues()[0].coverage?.map(item=>item.slotId),['a','b'])
  await restored.close()
})

test('手动执行不能被同一时段的新投递取消',async t=>{
  t.mock.timers.enable({apis:['Date'],now:start})
  const f=await fixture()
  t.after(f.close)
  const manual=delivery('a',true)
  assert.ok(await f.accept(manual))
  t.mock.timers.tick(day)
  const next=delivery()
  const queued=f.accept(next)
  await setImmediate()
  assert.ok(f.queue.isCurrent(manual))
  assert.deepEqual(f.requests,[manual.sessionId])
  await f.publish()
  assert.ok(await queued)
  assert.ok(f.queue.isCurrent(next))
})

test('交稿落盘期间不让位，下一期只从已刊范围的终点开始',async t=>{
  t.mock.timers.enable({apis:['Date'],now:start})
  const store=persistence()
  const saved=barrier()
  const put=store.storage.issues.put
  store.storage.issues.put=async(id,issue)=>{await saved.wait;await put(id,issue)}
  const f=await fixture(store)
  t.after(async()=>{saved.release();await f.close()})
  const first=delivery()
  assert.ok(await f.accept(first))
  const writing=f.publish()
  assert.ok(f.room.filing)
  t.mock.timers.tick(day)
  const queued=f.accept(delivery())
  await setImmediate()
  assert.equal(f.queue.summary().a.status,'queued')
  assert.ok(f.queue.isCurrent(first))
  assert.deepEqual(f.requests,[first.sessionId])
  saved.release()
  await writing
  assert.ok(await queued)
  assert.equal(f.room.snapshot().edition!.configuration.coverage![0].from,first.scheduledAt)
})

test('同一时段自动接替时先撤销旧主编权限，确认退场后才启动新主编',async t=>{
  t.mock.timers.enable({apis:['Date'],now:start})
  const retiring=barrier()
  const f=await fixture(persistence(),retiring.wait)
  t.after(async()=>{retiring.release();await f.close()})
  const first=delivery()
  assert.ok(await f.accept(first))
  const old=f.room.snapshot().edition!
  t.mock.timers.tick(day)
  const later=delivery()
  const queued=f.accept(later)
  await setImmediate()
  assert.equal(f.queue.isCurrent(first),false)
  assert.equal(f.room.snapshot().edition!.status,'cancelled')
  assert.deepEqual(f.requests,[first.sessionId])
  await assert.rejects(f.room.publish(first.sessionId,old.id,{...issues[0],id:old.id}))
  retiring.release()
  assert.ok(await queued)
  assert.deepEqual(f.requests,[first.sessionId,later.sessionId])
  assert.ok(f.queue.isCurrent(later))
})
