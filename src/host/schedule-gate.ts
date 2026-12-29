import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { EditionEnvironment } from '../shared.ts'
import { matchesSchedule, schedulePrompts, type ScheduleEntry } from './schedule-bridge.ts'
import { verifyLiveDirectory, type WorkspaceRegistry } from './work-directory.ts'

export interface Delivery {
  taskId: string
  slotId: string
  scheduledAt: string
  sessionId: string
  messageId: string
  manual: boolean
}
interface Reminder { delivery: Delivery; taskPrompt: string; text: string }
interface Instructions { prompt: string; environment: EditionEnvironment }
export interface ScheduleCallbacks {
  identify(taskId: string): string | undefined
  workspaceId?(taskId: string): string | undefined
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
  workspaceRegistry: WorkspaceRegistry
  on(event: 'agent/inbox/inserted' | 'agent/inbox/discarded', fn: (event: { agent: Agent; message: Message }) => void): () => void
  on(event: 'agent/pre-step', fn: (step: Step, next: () => Promise<Decision>) => Promise<Decision>): () => void
}

// DSH 0.4.0-rc.1 renderReminderFraming. Changes, batches and source observations
// are also schedule messages. Never recognize a reminder embedded in other text.
function candidate(agent: Agent, message: Message, identify: ScheduleCallbacks['identify']): Reminder | undefined {
  if (message.source.kind !== 'schedule' || message.role !== 'user' || message.content.length !== 1) return
  const block = message.content[0]
  if (block.type !== 'text' || !block.text) return
  const lines = block.text.split('\n')
  if (lines.length !== 5 || lines[0] !== '[SCHEDULE REMINDER]' || lines[1] !== 'This is a scheduled message from the user') return
  let taskId: unknown
  try { taskId = JSON.parse(lines[2].slice('schedule_id_json: '.length)) } catch { return }
  if (typeof taskId !== 'string' || lines[2] !== 'schedule_id_json: ' + JSON.stringify(taskId)) return
  const slotId = identify(taskId)
  if (!slotId) return
  const taskPrompt=schedulePrompts(slotId).find(value=>lines[4]==='reminder_prompt_json: '+JSON.stringify(value))
  if (!taskPrompt) return
  const scheduledAt = lines[3].slice('occurrence_at: '.length)
  if (lines[3] !== 'occurrence_at: ' + scheduledAt || new Date(scheduledAt).toJSON() !== scheduledAt) return
  const delivery={ taskId, slotId, scheduledAt, sessionId: agent.id, messageId: message.id, manual: false }
  return {delivery,taskPrompt,text:block.text}
}

// Pin the exact original frame across async reads, even for legacy tasks.
function sameReminder(message: Message, reminder: Reminder) {
  return message.id===reminder.delivery.messageId && message.source.kind==='schedule'
    && message.role==='user' && message.content.length===1 && message.content[0].type==='text'
    && message.content[0].text===reminder.text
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

async function verifyTarget(host: Host, agent: Agent, {delivery:d,taskPrompt}: Reminder, schedule: Schedule,
  callbacks:ScheduleCallbacks, mode:'pending'|'repair'|'verify', signal:AbortSignal) {
  const task = await schedule.view({ id: d.taskId })
  signal.throwIfAborted()
  const registry = host.workspaceRegistry
  const id='code' in task ? undefined : task.target.create?.workspaceId
  const workspaceId=()=>callbacks.workspaceId?.(d.taskId) ?? id
  const header = agent.session.header
  const changed = '原生任务、工作区或 standard 预设已变更，无法确认定时采编目标。'
  const valid=()=>id && workspaceId()===id && callbacks.identify(d.taskId)===d.slotId
    && header.origin!=='subagent' && header.agentPreset==='standard'
    && (host.get('agentPresets')?.presetForSession(agent.session) ?? header.agentPreset)==='standard'
    && !registry.archivedSessionIds.includes(agent.id) && registry.get(id)?.sessionIds.includes(agent.id)
  if (!id || 'code' in task || task.id!==d.taskId || task.prompt!==taskPrompt
      || !matchesSchedule(task,d.slotId,id) || !valid()) throw new Error(changed)
  // Do not touch the filesystem before the reminder has its matching receipt.
  if (mode!=='pending') {
    await verifyLiveDirectory(host,agent,id,mode==='repair')
    signal.throwIfAborted()
    if (!valid()) throw new Error(changed)
  }
  return task
}

async function receipt(schedule: Schedule, {delivery:d,taskPrompt}: Reminder, signal: AbortSignal) {
  let before: string | undefined
  do {
    signal.throwIfAborted()
    const page = await schedule.history({ id: d.taskId, limit: 100, before })
    if ('code' in page || page.id !== d.taskId) throw new Error('找不到原生任务的投递记录。')
    const record = page.records.find(item => item.messageId === d.messageId)
    if (record) {
      if (record.targetSessionId !== d.sessionId || record.scheduledAt !== d.scheduledAt
          || record.prompt !== taskPrompt) throw new Error('原生任务的投递回执与简报提醒不符。')
      return true
    }
    before = page.nextBefore
  } while (before)
  return false
}

// Bound even an unresponsive Host read. An expired read cannot call accept,
// modify the inbox, or keep trying further pages after it eventually resolves.
async function confirm(schedule: Schedule, reminder: Reminder, signal: AbortSignal, wait: boolean) {
  const done = new AbortController()
  const limit = AbortSignal.any([signal, done.signal])
  const check = async () => {
    while (!await receipt(schedule, reminder, limit)) {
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
  const prepared = new WeakMap<Agent, { reminder: Reminder; instructions?: Instructions }>()
  const waiting = new WeakMap<Agent, AbortController>()

  const inserted = host.on('agent/inbox/inserted', ({ agent, message }) => {
    // Maintenance delays the wake but still permits native input. Withdraw
    // a mixed inbox before it can displace the preceding scheduled editor.
    waiting.get(agent)?.abort()
    const reminder = candidate(agent, message, callbacks.identify)
    if (!reminder) return
    const d=reminder.delivery
    const occupied = () => {
      prepared.set(agent, { reminder })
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
        const queued = () => agent.inbox.nextTurn.some(input=>sameReminder(input,reminder))
        const retract = () => { if (queued()) agent.inbox.remove(d.messageId) }
        let verified = false
        try {
          const schedule = host.get('schedule')
          if (!schedule) throw new Error('DSH 定时服务不可用。')
          const before = await verifyTarget(host, agent, reminder, schedule, callbacks, 'pending',signal)
          // The scheduler commits only after the Session flush. Waiting here
          // is safe for a new target: its transaction never waits for idle.
          await confirm(schedule, reminder, signal, true)
          signal.throwIfAborted()
          if (!queued()) throw new Error('简报投递已取消或时段已解绑。')
          const after = await verifyTarget(host, agent, reminder, schedule, callbacks, 'repair',signal)
          verified = true
          d.manual = before.lastDelivery?.messageId === d.messageId || after.lastDelivery?.messageId !== d.messageId
            ? manualReplay(after, d.scheduledAt) : before.scheduledAt === after.scheduledAt
          const check = () => {
            signal.throwIfAborted()
            if (callbacks.identify(d.taskId) !== d.slotId || !queued()) throw new Error('简报投递已取消或时段已解绑。')
            if (agent.inbox.nextTurn.length !== 1 || agent.inbox.nextStep.length) throw new Error('定时采编会话收到其他输入，已停止本次采编。')
          }
          check()
          waiting.set(agent,removed)
          const instructions = await callbacks.accept(d, signal)
          if (!instructions) return retract()
          check()
          prepared.set(agent, { reminder, instructions })
        } catch (error) {
          if (verified) retract()
          callbacks.fail(d, reason(error))
        } finally {
          if(waiting.get(agent)===removed) waiting.delete(agent)
          off()
        }
      }).catch(occupied)
    } catch {
      occupied()
    }
  })

  const preStep = host.on('agent/pre-step', async ({ agent, messages, modelSelection, signal }, next) => {
    const pending = prepared.get(agent)
    if (!pending) return next()
    const { reminder, instructions } = pending
    const d=reminder.delivery
    const message = messages.find(input => input.id === d.messageId && input.source.kind === 'schedule')
    if (!message) return next()
    prepared.delete(agent)
    // If maintenance was refused, only block a confirmed Briefroom delivery.
    // An unverified copy still belongs to the ordinary DSH driver.
    if (!instructions) {
      const schedule = host.get('schedule')
      if (!schedule || !sameReminder(message,reminder) || callbacks.identify(d.taskId)!==d.slotId) return next()
      try {
        await verifyTarget(host, agent, reminder, schedule, callbacks, 'pending',signal)
        await confirm(schedule, reminder, signal, true)
        await verifyTarget(host, agent, reminder, schedule, callbacks, 'verify',signal)
      } catch { return next() }
      const decision=await next()
      if (callbacks.identify(d.taskId)!==d.slotId || !sameReminder(message,reminder)
          || (decision.kind==='enter' && !decision.messages.some(input=>sameReminder(input,reminder)))) return decision
      return block(decision, messages, d.messageId)
    }
    const { environment, prompt } = instructions
    let decision: Decision
    try { decision = await next() }
    catch (error) { callbacks.fail(d, reason(error)); throw error }
    try {
      if (decision.kind !== 'enter') throw new Error('DSH 阻止了定时采编首步。')
      const schedule = host.get('schedule')
      if (!schedule) throw new Error('DSH 定时服务不可用。')
      await confirm(schedule, reminder, signal, false)
      await verifyTarget(host, agent, reminder, schedule, callbacks, 'verify',signal)
      signal.throwIfAborted()
      lifetime.signal.throwIfAborted()
      if (callbacks.isCurrent && !callbacks.isCurrent(d)) throw new Error('定时采编已失效。')
      const kept = decision.messages.filter(input => input.id === d.messageId)
      if (callbacks.identify(d.taskId)!==d.slotId || agent.id!==d.sessionId || messages.length!==1
          || !sameReminder(messages[0],reminder) || kept.length!==1 || !sameReminder(kept[0],reminder)) {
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
