import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Deliveries, type Receipt } from '../src/host/deliveries.ts'
import { Newsroom } from '../src/host/newsroom.ts'
import type { SettingsService } from '../src/host/settings.ts'
import type { Table } from '../src/host/storage.ts'
import { resolveSettings, type SettingsDocument } from '../src/settings.ts'
import { active, supersededEdition, type EditionConfiguration, type Job, type Snapshot } from '../src/shared.ts'
import { issues } from './fixtures.ts'

function configuration() {
  const doc: SettingsDocument = {
    version: 1, global: {},
    slots: ['a', 'b'].map(id => ({
      id, name: id, time: '08:00', timeZone: 'Asia/Shanghai', days: [1,2,3,4,5,6,7],
      overrides: {}, schedule: { id, workspaceId: 'room', enabled: true },
    })),
  }
  const settings = {
    available: true,
    get version() { return doc.version },
    read: () => structuredClone(doc),
    sync: async () => structuredClone(doc),
  }
  return { doc, settings }
}

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-12-28T03:00:00Z') })
  const state: Snapshot = { issues: [], exchanges: [] }
  const { doc, settings } = configuration()
  const runs: EditionConfiguration[] = []
  const reminders:string[]=[]
  const displaced:string[]=[]
  let draining:Promise<void>|undefined
  let protectedEditor=false
  let changed!: () => void
  const room = {
    filing:false,
    snapshot: () => state,
    subscribe(fn: () => void) { changed = fn; return () => {} },
    async scheduled(...[id, sessionId, configuration, input]: Parameters<Newsroom['scheduled']>) {
      if (active(state.edition)) throw new Error('采编中')
      input.signal.throwIfAborted()
      runs.push(configuration)
      state.edition = { id, attemptId:id, sessionId, configuration, status: 'running', startedAt: Date.now() }
      changed()
      input.ready({ prompt: sessionId, environment: { provider: 'ds', model: 'flash', board: false, delegate: false } })
      return id
    },
    scheduleWaiting(attempt:string) { reminders.push(attempt) },
    async supersedeScheduled(attempt:string) {
      const job=state.edition!
      if (protectedEditor || !active(job) || attempt!==job.attemptId) return false
      displaced.push(attempt)
      job.status='cancelled'
      job.error=supersededEdition
      changed()
      await draining
      return true
    },
  }
  const manual = (busy: boolean) => {
    state.edition = busy ? { id: 'manual', attemptId: 'manual', status: 'running', startedAt: Date.now(),
      configuration: { version: doc.version, fields: resolveSettings(doc.global) } } : undefined
    changed()
  }
  const saved = new Map<string, Receipt>()
  // The first queued write reserves an occurrence. A subsequent queued write
  // saves its batch association, while other clients can still alter state.
  let duringBatch: (() => void) | undefined
  const deliveries = new Deliveries(room as unknown as Newsroom, settings as unknown as SettingsService, {
    entries: () => saved.entries(),
    get: id => saved.get(id),
    async put(id, row) {
      if (row.status === 'queued' && saved.has(id) && duringBatch) {
        duringBatch()
        duringBatch = undefined
      }
      saved.set(id, row)
    },
  })
  t.after(() => deliveries.close())
  const accept = (id: string, late = false, manual = false, at = Date.now() - (late ? 90_000 : 0)) => {
    const controller = new AbortController()
    const ready = deliveries.accept({
      taskId: id, slotId: id, sessionId: id, messageId: 'message-' + id + at, manual,
      scheduledAt: new Date(at).toISOString(),
    }, controller.signal)
    return { ready, cancel: () => controller.abort() }
  }
  // Flush promise continuations on either side of each timer boundary.
  const advance = async (ms = 1) => {
    await setImmediate()
    t.mock.timers.tick(ms)
    await setImmediate()
  }
  return {
    accept, manual, advance, runs, doc, settings, reminders, displaced, state, saved, deliveries, changed,
    filing(value:boolean) {room.filing=value;changed()},
    drain() { let release!:()=>void; draining=new Promise<void>(resolve=>{release=resolve}); return release },
    protect() { protectedEditor=true },
    publish() {
      const job=state.edition!
      state.issues.unshift({...issues[0],id:job.id,runId:job.id,sessionId:job.sessionId!,
        publishedAt:Date.now(),coverage:job.configuration.coverage})
      changed()
    },
    summary: deliveries.summary,
    onBatch: (fn: () => void) => { duringBatch = fn },
  }
}

const hour=3_600_000
test('早间审批期间午间只提醒一次，次日早间接替上一期，确认主编和成员退场前不启动队列',async t=>{
  const f=fixture(t)
  const morning=f.accept('a')
  await f.advance()
  assert.ok(await morning.ready)
  const old=f.state.edition!
  old.status='approval'
  await f.advance(4*hour)
  const noon=f.accept('b')
  await f.advance()
  f.changed()
  assert.deepEqual(f.reminders,[old.id])
  assert.deepEqual(f.displaced,[])
  assert.match(f.summary().b.error!,/等待审批/)
  await f.advance(20*hour)
  const release=f.drain()
  const next=f.accept('a')
  await f.advance()
  assert.deepEqual(f.displaced,[old.id])
  assert.equal(old.status,'cancelled')
  assert.ok(f.deliveries.hasNewer(old))
  assert.match(f.summary().a.error!,/确认上一期主编和成员已退出/)
  assert.match([...f.saved.values()].find(row=>row.runId===old.id)!.error!,/让位/)
  await f.advance(10_000)
  assert.equal(f.runs.length,1)
  release()
  await f.advance()
  assert.equal((await noon.ready)?.prompt,'b')
  assert.deepEqual(f.runs.map(r=>r.slotId),['a','b'])
  f.manual(false)
  await f.advance()
  assert.equal((await next.ready)?.prompt,'a')
  assert.equal(f.runs[2].coverage![0].from,f.runs[0].coverage![0].from)
  assert.equal(f.deliveries.hasNewer(old),false)
})

test('合刊必须等每个时段的后继消息，单个时段的更新不能令另一时段漏报',async t=>{
  const f=fixture(t)
  const first=[f.accept('a',true),f.accept('b',true)]
  await f.advance(1600)
  await Promise.all(first.map(item=>item.ready))
  const old=f.state.edition!
  await f.advance(24*hour)
  const a=f.accept('a',true)
  await f.advance(1600)
  assert.deepEqual(f.displaced,[])
  assert.deepEqual(f.reminders,[old.id])
  const b=f.accept('b',true)
  await f.advance(1600)
  assert.deepEqual(f.displaced,[old.id])
  assert.equal((await a.ready)?.prompt,'a')
  assert.equal(await b.ready,undefined)
  assert.deepEqual(f.runs.map(r=>r.coverage!.map(c=>c.slotId)),[['a','b'],['a','b']])
  assert.deepEqual(f.runs[1].coverage!.map(c=>c.from),f.runs[0].coverage!.map(c=>c.from))
})

test('同一时段排队中只保留最新的有效自动投递，倒序和重复回放都不启动旧期',async t=>{
  const f=fixture(t)
  f.manual(true)
  const first=f.accept('a')
  await f.advance(24*hour)
  const at=Date.now()
  const latest=f.accept('a')
  await f.advance()
  assert.equal(await first.ready,undefined)
  const earlier=f.accept('a',true)
  assert.equal(await earlier.ready,undefined)
  assert.equal(await f.accept('a',false,false,at).ready,undefined)
  assert.deepEqual(f.reminders,['manual'])
  assert.equal(f.summary().a.scheduledAt,new Date(at).toISOString())
  f.manual(false)
  await f.advance()
  assert.ok(await latest.ready)
  assert.equal(f.runs.length,1)
  const stale=f.accept('a',false,false,at-100)
  assert.equal(await stale.ready,undefined)
  assert.deepEqual(f.displaced,[])
  assert.equal(f.summary().a.status,'running')
})

test('合并落盘期间同一时段的新任务先于首步到达，重排并保留合刊另一时段',async t=>{
  const f=fixture(t)
  const a=f.accept('a',true),b=f.accept('b',true)
  let next!:ReturnType<typeof f.accept>
  f.onBatch(()=>{next=f.accept('a',true)})
  await f.advance(1600)
  await f.advance()
  await f.advance(1600)
  assert.equal(await a.ready,undefined)
  assert.equal((await b.ready)?.prompt,'b')
  assert.equal(await next.ready,undefined)
  assert.deepEqual(f.runs.map(r=>r.coverage!.map(c=>c.slotId)),[['b','a']])
  assert.deepEqual(f.displaced,[])
})

test('交稿写入期间不让位，写入失败后重新确认队列与当前主编',async t=>{
  const f=fixture(t)
  const first=f.accept('a')
  await f.advance()
  assert.ok(await first.ready)
  const previous=f.state.edition!.id
  await f.advance(24*hour)
  f.settings.sync=async()=>{
    f.filing(true)
    f.settings.sync=async()=>f.settings.read()
    return f.settings.read()
  }
  const next=f.accept('a')
  await f.advance()
  assert.deepEqual(f.displaced,[])
  assert.deepEqual(f.reminders,[])
  f.filing(false)
  await f.advance()
  assert.deepEqual(f.displaced,[previous])
  assert.ok(await next.ready)
})

test('同一时段刚好交稿时不撤销主编，下一期按正式刊物重新计算窗口',async t=>{
  const f=fixture(t)
  const first=f.accept('a')
  await f.advance()
  assert.ok(await first.ready)
  await f.advance(24*hour)
  f.settings.sync=async()=>{
    f.publish()
    f.settings.sync=async()=>f.settings.read()
    return f.settings.read()
  }
  const next=f.accept('a')
  await f.advance()
  assert.deepEqual(f.displaced,[])
  assert.deepEqual(f.reminders,[])
  f.manual(false)
  await f.advance()
  assert.ok(await next.ready)
  assert.equal(f.runs[1].coverage![0].from,f.runs[0].coverage![0].through)
})

test('手动 runNow 也会排队提醒主编，迟到后仍不参与自动合刊',async t=>{
  const f=fixture(t)
  f.manual(true)
  const auto=f.accept('a',true),now=f.accept('b',true,true)
  await f.advance(1600)
  assert.deepEqual(f.reminders,['manual'])
  assert.deepEqual(f.displaced,[])
  f.manual(false)
  await f.advance()
  assert.equal((await auto.ready)?.prompt,'a')
  assert.deepEqual(f.runs[0].coverage!.map(c=>c.slotId),['a'])
  f.manual(false)
  await f.advance()
  assert.equal((await now.ready)?.prompt,'b')
})

for(const condition of ['手动执行','手动补发','显式重试','用户接管或交稿中','解绑','暂停','范围变化','无法读取原生任务','新投递已撤回']) {
  test(condition+'时不撤销正在进行的采编',async t=>{
    const f=fixture(t)
    const first=f.accept('a',false,condition==='手动执行')
    await f.advance()
    assert.ok(await first.ready)
    const prior=f.state.edition!
    await f.advance(24*hour)
    if(condition==='显式重试') prior.attemptId='retry'
    if(condition==='用户接管或交稿中') f.protect()
    if(condition==='解绑') delete f.doc.slots[0].schedule
    if(condition==='暂停') f.doc.slots[0].schedule!.enabled=false
    if(condition==='范围变化') f.doc.global.topics=['新领域']
    if(condition==='无法读取原生任务') f.settings.available=false
    const next=f.accept('a',false,condition==='手动补发')
    if(condition==='新投递已撤回') f.settings.sync=async()=>{next.cancel();return f.settings.read()}
    await f.advance(1600)
    assert.deepEqual(f.displaced,[])
    assert.equal(prior.status,'running')
    assert.equal(f.runs.length,1)
    next.cancel()
    assert.equal(await next.ready,undefined)
  })
}

test('写入投递关联时手动采编抢占，定时消息留在队列并在空闲后执行一次', async t => {
  const f = fixture(t)
  f.onBatch(() => f.manual(true))
  const a = f.accept('a')
  await f.advance()
  assert.equal(f.summary().a.status, 'queued')
  assert.equal(f.runs.length, 0)
  f.manual(false)
  await f.advance()
  assert.equal((await a.ready)?.prompt, 'a')
  assert.deepEqual(f.runs.map(r => r.slotId), ['a'])
})

for (const cancelled of ['a', 'b'] as const) {
  test('补报合并落盘时撤回' + (cancelled === 'a' ? '主投递' : '次投递') + '，仅保留另一时段的覆盖窗口', async t => {
    const f = fixture(t)
    const inputs = { a: f.accept('a', true), b: f.accept('b', true) }
    const kept = cancelled === 'a' ? 'b' : 'a'
    f.onBatch(inputs[cancelled].cancel)
    await f.advance(1600)
    await f.advance()
    const summary = f.summary()
    assert.equal(summary[cancelled].status, 'cancelled')
    assert.equal(summary[kept].status, 'running')
    assert.notEqual(summary[cancelled].runId, summary[kept].runId)
    assert.deepEqual(f.runs.map(r => r.coverage?.map(c => c.slotId)), [[kept]])
    assert.equal(await inputs[cancelled].ready, undefined)
    assert.equal((await inputs[kept].ready)?.prompt, kept)
  })
}

test('投递关联写入期间设置变化，重新读取后只使用最新要求', async t => {
  const f = fixture(t)
  f.onBatch(() => {
    f.doc.version++
    f.doc.global.instructions = '只跟进发布会'
  })
  const a = f.accept('a')
  await f.advance()
  await f.advance()
  assert.equal((await a.ready)?.prompt, 'a')
  assert.deepEqual(f.runs.map(r => [r.version, r.fields.instructions]), [[2, '只跟进发布会']])
})

test('等待编辑空闲或读取设置时撤回原生提醒，均不启动采编', async t => {
  const f = fixture(t)
  f.manual(true)
  const a = f.accept('a')
  await f.advance()
  a.cancel()
  assert.equal(await a.ready, undefined)
  assert.equal(f.summary().a.status, 'cancelled')
  f.manual(false)
  const b = f.accept('b')
  f.settings.sync = async () => {
    b.cancel()
    return f.settings.read()
  }
  await f.advance()
  assert.equal(await b.ready, undefined)
  assert.equal(f.summary().b.status, 'cancelled')
  assert.deepEqual(f.runs, [])
})

test('定时采编在首步前失败，写入失败状态时新一期接管仍会释放原生维护锁', async t => {
  let entered!: () => void
  let resume!: () => void
  const saving = new Promise<void>(resolve => { entered = resolve })
  const paused = new Promise<void>(resolve => { resume = resolve })
  function table<T>(): Table<T> {
    const data = new Map<string, T>()
    return { get: key => data.get(key), entries: () => data.entries(), async put(key, value) { data.set(key, value) } }
  }
  const jobs = table<Job>()
  const put = jobs.put
  jobs.put = async (key, job) => {
    if (job.sessionId === 'scheduled' && job.status === 'failed') {
      entered()
      await paused
    }
    await put(key, job)
  }
  const room = new Newsroom({ jobs, issues: table(), exchanges: table() }, {
    ensure: async () => 'manual',
    run: async sessionId => {
      if (sessionId === 'scheduled') throw new Error('模型不可用')
      return ''
    },
    cancel: () => true,
    recover: async () => undefined,
  }, id => id)
  const { settings } = configuration()
  const deliveries = new Deliveries(room, settings as unknown as SettingsService, table())
  t.after(async () => { resume(); await room.close(); await deliveries.close() })
  let released = false
  const setup = deliveries.accept({
    taskId: 'a', slotId: 'a', messageId: 'wake', sessionId: 'scheduled',
    scheduledAt: new Date().toISOString(), manual: false,
  }, new AbortController().signal).then(value => { released = true; return value })
  await saving
  const next = room.generate('manual')
  resume()
  await next
  await setImmediate()
  assert.equal(room.snapshot().edition?.id, 'manual')
  assert.equal(deliveries.summary().a.status, 'failed')
  assert.match(deliveries.summary().a.error ?? '', /模型不可用/)
  assert.equal(released, true)
  assert.equal(await setup, undefined)
})
