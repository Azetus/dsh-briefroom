import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { EditionEnvironment } from '../shared.ts'
import { matchesSchedule, schedulePrompt, type ScheduleEntry } from './schedule-bridge.ts'
import { workDirectory } from './sessions.ts'

export interface Delivery {
  taskId: string
  slotId: string
  scheduledAt: string
  sessionId: string
  messageId: string
  manual: boolean
}
interface Instructions { prompt: string; environment: EditionEnvironment }
export interface ScheduleCallbacks {
  identify(taskId: string): string | undefined
  accept(delivery: Delivery, signal: AbortSignal): Promise<Instructions | undefined>
  fail(delivery: Delivery, reason: string): void
  isCurrent?(delivery:Delivery): boolean
}
interface Message {
  id: string
  role: string
  source: { kind: string }
  content: readonly { type: string; text?: string }[]
}
interface Agent {
  id: string
  session: { header: { agentPreset?: string; origin?: string } }
  inbox: { nextTurn: readonly Message[]; nextStep: readonly Message[]; remove(id: string): boolean }
  runMaintenance(job: (signal: AbortSignal) => Promise<void>): Promise<void>
}
type Decision = { kind: 'enter'; messages: Message[] } | { kind: 'reject' }
interface Step {
  agent: Agent
  messages: Message[]
  modelSelection: { provider: string; model: string; reasoningEffort?: string }
  signal: AbortSignal
}
type RecordEntry = NonNullable<ScheduleEntry['lastDelivery']> & { prompt?: string }
interface Schedule {
  view(input: { id: string }): Promise<ScheduleEntry | { code: string }>
  history(input: { id: string; limit: number; before?: string }): Promise<
    { id: string; records: RecordEntry[]; nextBefore?: string } | { code: string }>
}
interface Host {
  get(service: 'schedule'): Schedule | undefined
  get(service: 'agentPresets'): { presetForSession(session: Agent['session']): string | null } | undefined
  workspaceRegistry: {
    findByMainDirectory(path: string): Promise<readonly { id: string; sessionIds: readonly string[] }[]>
    archivedSessionIds: readonly string[]
  }
  on(event: 'agent/inbox/inserted' | 'agent/inbox/discarded', fn: (event: { agent: Agent; message: Message }) => void): () => void
  on(event: 'agent/pre-step', fn: (step: Step, next: () => Promise<Decision>) => Promise<Decision>): () => void
}

// DSH 0.4.0-rc.1 renderReminderFraming. Changes, batches and source observations
// are also schedule messages. Never recognize a reminder embedded in other text.
function candidate(agent: Agent, message: Message, identify: ScheduleCallbacks['identify']): Delivery | undefined {
  if (message.source.kind !== 'schedule' || message.role !== 'user' || message.content.length !== 1) return
  const block = message.content[0]
  if (block.type !== 'text' || !block.text) return
  const lines = block.text.split('\n')
  if (lines.length !== 5 || lines[0] !== '[SCHEDULE REMINDER]' || lines[1] !== 'This is a scheduled message from the user') return
  let taskId: unknown
  try { taskId = JSON.parse(lines[2].slice('schedule_id_json: '.length)) } catch { return }
  if (typeof taskId !== 'string' || lines[2] !== 'schedule_id_json: ' + JSON.stringify(taskId)) return
  const slotId = identify(taskId)
  if (!slotId || lines[4] !== 'reminder_prompt_json: ' + JSON.stringify(schedulePrompt(slotId))) return
  const scheduledAt = lines[3].slice('occurrence_at: '.length)
  if (lines[3] !== 'occurrence_at: ' + scheduledAt || new Date(scheduledAt).toJSON() !== scheduledAt) return
  return { taskId, slotId, scheduledAt, sessionId: agent.id, messageId: message.id, manual: false }
}

// runNow uses exactly the same wire format and receipt as a timer, but leaves
// the next occurrence unchanged. For a restored inbox only the rule survives.
function manualReplay(task: ScheduleEntry, scheduledAt: string): boolean {
  const local = new Intl.DateTimeFormat('en-GB', {
    timeZone: task.timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
    second: '2-digit', fractionalSecondDigits: 3, weekday: 'short',
  }).formatToParts(new Date(scheduledAt))
  const part = (key: string) => local.find(p => p.type === key)?.value ?? ''
  const time = [part('hour'), part('minute'), part('second')].join(':') + '.' + part('fractionalSecond')
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(part('weekday')) + 1
  return time !== task.time || (task.kind === 'weekly' && !task.weekdays?.includes(weekday))
}

async function verifyTarget(host: Host, agent: Agent, d: Delivery, schedule: Schedule) {
  const task = await schedule.view({ id: d.taskId })
  const registry = host.workspaceRegistry
  const spaces = await registry.findByMainDirectory(workDirectory())
  const header = agent.session.header
  const current = host.get('agentPresets')?.presetForSession(agent.session) ?? header.agentPreset
  if ('code' in task || task.id !== d.taskId || header.origin === 'subagent' || header.agentPreset !== 'standard'
      || current !== 'standard'
      || registry.archivedSessionIds.includes(agent.id)
      || !spaces.some(space => space.sessionIds.includes(agent.id) && matchesSchedule(task, d.slotId, space.id))) {
    throw new Error('原生任务、工作区或 standard 预设已变更，无法确认定时采编目标。')
  }
  return task
}

async function receipt(schedule: Schedule, d: Delivery, signal: AbortSignal) {
  let before: string | undefined
  do {
    signal.throwIfAborted()
    const page = await schedule.history({ id: d.taskId, limit: 100, before })
    if ('code' in page || page.id !== d.taskId) throw new Error('找不到原生任务的投递记录。')
    const record = page.records.find(item => item.messageId === d.messageId)
    if (record) {
      if (record.targetSessionId !== d.sessionId || record.scheduledAt !== d.scheduledAt
          || record.prompt !== schedulePrompt(d.slotId)) throw new Error('原生任务的投递回执与简报提醒不符。')
      return true
    }
    before = page.nextBefore
  } while (before)
  return false
}

// Bound even an unresponsive Host read. An expired read cannot call accept,
// modify the inbox, or keep trying further pages after it eventually resolves.
async function confirm(schedule: Schedule, d: Delivery, signal: AbortSignal, wait: boolean) {
  const done = new AbortController()
  const limit = AbortSignal.any([signal, done.signal])
  const check = async () => {
    while (!await receipt(schedule, d, limit)) {
      if (!wait) throw new Error('原生任务投递回执已失效。')
      await sleep(50, undefined, { signal: limit })
    }
  }
  const timeout = sleep(5000, undefined, { signal: limit }).then(() => {
    throw new Error('未能在 5 秒内确认原生任务的投递回执。')
  })
  try { await Promise.race([check(), timeout]) }
  finally { done.abort() }
}

function reason(error: unknown) {
  return error instanceof Error ? error.message : '未能确认简报投递，请检查 DSH 原生任务。'
}

function block(decision: Decision, messages: Message[], id: string): Decision {
  // A rejection discards the entire claim. Preserve unrelated inputs.
  if (messages.length > 1 && decision.kind === 'enter') {
    return { ...decision, messages: decision.messages.filter(input => input.id !== id) }
  }
  return { kind: 'reject' }
}

export function registerScheduleGate(ctx: Context, callbacks: ScheduleCallbacks): () => void {
  const host = ctx as unknown as Host
  const lifetime = new AbortController()
  const prepared = new WeakMap<Agent, { delivery: Delivery; instructions?: Instructions }>()

  const inserted = host.on('agent/inbox/inserted', ({ agent, message }) => {
    const d = candidate(agent, message, callbacks.identify)
    if (!d) return
    const occupied = () => {
      prepared.set(agent, { delivery: d })
      callbacks.fail(d, '无法在模型启动前占用定时采编会话，请检查 DSH 中的原生任务。')
    }
    try {
      // followup wakes the driver immediately after the insertion event.
      // Reserving maintenance MUST precede even the first asynchronous lookup.
      void agent.runMaintenance(async maintenance => {
        const removed = new AbortController()
        const off = host.on('agent/inbox/discarded', event => {
          if (event.agent === agent && event.message.id === d.messageId) removed.abort()
        })
        const signal = AbortSignal.any([maintenance, lifetime.signal, removed.signal])
        const queued = () => agent.inbox.nextTurn.find(input => input.id === d.messageId
          && input.source.kind === 'schedule' && input.content.length === 1 && input.content[0].text === message.content[0].text)
        const retract = () => { if (queued()) agent.inbox.remove(d.messageId) }
        let verified = false
        try {
          const schedule = host.get('schedule')
          if (!schedule) throw new Error('DSH 定时服务不可用。')
          const before = await verifyTarget(host, agent, d, schedule)
          // The scheduler commits only after the Session flush. Waiting here
          // is safe for a new target: its transaction never waits for idle.
          await confirm(schedule, d, signal, true)
          verified = true
          const after = await verifyTarget(host, agent, d, schedule)
          d.manual = before.lastDelivery?.messageId === d.messageId || after.lastDelivery?.messageId !== d.messageId
            ? manualReplay(after, d.scheduledAt) : before.scheduledAt === after.scheduledAt
          const check = () => {
            signal.throwIfAborted()
            if (callbacks.identify(d.taskId) !== d.slotId || !queued()) throw new Error('简报投递已取消或时段已解绑。')
            if (agent.inbox.nextTurn.length !== 1 || agent.inbox.nextStep.length) throw new Error('定时采编会话收到其他输入，已停止本次采编。')
          }
          check()
          const instructions = await callbacks.accept(d, signal)
          if (!instructions) return retract()
          check()
          prepared.set(agent, { delivery: d, instructions })
        } catch (error) {
          if (verified) retract()
          callbacks.fail(d, reason(error))
        } finally { off() }
      }).catch(occupied)
    } catch {
      occupied()
    }
  })

  const preStep = host.on('agent/pre-step', async ({ agent, messages, modelSelection, signal }, next) => {
    const pending = prepared.get(agent)
    if (!pending) return next()
    const { delivery: d, instructions } = pending
    const message = messages.find(input => input.id === d.messageId && input.source.kind === 'schedule')
    if (!message) return next()
    prepared.delete(agent)
    // If maintenance was refused, only block a confirmed Briefroom delivery.
    // An unverified copy still belongs to the ordinary DSH driver.
    if (!instructions) {
      const schedule = host.get('schedule')
      if (!schedule) return next()
      try {
        await verifyTarget(host, agent, d, schedule)
        await confirm(schedule, d, signal, true)
      } catch { return next() }
      return block(await next(), messages, d.messageId)
    }
    const { environment, prompt } = instructions
    let decision: Decision
    try { decision = await next() }
    catch (error) { callbacks.fail(d, reason(error)); throw error }
    try {
      if (decision.kind !== 'enter') throw new Error('DSH 阻止了定时采编首步。')
      const schedule = host.get('schedule')
      if (!schedule) throw new Error('DSH 定时服务不可用。')
      await confirm(schedule, d, signal, false)
      await verifyTarget(host, agent, d, schedule)
      signal.throwIfAborted()
      lifetime.signal.throwIfAborted()
      const source = candidate(agent, message, callbacks.identify)
      if (callbacks.isCurrent && !callbacks.isCurrent(d)) throw new Error('定时采编已失效。')
      const kept = decision.messages.find(input => input.id === d.messageId && input.source.kind === 'schedule')
      if (source?.taskId !== d.taskId || source.slotId !== d.slotId || source.scheduledAt !== d.scheduledAt
          || messages.length !== 1 || kept?.content.length !== 1 || kept.content[0].text !== message.content[0].text) {
        throw new Error('定时采编首步输入已变更。')
      }
      if (modelSelection.provider !== environment.provider || modelSelection.model !== environment.model
          || modelSelection.reasoningEffort !== environment.effort) throw new Error('首步模型或思考强度与本期采编设置不符。')
      const context = { role: 'user', id: randomUUID(), content: [{ type: 'text', text: prompt }], source: { kind: 'briefroom-context' } }
      return { ...decision, messages: [...decision.messages, context] }
    } catch (error) {
      callbacks.fail(d, reason(error))
      return block(decision, messages, d.messageId)
    }
  })
  return () => { lifetime.abort(); inserted(); preStep() }
}
