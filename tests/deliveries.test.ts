import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Deliveries,type Receipt } from '../src/host/deliveries.ts'
import { Newsroom } from '../src/host/newsroom.ts'
import { SettingsService } from '../src/host/settings.ts'
import { editorPrompt } from '../src/host/editor.ts'
import { assertWindows, issues } from './fixtures.ts'
import { active, supersededEdition } from '../src/shared.ts'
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
function delivery(slotId:string,minutes=0) {
  return {slotId,taskId:'task-'+slotId,messageId:randomUUID(),sessionId:randomUUID(),manual:true,
    scheduledAt:new Date(Date.now()-minutes*60_000).toISOString()}
}
const signal=new AbortController().signal
async function until(ready:()=>boolean) {
  for(let i=0;i<200;i++){ if(ready()) return; await delay(5) }
  throw new Error('expected a state transition')
}
async function fixture(store=persistence(),retirement?:Promise<void>){
  let doc:SettingsDocument={version:3,global:{},slots:['a','b'].map(id=>({
    id,name:'报'+id,time:'07:00',timeZone:id==='a'?'Asia/Shanghai':'America/New_York',days:[1,2,3,4,5],
    overrides:{},schedule:{id:'task-'+id,workspaceId:'room',enabled:true},
  }))}
  const settings=new SettingsService({global:{get:()=>doc,async set(next){doc=next}},async close(){}})
  const requests:string[]=[]
  let finish!:()=>void
  let refused=false
  const runner:Pick<BriefroomSessions,'run'|'ensure'|'recover'|'cancel'>={
    async ensure(){return randomUUID()},
    async run(session,_id,_text,progress,edition){
      requests.push(session)
      if (refused) throw new Error('当前模型不可用')
      if (edition?.control && retirement) edition.control.retirement=retirement
      const environment={provider:'ds',model:'flash',delegate:true,board:false}
      progress({environment})
      for(const s of issues[0].stories[0].sources)progress({fetched:s.href})
      edition?.incoming?.ready({environment,prompt:edition.render(environment)})
      return new Promise<string>(resolve=>{finish=()=>resolve('')})
    },
    async recover(){return undefined},cancel(){finish();return true},
  }
  const room=new Newsroom(store.storage,runner,editorPrompt,()=>settings.read())
  await room.load()
  const queue=new Deliveries(room,settings,store.receipts)
  const accept=(d:ReturnType<typeof delivery>)=>queue.accept(d,signal)
  const idle=()=>until(()=>!active(room.snapshot().edition))
  const publish=async()=>{
    const {id,sessionId}=room.snapshot().edition!
    await room.publish(sessionId!,id,{...issues[0],id,stories:[issues[0].stories[0]]})
    finish()
    return id
  }
  async function close(){await room.close();await queue.close()}
  return {queue,room,settings,requests,accept,publish,idle,close,refuse:(v:boolean)=>{refused=v}}
}

test('一次投递只使用已有主编会话，发布与阅读分别持久化，重放和迟到交稿不会重复发布',async()=>{
  const store=persistence()
  const f=await fixture(store)
  const d=delivery('a',5)
  const first=f.accept(d)
  assert.equal(await f.accept({...d,sessionId:randomUUID()}),undefined)
  const {prompt}=(await first)!
  assert.match(prompt,/windows.*events or first disclosures/i)
  assert.match(prompt,/verification and submission.*after the window/i)
  assert.deepEqual(f.requests,[d.sessionId])
  assert(f.queue.isCurrent(d))
  const id=await f.publish()
  await f.idle()
  assert.equal(f.queue.summary().a.read,false)
  assert.equal(await f.room.publish(d.sessionId,id,issues[0]),id)
  await f.room.markRead(id)
  await f.close()
  const restored=await fixture(store)
  assert.equal(await restored.accept(d),undefined)
  assert.equal(restored.queue.summary().a.read,true)
  const next=delivery('a')
  const immediate=await restored.accept(next)
  assert(immediate)
  assertWindows(immediate.prompt,{from:d.scheduledAt,through:next.scheduledAt,timeZone:'Asia/Shanghai'})
  assert.equal(restored.room.snapshot().edition!.configuration.manualWindow,undefined)
  assert.equal(restored.room.snapshot().edition?.configuration?.coverage?.[0].from,d.scheduledAt)
  await restored.publish()
  await restored.idle()
  assert.equal(restored.room.getIssues().length,2)
  await restored.close()
})

test('失联工作区显式重绑后，原回执可查且同一时段按原先的覆盖终点继续采编',async()=>{
  const store=persistence()
  const f=await fixture(store)
  const old=delivery('a',5)
  await f.accept(old)
  const first=await f.publish()
  await f.idle()
  const disconnect=f.settings.connect({
    available:true,
    async inspect(slot) {
      if (slot.schedule?.id!==old.taskId) return slot
      return {...slot,schedule:{...slot.schedule,enabled:false,failure:'workspace_missing',problem:'工作区已移除'}}
    },
    async apply(slot,action) {
      assert.equal(action,'enable')
      return {...slot,schedule:{id:'replacement',workspaceId:'room',enabled:true}}
    },
  },f.queue.summary)
  const lost=await f.settings.sync()
  assert.equal(f.queue.summary().a.runId,first)
  const draft=await f.settings.manage({action:'unlink',slotId:'a',version:lost.version})
  assert.equal(f.queue.identify(old.taskId),undefined)
  await f.settings.manage({action:'enable',slotId:'a',version:draft.version})
  assert.equal(f.queue.summary().a,undefined)
  assert.equal(await f.accept(old),undefined)
  const next={...delivery('a'),taskId:'replacement'}
  await f.accept(next)
  const window=f.room.snapshot().edition?.configuration?.coverage?.[0]
  assert.equal(window?.taskId,next.taskId)
  assert.equal(window?.from,old.scheduledAt)
  const second=await f.publish()
  await f.idle()
  disconnect()
  await f.close()
  const receipts=Array.from(store.receipts.entries(),([,row])=>[row.taskId,row.runId,row.status])
  assert.deepEqual(receipts,[[old.taskId,first,'published'],[next.taskId,second,'published']])
})

test('并发时段排队，按进场时最新设置分别选择，前次取消与迟到交稿不污染下一期',async()=>{
  const f=await fixture()
  const d=delivery('a'), other=delivery('b')
  await f.accept(d)
  const next=f.accept(other)
  await until(()=>f.queue.summary().b?.status==='queued')
  const old=f.room.snapshot().edition!
  await f.settings.update({version:3,global:{topics:['新题材']}})
  await f.room.cancel(old.id)
  assert.match((await next)!.prompt,/新题材/)
  assert.equal(f.queue.summary().a.status,'cancelled')
  assert.notEqual(f.queue.summary().b.runId,old.id)
  assert.deepEqual(f.requests,[d.sessionId,other.sessionId])
  await assert.rejects(f.room.publish(d.sessionId,old.id,{...issues[0],id:old.id}),/当前采编/)
  await f.publish()
  await f.idle()
  assert.equal(f.queue.summary().b.status,'published')
  await f.close()
})

test('无效模型拒绝首步，重试保留运行号与覆盖窗口，换用新会话',async()=>{
  const f=await fixture()
  const d=delivery('b')
  f.refuse(true)
  assert.equal(await f.accept(d),undefined)
  const old=f.room.snapshot().edition!
  assert.match(f.queue.summary().b.error!,/模型不可用/)
  assert.equal(f.room.getIssues().length,0)
  f.refuse(false)
  await f.room.retry(old.id)
  await until(()=>f.requests.length===2)
  assert.notEqual(f.requests[1],d.sessionId)
  assert.deepEqual(f.room.snapshot().edition?.configuration,old.configuration)
  assert.equal(await f.publish(),old.id)
  await f.idle()
  assert.equal(f.queue.summary().b.status,'published')
  await f.close()
})

test('生效人数相同的离线补报共用一个上限，保留双方任务、时间范围与后续阅读关联',async()=>{
  const f=await fixture()
  const {version,slots}=f.settings.read()
  slots[1].overrides.maxSubagents=2
  await f.settings.update({version,global:{maxSubagents:2},slots})
  const a={...delivery('a',130),manual:false}, b={...delivery('b',70),manual:false}
  const [one,two]=await Promise.all([f.accept(a),f.accept(b)])
  assert(one)
  assert.equal(two,undefined)
  assert.equal(f.requests.length,1)
  assert.equal(f.room.snapshot().edition!.configuration.fields.maxSubagents,2)
  assert.equal(one.prompt.match(/Create at most 2 subagents in total/g)?.length,1)
  const id=await f.publish()
  await f.idle()
  const {coverage}=f.room.getIssues()[0]
  assert(coverage)
  assert.deepEqual(coverage.map(c=>c.timeZone),['Asia/Shanghai','America/New_York'])
  assertWindows(one.prompt,...coverage)
  assert.deepEqual(coverage?.map(c=>c.taskId),['task-a','task-b'])
  assert.deepEqual(coverage?.map(c=>c.scheduledAt),[a.scheduledAt,b.scheduledAt])
  assert.equal(f.queue.summary().b.runId,id)
  await f.room.markRead(id)
  assert(f.queue.summary().a.read && f.queue.summary().b.read)
  await f.close()
})

test('仅人数要求不同的离线补报分开出刊，主编独立采编与不限制各自生效',async()=>{
  const f=await fixture()
  const {version,slots}=f.settings.read()
  slots[1].overrides.maxSubagents=null
  await f.settings.update({version,global:{maxSubagents:0},slots})
  const first=f.accept({...delivery('a',130),manual:false})
  const second=f.accept({...delivery('b',70),manual:false})
  assert.match((await first)!.prompt,/Do not create or delegate work to subagents/)
  assert.equal(f.room.snapshot().edition!.configuration.fields.maxSubagents,0)
  assert.equal(f.queue.summary().b.status,'queued')
  const id=await f.publish()
  const followUp=await second
  assert(followUp)
  assert.match(followUp.prompt,/Use local subagents/)
  assert.doesNotMatch(followUp.prompt,/Create at most/)
  assert.equal(f.room.snapshot().edition!.configuration.fields.maxSubagents,null)
  assert.notEqual(await f.publish(),id)
  await f.idle()
  assert.deepEqual(f.room.getIssues().map(i=>i.coverage?.length),[1,1])
  await f.close()
})

test('只调整人数上限不重置定时新闻覆盖窗口，已启动的采编保留原上限',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-28T00:00:00Z')})
  const f=await fixture()
  const first={...delivery('a'),manual:false}
  assert(await f.accept(first))
  await f.settings.update({version:f.settings.version,global:{maxSubagents:2}})
  assert.equal(f.room.snapshot().edition!.configuration.fields.maxSubagents,4)
  await f.publish()
  await f.idle()
  t.mock.timers.tick(6*3_600_000)
  const next={...delivery('a'),manual:false}
  const result=await f.accept(next)
  assert(result)
  assert.equal(f.room.snapshot().edition!.configuration.fields.maxSubagents,2)
  assertWindows(result.prompt,{from:first.scheduledAt,through:next.scheduledAt,timeZone:'Asia/Shanghai'})
  await f.publish()
  await f.idle()
  await f.close()
})

test('未确认的输入不会占用投递键，已确认首步异常后不出刊',async()=>{
  const f=await fixture()
  const d=delivery('a')
  f.queue.fail({...d,messageId:'copy'},'无法确认回执')
  assert(await f.accept(d))
  f.queue.fail(d,'首步模型已变更')
  await f.idle()
  assert.equal(f.queue.summary().a.status,'failed')
  assert.match(f.queue.summary().a.error!,/首步模型已变更/)
  assert(!f.queue.isCurrent(d))
  await f.close()
})

test('首期失败后跨多日重启，接续最早未刊的范围，正式出刊才推进覆盖终点',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-28T00:00:00Z')})
  const store=persistence()
  const f=await fixture(store)
  f.refuse(true)
  const first={...delivery('a'),manual:false}
  assert.equal(await f.accept(first),undefined)
  const window=f.room.snapshot().edition!.configuration!.coverage![0]
  await f.close()

  const day=86_400_000
  t.mock.timers.tick(5*day)
  const restored=await fixture(store)
  const next={...delivery('a'),manual:false}
  const catchUp=await restored.accept(next)
  assert(catchUp)
  const coverage=restored.room.snapshot().edition!.configuration!.coverage![0]
  assertWindows(catchUp.prompt,coverage)
  assert.equal(coverage.from,window.from)
  assert.equal(coverage.through,next.scheduledAt)
  await restored.publish()
  await restored.idle()
  t.mock.timers.tick(day)
  assert.ok(await restored.accept({...delivery('a'),manual:false}))
  assert.equal(restored.room.snapshot().edition!.configuration!.coverage![0].from,coverage.through)
  await restored.publish()
  await restored.idle()
  await restored.close()
})

test('重启时用已刊覆盖窗口修复回执，旧的合刊关联不能代替正式入库',async()=>{
  const store=persistence()
  const f=await fixture(store)
  const a=delivery('a'),b=delivery('b')
  await f.accept(a)
  const queued=f.accept(b)
  await until(()=>f.queue.summary().b?.status==='queued')
  const id=await f.publish()
  await queued
  await f.close()
  // Simulate a crash after recording a batch link. The actual issue was
  // committed with A only. Neither receipt has recorded the final status.
  for(const [key,row] of store.receipts.entries()) {
    await store.receipts.put(key,{...row,runId:id,status:row.slotId==='a'?'running':'queued'})
  }
  const restored=await fixture(store)
  assert.equal(restored.queue.summary().a.status,'published')
  assert.equal(restored.queue.summary().b.status,'failed')
  assert.match(restored.queue.summary().b.error!,/采编中断/)
  assert.equal(await restored.accept(a),undefined)
  assert.equal(await restored.accept(b),undefined)
  assert.deepEqual(restored.requests,[])
  await restored.close()
})

test('实际采编服务先撤销旧主编授权，确认退场后再接受同一时段的新主编',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-28T00:00:00Z')})
  let release!:()=>void
  const retiring=new Promise<void>(resolve=>{release=resolve})
  const store=persistence()
  const f=await fixture(store,retiring)
  const disconnect=f.settings.connect({
    available:true, async inspect(slot){return slot}, async apply(slot){return slot},
  },f.queue.summary)
  t.after(async()=>{release();disconnect();await f.close()})
  const first={...delivery('a'),manual:false}
  assert.ok(await f.accept(first))
  const old=f.room.snapshot().edition!
  t.mock.timers.tick(86_400_000)
  const later={...delivery('a'),manual:false}
  const next=f.accept(later)
  await until(()=>!f.queue.isCurrent(first))
  assert.equal(f.queue.summary().a.status,'queued')
  assert.deepEqual(f.requests,[first.sessionId])
  await assert.rejects(f.room.publish(first.sessionId,old.id,{...issues[0],id:old.id}),/当前采编/)
  release()
  assert.ok(await next)
  const receipt=[...store.receipts.entries()].find(([,r])=>r.runId===old.id)![1]
  assert.equal(receipt.status,'cancelled')
  assert.equal(receipt.error,supersededEdition)
  assert.equal(receipt.sessionId,first.sessionId)
  assert.deepEqual(f.requests,[first.sessionId,later.sessionId])
  assert.equal(f.room.snapshot().edition!.configuration!.coverage![0].from,old.configuration!.coverage![0].from)
  assert.ok(f.queue.isCurrent(later))
  await f.publish()
  await f.idle()
})
