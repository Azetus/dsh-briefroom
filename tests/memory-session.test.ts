import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as tick } from 'node:timers/promises'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { MemorySession, type ReviewTask } from '../src/host/memory-session.ts'
import { BriefroomSessions } from '../src/host/sessions.ts'
import { directory,workspace } from './workspace-fixture.ts'
import { existsSync,rmdirSync } from 'node:fs'

type Input = { id: string; source: { kind: string; rpcId: string; principal?: string } }
type Selection = { provider: string; model: string; reasoningEffort?: string }
const sessionId = 'reader-memory'
const requestId = 'briefroom-review-1234'
const route = { provider: 'edition', model: 'main', reasoningEffort: 'high' }
const user = (id: string, rpcId = id): Input => ({ id, source: { kind: 'user', rpcId } })
const automatic = user('delivered', requestId)

function fixture() {
  const bus = new EventEmitter()
  const events: string[] = []
  let notify!:()=>void
  const admitted=new Promise<void>(resolve=>{notify=resolve})
  const queue: Input[] = []
  const steer: Input[] = []
  const archive: string[] = []
  const members = [sessionId]
  const header = { cwd: directory, agentPreset: 'standard', origin: undefined as string | undefined }
  const session = { id: sessionId, header }
  const values = { workingDirectory:directory,workingDirectoryHost:null as unknown,agentPreset: 'standard', modelSelection: { lastUsed: null as Selection | null } }
  const emit = (type: string, data: unknown) => bus.emit('session/event', session, { type, data })
  const stop = new AbortController()
  const native = new AbortController()
  let close!: () => void
  let turn = 0
  let chosen: Selection = { provider: 'prior', model: 'reader' }
  let admission: () => Promise<void> = async () => { insert(automatic) }
  const agent = {
    id: sessionId, session, status: 'idle',
    model: {
      select(value: Selection) { chosen = value },
      current: () => chosen,
    },
    inbox: {
      nextTurn: queue, nextStep: steer,
      remove(id: string) {
        for (const list of [queue, steer]) {
          const index = list.findIndex(m => m.id === id)
          if (index < 0) continue
          const [message] = list.splice(index, 1)
          bus.emit('agent/inbox/discarded', { agent, message })
          return true
        }
        return false
      },
    },
    whenIdle() {
      return agent.status === 'idle' ? Promise.resolve() : new Promise<void>(resolve => bus.once('idle', resolve))
    },
    async runMaintenance(job: (signal: AbortSignal) => Promise<void>) {
      assert.equal(agent.status, 'idle')
      assert.deepEqual([...queue, ...steer], [])
      await job(native.signal)
      if (queue.length) start()
    },
  }
  function insert(message: Input, target = 'next-turn') {
    const list = target === 'next-turn' ? queue : steer
    list.push(message)
    emit('agent/inbox/spliced', { target, inserted: [message] })
    bus.emit('agent/inbox/inserted', { agent, message })
  }
  function claim(message: Input) {
    bus.emit('agent/inbox/claimed', { agent, message, turn })
    emit('user/message', message)
  }
  function start() {
    agent.status = 'running'
    bus.emit('agent/status', { agent, status: 'running' })
    emit('turn/start', { turn: ++turn })
    claim(queue.shift()!)
  }
  function reply(text = '已回顾', interrupted = false, type = 'text') {
    emit('assistant/message', { turn, interrupted, message: { content: [{ type, text }] } })
  }
  function end(kind = 'completed') {
    emit('turn/end', { turn, reason: { kind } })
    if (queue.length && kind === 'completed') return start()
    agent.status = 'idle'
    bus.emit('agent/status', { agent, status: 'idle' })
    bus.emit('idle')
  }
  const llm = {
    listProviders: () => [{ id: 'edition' }],
    listModels: async () => [{ id: 'main' }],
    resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'high' }] } }),
    resolveCallConfig: async (choice: Selection) => choice,
  }
  const host = {
    agents: { get: (id: string) => id === sessionId ? agent : undefined },
    workspaceRegistry: workspace(members,archive).workspaceRegistry,
    sessionQuery: { observeSession: async () => ({ header, projections: { values }, [Symbol.dispose]() {} }) },
    sessionController: {
      resolveAgent: async () => ({ agent }),
      async prompt(request: unknown) {
        assert.deepEqual(request, { sessionId, requestId, mode: 'queue', content: [{ type: 'text', text: 'review' }] })
        events.push('send')
        await admission()
      },
      cancel() { events.push('cancel'); end('aborted') },
    },
    get(key: string) { assert.equal(key, 'llm'); return llm },
    on(name: string, listener: (...args: unknown[]) => void) {
      bus.on(name, listener)
      return () => bus.off(name, listener)
    },
    effect(setup: () => () => void) { close = setup() },
  }
  const ctx = host as unknown as Context
  const sessions = new BriefroomSessions(ctx)
  const runner = new MemorySession(ctx, sessions)
  const task: ReviewTask = {
    sessionId, requestId, signal: stop.signal,
    environment: { provider: 'edition', model: 'main', effort: 'high', delegate: true, board: true },
    prompt() { events.push('snapshot'); return 'review' },
    claimed() { events.push('claimed');notify() },
    interrupted(pending) { events.push(pending ? 'pause' : 'refresh') },
    ended() { events.push('ended') },
  }
  async function step() {
    const [handler] = bus.listeners('agent/pre-step')
    const decision = await handler({ agent, turn, signal: native.signal, modelSelection: chosen }, async () => ({ kind: 'enter' }))
    return decision.kind
  }
  return {
    runner, task, agent, sessions, members, archive, header, values, host, events, stop, native, bus,
    insert, start, claim, end, reply, queue, steer, emit, step, dispose: () => close(),
    admit: (fn: typeof admission) => { admission = fn },
    async admitted() { await admitted;await tick() },
  }
}

test('查看记忆会话不重建目录，归纳时可原地恢复，远端同名目录不得继续使用',async()=>{
  const f=fixture()
  rmdirSync(directory)
  assert(await f.runner.sessionAvailable(sessionId))
  assert(!existsSync(directory))
  assert.equal(await f.runner.ensure(sessionId,'记忆管理',f.stop.signal),sessionId)
  assert(existsSync(directory))
  f.values.workingDirectoryHost={id:'remote',cwd:directory}
  assert(!await f.runner.sessionAvailable(sessionId))
  assert.equal(await f.runner.run(f.task),'stopped')
  assert.deepEqual(f.events,[])
})

test('绑定由真实工作区与标准根决定，改名复用，暂时读取失败不另建', async () => {
  const f = fixture()
  const detached: string[] = []
  f.runner.onDetached(id => detached.push(id))
  const ensure = () => f.runner.ensure(sessionId, '记忆管理', f.stop.signal)
  f.sessions.ensure = async (existing, title) => {
    assert.equal(existing, undefined)
    assert.equal(title, '记忆管理')
    f.members.push('fresh')
    f.header.origin = undefined
    f.values.agentPreset = 'standard'
    return 'fresh'
  }
  assert.equal(await ensure(), sessionId)
  f.values.modelSelection.lastUsed = { provider: 'other', model: 'manual' }
  assert.equal(await f.runner.sessionAvailable(sessionId, 'other'), true)
  assert.equal(await f.runner.sessionAvailable(sessionId, 'edition'), false)
  assert.equal(await f.runner.ensure(sessionId, '记忆管理', f.stop.signal, 'edition'), 'fresh')
  f.values.modelSelection.lastUsed = null
  const observe = f.host.sessionQuery.observeSession
  f.host.sessionQuery.observeSession = async () => { throw new Error('temporarily unavailable') }
  await assert.rejects(ensure(), /temporarily/)
  f.host.sessionQuery.observeSession = observe
  assert.deepEqual(detached, [])
  f.header.origin = 'subagent'
  assert.equal(await ensure(), 'fresh')
  f.values.agentPreset = 'minimal'
  assert.equal(await ensure(), 'fresh')
  f.members.shift()
  assert.equal(await ensure(), 'fresh')
  f.archive.push(sessionId)
  assert.equal(await f.runner.sessionAvailable(sessionId), false)
  assert.equal(await ensure(), 'fresh')
  assert.deepEqual(detached, [])
})

test('已有用户工作与停止后遗留队列优先，实际空闲才取得依据和设置本会话模型', async () => {
  const f = fixture()
  f.insert(user('first'))
  f.start()
  f.insert(user('pending'))
  const result = f.runner.run(f.task)
  await tick()
  f.end('aborted')
  await tick()
  assert.deepEqual(f.events, [])
  assert.equal(f.agent.model.current().provider, 'prior')
  f.agent.inbox.remove('pending')
  await f.admitted()
  assert.deepEqual(f.events, ['snapshot', 'send', 'claimed'])
  assert.deepEqual(f.agent.model.current(), route)
  assert.equal(await f.step(), 'enter')
  f.emit('user/message', { id: 'clock', source: { kind: 'time-context' } })
  f.insert(user('queued'))
  assert.deepEqual(f.events, ['snapshot', 'send', 'claimed'])
  f.reply()
  f.end()
  f.stop.abort()
  assert.equal(await result, 'completed')
  assert.equal(f.agent.status, 'running')
  assert.deepEqual(f.events, ['snapshot', 'send', 'claimed', 'ended'])
  f.end()
})

test('引导进入 next-step 立即阻止旧提交，认领后保留用户回合，取消不误停', async () => {
  const f = fixture()
  const result = f.runner.run(f.task)
  await f.admitted()
  f.insert(user('correct'), 'next-step')
  assert.equal(f.events.at(-1), 'pause')
  f.claim(f.steer.shift()!)
  f.stop.abort()
  assert.equal(await result, 'stopped')
  assert.deepEqual(f.events, ['snapshot', 'send', 'claimed', 'pause', 'refresh', 'ended'])
  assert.equal(f.agent.status, 'running')
  f.end()
})

test('取消自己时保留用户排队，原生停止、归档、删除与预设变化及时收权', async () => {
  for (const reason of ['cancel', 'stop', 'archive', 'delete', 'preset', 'dispose']) {
    const f = fixture()
    const result = f.runner.run(f.task)
    await f.admitted()
    f.insert(user('next'))
    if (reason === 'cancel') f.stop.abort()
    if (reason === 'stop') f.end('aborted')
    if (reason === 'archive') f.bus.emit('workspace/session-archived', { sessionId })
    if (reason === 'delete') f.bus.emit('workspace/session-deleted', { sessionIds: [sessionId] })
    if (reason === 'preset') f.emit('agent-preset/selected', { agentPreset: 'code' })
    if (reason === 'dispose') f.dispose()
    assert.equal(await result, 'stopped', reason)
    assert.deepEqual(f.queue, [user('next')])
    assert.equal(f.events.filter(event => event === 'ended').length, 1)
    assert.equal(f.events.includes('cancel'), reason !== 'stop')
    assert.equal(f.bus.listenerCount('agent/pre-step'), 0)
  }
})

test('旧投递的重复回执、第三方来源和 model 不匹配都不能接管新任务', async () => {
  for (const variant of ['replay', 'foreign', 'model', 'empty']) {
    const f = fixture()
    if (variant === 'replay') f.admit(async () => {})
    if (variant === 'foreign') f.admit(async () => { f.insert({ ...automatic, source: { ...automatic.source, principal: 'plugin' } }) })
    if (variant === 'model') f.task.environment.effort = 'unsupported'
    if (variant === 'empty') f.task.prompt = () => undefined
    const result = f.runner.run(f.task)
    await tick()
    if (f.agent.status === 'running') f.end()
    assert.equal(await result, variant === 'empty' ? 'completed' : 'failed')
    assert.ok(!f.events.includes('claimed'))
    assert.equal(f.agent.model.current().provider, 'prior')
  }
})

test('恢复时只撤回本会话原任务，不触碰用户、重试、第三方或其他请求', () => {
  const f = fixture()
  const foreign = { ...automatic, id: 'foreign', source: { ...automatic.source, principal: 'other' } }
  const retry = { ...automatic, id: 'retry', source: { ...automatic.source, kind: 'retry' } }
  const retained = [user('reader'), user('other', 'briefroom-review-other'), foreign, retry]
  f.queue.push(...retained, automatic)
  f.runner.retire('different', requestId)
  assert.equal(f.queue.length, 5)
  f.runner.retire(sessionId, requestId)
  assert.deepEqual(f.queue, retained)
  f.host.agents.get = () => undefined
  f.runner.retire(sessionId, requestId)
  f.steer.push(automatic)
  f.host.agents.get = () => f.agent
  f.bus.emit('agent/created', { agent: f.agent })
  assert.deepEqual(f.steer, [])
  assert.deepEqual(f.queue, retained)
})

test('只有真实末条助手正文和成功结束同时出现才算留下记录', async () => {
  for (const kind of ['missing', 'empty', 'reasoning', 'tool-call', 'interrupted', 'error', 'max-tokens']) {
    const f = fixture()
    const result = f.runner.run(f.task)
    await f.admitted()
    if (kind !== 'missing') f.reply('较早的回答')
    if (kind === 'empty') f.reply('  ')
    if (kind === 'reasoning' || kind === 'tool-call') f.reply('不可见', false, kind)
    if (kind === 'interrupted') f.reply('未写完', true)
    f.end(kind === 'error' || kind === 'max-tokens' ? kind : 'completed')
    assert.equal(await result, 'failed', kind)
  }
})

test('收到原生停止信号同步收权，等 turn/end 撤回退回的 claim，不吞用户输入', async () => {
  const f = fixture()
  const result = f.runner.run(f.task)
  await f.admitted()
  assert.equal(await f.step(), 'enter')
  f.native.abort()
  assert.equal(f.events.at(-1), 'ended')
  await tick()
  f.insert(automatic)
  f.insert(user('pending'))
  f.end('aborted')
  assert.equal(await result, 'stopped')
  assert.deepEqual(f.queue, [user('pending')])
  assert.equal(f.events.filter(event => event === 'ended').length, 1)
})

test('投递与用户消息同时发生时撤回自己的消息，不能改变抢先到达的用户回合', async () => {
  const f = fixture()
  f.admit(async () => {
    f.insert(user('first'))
    f.insert(automatic)
  })
  assert.equal(await f.runner.run(f.task), 'failed')
  assert.equal(f.agent.status, 'running')
  assert.equal(f.agent.model.current().provider, 'prior')
  assert.deepEqual(f.queue, [])
  assert.deepEqual(f.events, ['snapshot', 'send'])
  f.end()
})

test('忙时关闭、迟到的入队回执与中途模型变更不获得自动学习权限', async () => {
  const busy = fixture()
  busy.insert(user('reader'))
  busy.start()
  const waiting = busy.runner.run(busy.task)
  await tick()
  busy.stop.abort()
  assert.equal(await waiting, 'stopped')
  assert.deepEqual(busy.events, [])
  busy.end()

  const late = fixture()
  late.admit(async () => {
    late.stop.abort()
    await tick()
    late.insert(automatic)
  })
  assert.equal(await late.runner.run(late.task), 'stopped')
  assert.deepEqual(late.queue, [])
  assert.deepEqual(late.events, ['snapshot', 'send'])

  const changed = fixture()
  const review = changed.runner.run(changed.task)
  await changed.admitted()
  changed.agent.model.select({ ...route, provider: 'other' })
  assert.equal(await changed.step(), 'reject')
  assert.equal(await review, 'failed')
  assert.equal(changed.events.at(-1), 'ended')
  changed.end('blocked')
})

test('仅阻止 P3 保留 UUID 的旧专员子会话恢复，不拦截普通根或同名前缀', () => {
  const f = fixture()
  const legacy = 'briefroom-memory-01234567-89ab-4cde-8123-456789abcdef'
  const created = (id: string, origin: string | undefined, source = 'resume') =>
    f.bus.emit('agent/created', { agent: { id, session: { id, header: { origin } } }, source })
  assert.throws(() => created(legacy, 'subagent'), /unavailable/)
  created(legacy, 'subagent', 'startup')
  created(legacy, undefined)
  created(legacy + '-copy', 'subagent')
  created('briefroom-memory-user', 'subagent')
})

test('非所有者和其他智能体的中途消息撤销自动回顾权限，不停止它们的原生回合', async () => {
  for (const source of [
    { kind: 'user', rpcId: 'x', principal: 'guest' },
    { kind: 'agent-message', rpcId: 'child' },
    automatic.source,
  ]) {
    const f = fixture()
    const result = f.runner.run(f.task)
    await f.admitted()
    f.insert({ id: 'external', source }, 'next-step')
    f.claim(f.steer.shift()!)
    assert.equal(await result, 'stopped')
    assert.deepEqual(f.events.slice(-2), ['pause', 'ended'])
    assert.equal(f.agent.status, 'running')
    f.end()
  }
})

test('仅收到取消受理时有界等待，失败收尾后仍精准撤回迟到的自动消息', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()
  f.host.sessionController.cancel = () => { f.events.push('accepted') }
  const running = f.runner.run(f.task)
  await f.admitted()
  f.stop.abort()
  t.mock.timers.tick(5000)
  assert.equal(await running, 'failed')
  assert.equal(f.agent.status, 'running')
  f.insert(automatic)
  f.insert(user('pending'))
  f.end('aborted')
  assert.deepEqual(f.queue, [user('pending')])
})

test('撤回未送达的引导后可刷新，用户的排队消息不受影响', async () => {
  const f = fixture()
  const running = f.runner.run(f.task)
  await f.admitted()
  f.insert(user('next'))
  f.insert(user('withdrawn'), 'next-step')
  f.agent.inbox.remove('withdrawn')
  assert.deepEqual(f.events.slice(-2), ['pause', 'refresh'])
  f.reply()
  f.end()
  assert.equal(await running, 'completed')
  assert.equal(f.agent.status, 'running')
  f.end()
})
