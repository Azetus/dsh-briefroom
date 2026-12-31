import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { BriefroomSessions } from '../src/host/sessions.ts'
import { directory,home,workspace } from './workspace-fixture.ts'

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
    id, session:{id}, status: 'idle',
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
  const archive:string[]=[]
  const {workspaceRegistry,workingDirectory,location}=workspace([id],archive)
  const host = {
    agents: { get: () => agent },
    workspaceRegistry, get:()=>workingDirectory,
    sessionController: {
      resolveAgent: async () => ({ agent }),
      prompt: async () => {},
      cancel: () => { end(1, 'aborted') },
    },
    sessionQuery: {
      observeSession: async () => ({
        header: { cwd: directory, agentPreset: 'standard' }, cursor: log.length - 1,
        projections:{values:{workingDirectory:location.cwd,workingDirectoryHost:workingDirectory.host() ?? null}},
        data: { readEvents: async () => log }, [Symbol.dispose]() {},
      }),
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      bus.on(event, listener)
      return () => bus.off(event, listener)
    },
  }
  const sessions = new BriefroomSessions(host as unknown as Context)
  return {sessions,id,begin,end,reply,archive,agent,controller:host.sessionController,location}
}

test('工作目录已改向时不能将追问投递到错误会话',async()=>{
  const {sessions,id,controller,location}=harness()
  let calls=0
  controller.prompt=async()=>{calls++}
  location.cwd=home
  await assert.rejects(sessions.run(id,'ask','问题',()=>{}))
  assert.equal(calls,0)
})

test('问答与恢复只返回对应请求的最终正文，不能带出其他轮次或推理',async()=>{
  const {sessions,id,begin,end,reply,controller}=harness()
  controller.prompt=async()=>{
    begin(1,'native')
    reply(1,'之前的回答')
    end(1)
    begin(2,'ask')
    reply(2,'正文')
    end(2)
    begin(3,'native-next')
    reply(3,'后来的回答')
    end(3)
  }
  assert.equal(await sessions.run(id,'ask','问题',()=>{}),'正文')
  assert.equal(await sessions.recover(id,'ask'),'正文')
  assert.equal(await sessions.recover(id,'absent'),undefined)
})

test('取消仅针对当前请求，未写完的回答不能恢复为正式结果',async()=>{
  const {sessions,id,begin,reply,controller}=harness()
  controller.prompt=async()=>{
    begin(1,'ask')
    reply(1,'还没写完')
    assert.equal(sessions.cancel(id,'other'),false)
    assert.equal(sessions.cancel(id,'ask'),true)
  }
  await assert.rejects(sessions.run(id,'ask','问题',()=>{}))
  assert.equal(await sessions.recover(id,'ask'),undefined)
})

test('冷恢复后不可向已归档或有待处理输入的会话投递',async()=>{
  const {sessions,id,archive,agent,controller}=harness()
  let calls=0
  controller.prompt=async()=>{calls++}
  archive.push(id)
  await assert.rejects(sessions.ensure(id,'已有'))
  archive.pop()
  agent.inbox.nextTurn.push({id:'native',source:{rpcId:'native'}})
  await assert.rejects(sessions.run(id,'ask','问题',()=>{}))
  assert.equal(calls,0)
  assert.deepEqual(agent.inbox.nextTurn.map(m=>m.id),['native'])
})
