import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { BriefroomSessions, type SessionProgress } from '../src/host/sessions.ts'

function harness() {
  const bus = new EventEmitter()
  const log: unknown[] = []
  const id = 'news'
  const emit = (type: string, data: unknown) => {
    const event = { type, data }
    log.push(event)
    bus.emit('session/event', { id }, event)
  }
  const pending: { id: string; source: { rpcId: string } }[] = []
  const agent = {
    id, status: 'idle',
    inbox: {
      nextTurn: pending, nextStep: [],
      remove(messageId: string) { pending.splice(pending.findIndex(m => m.id === messageId), 1) },
    },
    whenIdle: async () => {},
  }
  const begin = (turn: number, rpcId: string) => {
    emit('turn/start', { turn })
    const message = { id: rpcId, source: { kind: 'user', rpcId } }
    bus.emit('agent/inbox/claimed', { agent, turn, message })
    emit('user/message', message)
  }
  const end = (turn: number, kind = 'completed') => emit('turn/end', { turn, reason: { kind } })
  const reply = (turn: number, text: string) => emit('assistant/message', {
    turn, message: { content: [{ type: 'reasoning', text: '内部推理' }, { type: 'text', text }] },
  })
  const stream = (frame: unknown) => bus.emit('agent/assistant-stream', { agent, frame })
  const archive: string[] = []
  const members = [id]
  const host = {
    agents: { get: () => agent },
    workspaceRegistry: { archivedSessionIds: archive, findByMainDirectory: async () => [{ sessionIds: members }] },
    sessionController: {
      resolveAgent: async () => ({ agent }),
      prompt: async () => {},
      cancel: () => { end(1, 'aborted') },
    },
    sessionQuery: {
      observeSession: async () => ({
        header: { cwd: 'Briefroom', agentPreset: 'standard' }, cursor: log.length - 1,
        data: { readEvents: async () => log }, [Symbol.dispose]() {},
      }),
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      bus.on(event, listener)
      return () => bus.off(event, listener)
    },
  }
  const sessions = new BriefroomSessions(host as unknown as Context)
  return { sessions, id, emit, begin, end, reply, stream, members, archive, agent, bus, controller: host.sessionController }
}

test('只收集请求对应轮次的正文，按尝试替换流，工具与审批只报告状态', async () => {
  const { sessions, id, emit, begin, end, reply, stream, controller, bus } = harness()
  const progress: SessionProgress[] = []
  controller.prompt = async () => {
    begin(1, 'native')
    reply(1, '之前的回答')
    end(1)
    begin(2, 'ask')
    emit('user/message', { source: { kind: 'runtime-context' } })
    stream({ type: 'start', turn: 2, attemptId: 'a' })
    stream({ type: 'chunk', attemptId: 'a', chunk: { type: 'reasoning-delta', text: '内部推理' } })
    emit('tool/call', { turn: 2, name: 'web_search', callId: 's' })
    emit('approval/asked', { id: 'permission' })
    emit('approval/decided', { id: 'permission' })
    emit('tool/result', { turn: 2, message: { toolCallId: 's', content: '工具原文' } })
    stream({ type: 'start', turn: 2, attemptId: 'b' })
    stream({ type: 'chunk', attemptId: 'a', chunk: { type: 'text-delta', text: '过期帧' } })
    stream({ type: 'chunk', attemptId: 'b', chunk: { type: 'text-delta', text: '正' } })
    stream({ type: 'chunk', attemptId: 'b', chunk: { type: 'text-delta', text: '文' } })
    reply(2, '正文')
    end(2)
    begin(3, 'native-next')
    reply(3, '后来的回答')
    end(3)
  }
  assert.equal(await sessions.run(id, 'ask', '问题', p => progress.push(p)), '正文')
  assert.equal(await sessions.recover(id, 'ask'), '正文')
  assert.equal(await sessions.recover(id, 'absent'), undefined)
  assert.deepEqual(progress.flatMap(p => p.answer || []), ['正', '正文', '正文'])
  assert.deepEqual(progress.flatMap(p => p.tool || []), ['web_search'])
  assert.ok(progress.some(p => p.status === 'approval'))
  assert.ok(progress.some(p => p.status === 'searching'))
  assert.deepEqual(bus.eventNames(), [])
})

test('运行时互斥，取消仅针对同一个请求，停止后的片段不能恢复为正式回答', async () => {
  const { sessions, id, begin, reply, controller, bus } = harness()
  controller.prompt = async () => {
    begin(1, 'ask')
    reply(1, '还没写完')
    await assert.rejects(sessions.run(id, 'second', '重复', () => {}), /上一条/)
    assert.equal(sessions.cancel(id, 'other'), false)
    assert.equal(sessions.cancel(id, 'ask'), true)
  }
  await assert.rejects(sessions.run(id, 'ask', '问题', () => {}), /已停止/)
  assert.equal(await sessions.recover(id, 'ask'), undefined)
  assert.equal(sessions.cancel(id, 'ask'), false)
  assert.deepEqual(bus.eventNames(), [])
})

test('冷恢复后保护归档、已删除和待处理的会话，不向原生队列追加', async () => {
  const { sessions, id, members, archive, agent, controller } = harness()
  controller.prompt = async () => { assert.fail('不能发起新轮次') }
  assert.equal(await sessions.ensure(id, '已有'), id)
  archive.push(id)
  await assert.rejects(sessions.ensure(id, '已有'), /归档/)
  await assert.rejects(sessions.run(id, 'ask', '问题', () => {}), /归档/)
  archive.pop()
  agent.inbox.nextTurn.push({ id: 'native', source: { rpcId: 'native' } })
  await assert.rejects(sessions.run(id, 'ask', '问题', () => {}), /待处理/)
  assert.equal(agent.inbox.nextTurn.length, 1)
  members.pop()
  await assert.rejects(sessions.ensure(id, '已有'), /删除/)
})

test('首个模型步骤前失败时只撤回本次退回的输入，保留原生用户的排队消息', async () => {
  const { sessions, id, agent, controller, emit, bus } = harness()
  controller.prompt = async () => {
    const message = { id: 'a', source: { kind: 'user', rpcId: 'ask' } }
    emit('turn/start', { turn: 1 })
    bus.emit('agent/inbox/claimed', { agent, message, turn: 1 })
    agent.inbox.nextTurn.push(message, { id: 'b', source: { rpcId: 'native' } })
    emit('turn/end', { turn: 1, reason: { kind: 'error', error: { message: '缺少模型配置' } } })
  }
  await assert.rejects(sessions.run(id, 'ask', '问题', () => {}), /缺少模型配置/)
  assert.deepEqual(agent.inbox.nextTurn.map(message => message.id), ['b'])
})

test('宿主确认重复请求但未重发事件时，从已完成的原生记录还原，保留最新回答边界', async () => {
  const { sessions, id, begin, reply, end } = harness()
  begin(1, 'ask')
  reply(1, '已确认的答复')
  end(1)
  begin(2, 'another')
  reply(2, '其他内容')
  end(2)
  assert.equal(await sessions.run(id, 'ask', '问题', () => {}), '已确认的答复')
})
