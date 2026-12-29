import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { schedulePrompt, type ScheduleEntry } from '../src/host/schedule-bridge.ts'
import { registerScheduleGate, type Delivery, type ScheduleCallbacks } from '../src/host/schedule-gate.ts'
import { directory, registryFixture } from './schedule-workspace.ts'
import { existsSync, mkdirSync, rmdirSync } from 'node:fs'

const planned = '2026-12-28T00:00:00.000Z' // Monday 08:00 in Shanghai
const nextDay = '2026-12-29T00:00:00.000Z'
const environment = { provider: 'ds', model: 'flash', effort: 'high', board: true, delegate: true }
const instructions = { prompt: 'editor instructions', environment }
const model = { provider: 'ds', model: 'flash', reasoningEffort: 'high' }
const alternatePrompt='Briefroom · morning\n请按本次投递附带的简报室采编要求执行。若未收到本期采编上下文，请停止，不要自行生成。'
function reminder(at = planned, id = 'task', prompt = schedulePrompt('morning')) {
  const text = [
    '[SCHEDULE REMINDER]', 'This is a scheduled message from the user',
    'schedule_id_json: ' + JSON.stringify(id), 'occurrence_at: ' + at,
    'reminder_prompt_json: ' + JSON.stringify(prompt),
  ].join('\n')
  return { role: 'user', source: { kind: 'schedule' }, id: 'wake', content: [{ type: 'text', text }] }
}
type Message = ReturnType<typeof reminder>
type Decision = { kind: 'enter'; messages: Message[] } | { kind: 'reject' }
const other = { ...reminder(), id: 'other', source: { kind: 'user' } }

function fixture(at = planned) {
  const task: ScheduleEntry = {
    id: 'task', title: '晨报', kind: 'daily', timeZone: 'Asia/Shanghai', time: '08:00:00.000',
    prompt: schedulePrompt('morning'), scheduledAt: nextDay, status: 'active',
    target: { kind: 'new', create: { workspaceId: 'room', agentPreset: 'standard' } },
    lastDelivery: { scheduledAt: at, deliveredAt: at, targetSessionId: 'editor', messageId: 'wake' },
  }
  const record = { ...task.lastDelivery!, prompt: task.prompt }
  const calls: Delivery[] = []
  const errors: string[] = []
  const callbacks: ScheduleCallbacks = {
    identify: id => id === task.id ? 'morning' : undefined,
    workspaceId: id => id === task.id ? 'room' : undefined,
    accept: async d => { calls.push(d); return instructions },
    fail: (_, error) => errors.push(error),
  }
  const registry=registryFixture('room')
  const {spaces}=registry
  const working={get:()=>directory,host:():unknown=>undefined}
  const schedule = {
    view: async () => structuredClone(task),
    history: async ({ id, before }: { id: string; before?: string }): Promise<{
      id: string; records: typeof record[]; nextBefore?: string
    }> => ({ id, records: [record] }),
  }
  const abort = new AbortController()
  const nextTurn: Message[] = []
  const nextStep: Message[] = []
  let running: Promise<void> | undefined
  const agent = {
    id: 'editor', session: { header: { agentPreset: 'standard', origin: 'user' } },
    inbox: { nextTurn, nextStep, remove(id: string) {
      const i = nextTurn.findIndex(m => m.id === id)
      if (i !== -1) nextTurn.splice(i, 1)
      return i !== -1
    } },
    runMaintenance(job: (signal: AbortSignal) => Promise<void>) { return running = job(abort.signal) },
  }
  const events = new Map<string, (arg: unknown, next?: () => Promise<Decision>) => Promise<Decision>>()
  const presets = { presetForSession: () => 'standard' }
  const host = {
    get: (key: string) => key === 'schedule' ? schedule : key === 'agentPresets' ? presets :
      key === 'workingDirectory' ? working : undefined,
    workspaceRegistry: registry,
    on(name: string, fn: Parameters<typeof events.set>[1]) {
      events.set(name, fn)
      return () => events.delete(name)
    },
  }
  const dispose = registerScheduleGate(host as unknown as Context, callbacks)
  const insert = (message = reminder(at)) => {
    nextTurn.push(message)
    events.get('agent/inbox/inserted')!({ agent, message })
    return running
  }
  const step = (messages = nextTurn, modelSelection = model, decision: Decision = { kind: 'enter', messages }) =>
    events.get('agent/pre-step')!({ agent, modelSelection, messages, signal: abort.signal }, async () => decision)
  return { task, record, schedule, calls, errors, callbacks, spaces, agent, registry, working, presets, abort, nextTurn, nextStep, insert, step, dispose, events }
}

test('only the confirmed original delivery can repair a missing local directory',async()=>{
  rmdirSync(directory)
  try {
    for(const mode of ['receipt','remote','registry','member','redirected','moved','noWorkspace','differentWorkspace','unbound','cancelled']) {
      const f=fixture()
      if(mode==='receipt') f.record.targetSessionId='other'
      if(mode==='remote') f.working.host=()=>({id:'remote',cwd:directory})
      if(mode==='registry') f.spaces.splice(0)
      if(mode==='noWorkspace') f.callbacks.workspaceId=()=>undefined
      if(mode==='differentWorkspace') f.callbacks.workspaceId=()=> 'replacement'
      if(mode==='member') f.spaces[0].sessionIds=[]
      if(mode==='redirected') f.registry.environments.mainDirectory=()=>process.cwd()
      if(mode==='moved') f.working.get=()=>process.cwd()
      if(mode==='unbound'||mode==='cancelled') f.schedule.history=async({id})=>{
        if(mode==='unbound') f.callbacks.identify=()=>undefined
        else f.abort.abort()
        return {id,records:[f.record]}
      }
      await f.insert()
      assert(!existsSync(directory),mode)
      assert.equal(f.calls.length,0,mode)
      assert.deepEqual(f.nextTurn,[reminder()],mode)
      assert.deepEqual(await f.step(),{kind:'enter',messages:[reminder()]},mode)
      f.dispose()
    }
    const f=fixture()
    await f.insert()
    assert(existsSync(directory))
    assert.equal(f.calls.length,1)
    const step=await f.step()
    assert.equal(step.kind,'enter')
    assert.equal(step.messages.length,2)
  } finally { mkdirSync(directory,{recursive:true}) }
})

test('pre-step checks actual host, directory and original workspace again before attaching context',async()=>{
  for(const mode of ['remote','redirect','agent','samePath','lostBinding','readFailure']){
    const f=fixture()
    await f.insert()
    assert.equal(f.calls.length,1)
    if(mode==='remote') f.working.host=()=>({id:'remote',cwd:directory})
    if(mode==='redirect') f.registry.environments.mainDirectory=()=>process.cwd()
    if(mode==='agent') f.working.get=()=>process.cwd()
    if(mode==='samePath') {
      f.spaces[0].id='replacement'
      f.task.target.create!.workspaceId='replacement'
    }
    if(mode==='lostBinding') f.callbacks.workspaceId=()=>undefined
    if(mode==='readFailure') f.working.get=()=>{throw new Error('missing service')}
    assert.equal((await f.step()).kind,'reject',mode)
    assert.equal(f.errors.length,1)
  }
})

test('reserves maintenance synchronously, waits for a late receipt, and appends context once after other hooks', async () => {
  const f = fixture()
  const saved = f.task.lastDelivery
  f.task.scheduledAt = planned
  f.task.lastDelivery = undefined
  let polls = 0
  f.schedule.history = async ({ id }) => {
    if (++polls === 1) return { id, records: [] }
    f.task.scheduledAt = nextDay
    f.task.lastDelivery = saved
    return { id, records: [f.record] }
  }
  const maintenance = f.insert()
  assert.ok(maintenance)
  assert.equal(f.calls.length, 0)
  await maintenance
  assert.deepEqual(f.calls, [{
    taskId: 'task', slotId: 'morning', messageId: 'wake', sessionId: 'editor', scheduledAt: planned, manual: false,
  }])
  const context = { ...other, source: { kind: 'runtime-context' } }
  const result = await f.step(f.nextTurn, model, { kind: 'enter', messages: [...f.nextTurn, context] })
  assert.equal(result.kind, 'enter')
  assert.deepEqual(result.messages.slice(0, 2), [reminder(), context])
  assert.equal(result.messages.at(-1)?.content[0].text, instructions.prompt)
  assert.equal(result.messages.at(-1)?.source.kind, 'briefroom-context')
  assert.deepEqual(await f.step(), { kind: 'enter', messages: [reminder()] })
  assert.deepEqual(f.errors, [])
  f.dispose()
  assert.equal(f.events.size, 0)
})

test('only the current prompt in task, receipt and inbox can start a scheduled edition',async()=>{
  const formats=[alternatePrompt,schedulePrompt('morning')]
  assert.notEqual(formats[0],formats[1])
  for(const task of formats) for(const receipt of formats) for(const prompt of formats) {
    const f=fixture()
    const input=reminder(planned,'task',prompt)
    f.task.prompt=task
    f.record.prompt=receipt
    await f.insert(input)
    const valid=task===schedulePrompt('morning') && task===receipt && task===prompt
    assert.equal(f.calls.length,valid?1:0)
    assert.deepEqual(f.nextTurn,[input])
    const step=await f.step()
    assert.equal(step.kind,'enter')
    assert.equal(step.messages.length,valid?2:1)
    if(valid) assert.equal(step.messages[1].source.kind,'briefroom-context')
    assert.deepEqual(await f.step(),{kind:'enter',messages:[input]})
  }
})

test('cannot switch prompt versions while claiming or entering a scheduled turn',async()=>{
  for(const change of ['task','receipt','inbox','all','decision']){
    const f=fixture()
    await f.insert()
    const alternate=reminder(planned,'task',alternatePrompt)
    if(change==='task'||change==='all') f.task.prompt=alternatePrompt
    if(change==='receipt'||change==='all') f.record.prompt=alternatePrompt
    if(change==='inbox'||change==='all') f.nextTurn[0].content=alternate.content
    const decision:Decision={kind:'enter',messages:change==='decision'?[alternate]:f.nextTurn}
    assert.equal((await f.step(f.nextTurn,model,decision)).kind,'reject',change)
    assert.equal(f.errors.length,1)
  }
  const f=fixture()
  f.schedule.history=async({id})=>{
    f.task.prompt=alternatePrompt
    return {id,records:[f.record]}
  }
  await f.insert()
  assert.equal(f.calls.length,0)
})

test('recognizes a paused run-now and a delayed weekly delivery recovered from an older history page', async () => {
  const manual = fixture('2026-12-28T00:01:32.004Z')
  manual.task.status = 'paused'
  await manual.insert()
  assert.equal(manual.calls[0].manual, true)
  const delayed = fixture()
  Object.assign(delayed.task, { kind: 'weekly', weekdays: [1], lastDelivery: { ...delayed.record, messageId: 'new' } })
  delayed.schedule.history = async ({ id, before }) => before
    ? { id, records: [delayed.record] }
    : { id, records: [{ ...delayed.record, messageId: 'new' }], nextBefore: 'new' }
  await delayed.insert()
  assert.equal(delayed.calls[0].manual, false)
  assert.equal((await delayed.step()).kind, 'enter')
})

test('a live run-now leaves the next occurrence in place even at the precise rule clock time', async () => {
  const f = fixture()
  const last = f.task.lastDelivery
  f.task.lastDelivery = undefined
  f.schedule.history = async ({ id }) => {
    f.task.lastDelivery = last
    return { id, records: [f.record] }
  }
  await f.insert()
  assert.equal(f.calls[0].manual, true)
})

test('cancelling an outstanding history read releases maintenance without giving a late result ownership', async () => {
  const f = fixture()
  let resume!: () => void
  f.schedule.history = async ({ id }) => {
    f.abort.abort()
    await new Promise<void>(resolve => { resume = resolve })
    return { id, records: [f.record] }
  }
  await f.insert()
  resume()
  await Promise.resolve()
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.nextTurn, [reminder()])
  assert.equal(f.errors.length, 1)
})

test('ignores user copies, unbound tasks, changed prompts, notices, batches and source input', async () => {
  const text = reminder().content[0].text
  const wrap = (value: string) => ({ ...reminder(), content: [{ type: 'text', text: value }] })
  for (const message of [
    other, reminder(planned, 'copy'), reminder(planned, 'task', schedulePrompt('evening')),
    reminder('invalid'), wrap(text.replace('REMINDER', 'CHANGED')), wrap(text.replace('REMINDER', 'REMINDER BATCH')),
    wrap(text + '\nsource_input_json: "another observation"'), wrap('prefix\n' + text), wrap(text.replace('from the user', 'v2')),
  ]) {
    const f = fixture()
    assert.equal(f.insert(message), undefined)
    assert.deepEqual(await f.step(), { kind: 'enter', messages: [message] })
    assert.deepEqual(f.errors, [])
  }
})

test('a matching reminder alone cannot authorize a task or consume a foreign input', async () => {
  type Fixture = ReturnType<typeof fixture>
  for (const change of [
    (f: Fixture) => { f.record.targetSessionId = 'elsewhere' },
    (f: Fixture) => { f.record.scheduledAt = nextDay },
    (f: Fixture) => { f.record.prompt = 'copied' },
    (f: Fixture) => { f.spaces[0].sessionIds = [] },
    (f: Fixture) => { f.task.target.kind = 'session' },
    (f: Fixture) => { f.task.target.create!.agentPreset = 'ptc' },
    (f: Fixture) => { f.agent.session.header.agentPreset = 'ptc' },
    (f: Fixture) => { f.task.prompt = 'changed' },
    (f: Fixture) => { f.agent.runMaintenance = () => { throw new Error('busy') } },
  ]) {
    const f = fixture()
    change(f)
    await f.insert()
    assert.deepEqual(f.calls, [])
    assert.deepEqual(f.nextTurn, [reminder()])
    assert.equal(f.errors.length, 1)
  }
})

test('retracts only a verified delivery on duplicate, invalid configuration, cancellation or unrelated input', async () => {
  for (const mode of ['duplicate', 'invalid', 'cancelled', 'mixed']) {
    const f = fixture()
    f.callbacks.accept = async () => {
      if (mode === 'duplicate') return
      if (mode === 'invalid') throw new Error('模型不可用')
      if (mode === 'cancelled') f.abort.abort()
      if (mode === 'mixed') f.nextTurn.push(other)
      return instructions
    }
    await f.insert()
    assert.deepEqual(f.nextTurn, mode === 'mixed' ? [other] : [])
    assert.equal(f.errors.length, mode === 'duplicate' ? 0 : 1)
    if (mode === 'invalid') assert.match(f.errors[0], /模型不可用/)
  }
})

test('rechecks the task, receipt, workspace and complete native model selection before first step', async () => {
  for (const mode of ['slot', 'task', 'receipt', 'workspace', 'preset', 'provider', 'model', 'reasoningEffort', 'blocked']) {
    const f = fixture()
    await f.insert()
    const selection = { ...model }
    if (mode === 'slot') f.callbacks.identify = () => undefined
    if (mode === 'task') f.task.target.create!.workspaceId = 'foreign'
    if (mode === 'receipt') f.schedule.history = async ({ id }) => ({ id, records: [] })
    if (mode === 'workspace') f.spaces.pop()
    if (mode === 'preset') f.presets.presetForSession = () => 'ptc'
    if (mode === 'provider' || mode === 'model' || mode === 'reasoningEffort') selection[mode] = 'changed'
    assert.equal((await f.step(f.nextTurn, selection, mode === 'blocked' ? { kind: 'reject' } : undefined)).kind, 'reject', mode)
    assert.equal(f.errors.length, 1, mode)
  }
})

test('a late mixed claim keeps the unrelated input and gets no editor context', async () => {
  const f = fixture()
  await f.insert()
  assert.deepEqual(await f.step([other, reminder()]), { kind: 'enter', messages: [other] })
  assert.equal(f.errors.length, 1)
})

test('if maintenance is busy, the first step blocks only a confirmed task, never a copy', async () => {
  for (const verified of [true, false]) {
    const f = fixture()
    if (!verified) f.record.targetSessionId = 'other'
    f.agent.runMaintenance = () => { throw new Error('already has active work') }
    f.insert()
    assert.equal((await f.step()).kind, verified ? 'reject' : 'enter')
    assert.deepEqual(f.calls, [])
    assert.match(f.errors[0], /占用/)
  }
})

test('a native takeover withdraws the queued delivery before it can replace another editor',async()=>{
  for(const queue of ['nextStep','nextTurn'] as const) {
    const f=fixture()
    const message={...reminder(),id:'reader',source:{kind:'user'}}
    f.callbacks.accept=async(_,signal)=>{
      assert.equal(signal.aborted,false)
      f[queue].push(message)
      f.events.get('agent/inbox/inserted')!({agent:f.agent,message})
      assert.equal(signal.aborted,true)
      return undefined
    }
    await f.insert()
    assert.deepEqual([...f.nextTurn,...f.nextStep],[message])
    assert.deepEqual(f.errors,[])
    f.dispose()
  }
})

test('a native discard aborts setup while a delivery is waiting to run', async () => {
  const f = fixture()
  f.callbacks.accept = async (_, signal) => {
    f.nextTurn.shift()
    f.events.get('agent/inbox/discarded')!({ agent: f.agent, message: reminder() })
    assert.equal(signal.aborted, true)
    return undefined
  }
  await f.insert()
  assert.deepEqual(f.nextTurn, [])
  assert.deepEqual(f.errors, [])
  assert.equal(f.events.has('agent/inbox/discarded'), false)
})

test('duplicates are retracted and a busy gate only blocks the verified original',async()=>{
  const duplicate=fixture()
  duplicate.callbacks.accept=async()=>undefined
  await duplicate.insert()
  assert.deepEqual(duplicate.nextTurn,[])
  assert.deepEqual(duplicate.errors,[])
  for(const mode of ['original','receipt','task','queued','unbound']){
    const f=fixture()
    f.agent.runMaintenance=()=>{throw new Error('busy')}
    f.insert()
    if(mode==='receipt') f.record.prompt=alternatePrompt
    if(mode==='task') f.task.prompt=alternatePrompt
    if(mode==='queued') f.nextTurn[0]=reminder(planned,'task',alternatePrompt)
    if(mode==='unbound') f.callbacks.identify=()=>undefined
    assert.equal((await f.step()).kind,mode==='original'?'reject':'enter')
    assert.deepEqual(f.calls,[])
  }
})
