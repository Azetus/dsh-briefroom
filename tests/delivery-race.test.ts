import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Deliveries, type Receipt } from '../src/host/deliveries.ts'
import { Newsroom } from '../src/host/newsroom.ts'
import type { SettingsService } from '../src/host/settings.ts'
import type { Table } from '../src/host/storage.ts'
import type { SettingsDocument } from '../src/settings.ts'
import type { EditionConfiguration, Job, Snapshot } from '../src/shared.ts'

function configuration() {
  const doc: SettingsDocument = {
    version: 1, global: {},
    slots: ['a', 'b'].map(id => ({
      id, name: id, time: '08:00', timeZone: 'Asia/Shanghai', days: [1,2,3,4,5,6,7],
      overrides: {}, schedule: { id, enabled: true },
    })),
  }
  const settings = {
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
  let changed!: () => void
  const room = {
    snapshot: () => state,
    subscribe(fn: () => void) { changed = fn; return () => {} },
    async scheduled(...[id, sessionId, configuration, input]: Parameters<Newsroom['scheduled']>) {
      if (state.edition) throw new Error('采编中')
      input.signal.throwIfAborted()
      runs.push(configuration)
      state.edition = { id, sessionId, configuration, status: 'running', startedAt: Date.now(), tools: [] }
      changed()
      input.ready({ prompt: sessionId, environment: { provider: 'ds', model: 'flash', board: false, delegate: false } })
      return id
    },
  }
  const manual = (busy: boolean) => {
    state.edition = busy ? { id: 'manual', status: 'running', startedAt: Date.now(), tools: [] } : undefined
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
  const accept = (id: string, late = false) => {
    const controller = new AbortController()
    const ready = deliveries.accept({
      taskId: id, slotId: id, sessionId: id, messageId: 'message-' + id, manual: false,
      scheduledAt: new Date(Date.now() - (late ? 90_000 : 0)).toISOString(),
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
    accept, manual, advance, runs, doc, settings,
    summary: deliveries.summary,
    onBatch: (fn: () => void) => { duringBatch = fn },
  }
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
