import type { Context } from '@deepseek-ai/cordis'
import type { EditionEnvironment } from '../shared.ts'
import { reviewModel } from './edition-environment.ts'
import type { BriefroomSessions } from './sessions.ts'

export interface ReviewTask {
  sessionId: string
  requestId: string
  environment: EditionEnvironment
  signal: AbortSignal
  prompt(): string | undefined
  claimed(): void
  interrupted(pending: boolean): void
  ended?(): void
}

type Outcome = 'completed' | 'stopped' | 'failed'
export interface ReviewRunner {
  ensure(sessionId: string | undefined, title: string, signal: AbortSignal, provider?: string): Promise<string>
  run(task: ReviewTask): Promise<Outcome>
  onDetached(listener: (id: string) => void): () => void
  sessionAvailable?(sessionId: string, provider?: string): Promise<boolean>
  retire?(sessionId: string, requestId: string): void
}

type Selection = Awaited<ReturnType<typeof reviewModel>>
type Input = { id: string; source: { kind: string; rpcId?: string; principal?: unknown } }
interface Agent {
  id: string
  status: 'idle' | 'running'
  session: { id: string; header: { origin?: string } }
  inbox: { nextTurn: readonly Input[]; nextStep: readonly Input[]; remove(id: string): boolean }
  model: { select(selection: Selection): void; current(): Selection | undefined }
  whenIdle(): Promise<void>
  runMaintenance<T>(job: (signal: AbortSignal) => Promise<T>): Promise<T>
}
type SessionEvent =
  | { type: 'agent-preset/selected'; data: { agentPreset: string } }
  | { type: 'agent/inbox/spliced'; data: { target: string; inserted: Input[] } }
  | { type: 'turn/start'; data: { turn: number } }
  | { type: 'user/message'; data: Input }
  | { type: 'assistant/message'; data: {
    turn: number; interrupted?: boolean; message: { content: { type: string; text?: string }[] }
  } }
  | { type: 'turn/end'; data: { turn: number; reason: { kind: string } } }
type Step = { agent: Agent; turn: number; signal: AbortSignal; modelSelection: Selection }
type Decision = { kind: 'enter' | 'reject' }
type Off = () => void
interface Host {
  agents: { get(id: string): Agent | undefined }
  sessionController: {
    resolveAgent(id: string): Promise<{ agent: Agent } | { error: Error }>
    prompt(request: {
      sessionId: string; requestId: string; mode: 'queue'; content: { type: 'text'; text: string }[]
    }, signal: AbortSignal): Promise<unknown>
    cancel(request: { sessionId: string }): unknown
  }
  on(name: 'workspace/session-archived', fn: (event: { sessionId: string }) => void): Off
  on(name: 'workspace/session-deleted', fn: (event: { sessionIds: string[] }) => void): Off
  on(name: 'session/event', fn: (session: Agent['session'], event: SessionEvent) => void): Off
  on(name: 'agent/created', fn: (event: { agent: Agent; source: string }) => void, options: { global: true }): Off
  on(name: 'agent/disposed' | 'agent/status' | 'agent/inbox/discarded', fn: (event: { agent: Agent }) => void): Off
  on(name: 'agent/inbox/inserted' | 'agent/inbox/claimed', fn: (event: { agent: Agent; message: Input; turn: number }) => void): Off
  on(name: 'agent/pre-step', fn: (step: Step, next: () => Promise<Decision>) => Promise<Decision>): Off
}

// P3 child transcripts were created under a restricted tool policy. Their
// reserved identifiers only deny automatic restoration, never grant access.
const legacyWorker = /^briefroom-memory-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

function matches(message: Input, requestId: string) {
  const { source } = message
  return source.kind === 'user' && source.principal === undefined && source.rpcId === requestId
}

function withdraw(agent: Agent, requestId: string, messageId?: string) {
  const { inbox } = agent
  for (const message of [...inbox.nextTurn, ...inbox.nextStep]) {
    if ((messageId === undefined || message.id === messageId) && matches(message, requestId)) inbox.remove(message.id)
  }
}

function selected(actual: Selection | undefined, wanted: Selection) {
  return actual?.provider === wanted.provider && actual.model === wanted.model &&
    actual.reasoningEffort === wanted.reasoningEffort
}

function busy(agent: Agent) {
  return agent.status !== 'idle' || agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0
}

// A retained queue may outlive its driver after Stop. Never wake it or poll
// whenIdle() in a loop. Wait for the owner to resume or remove the input.
async function waitForReader(host: Host, agent: Agent, signal: AbortSignal) {
  signal.throwIfAborted()
  let resume!: () => void
  const changed = new Promise<void>(resolve => { resume = resolve })
  const notify = (event: { agent: Agent }) => { if (event.agent === agent) resume() }
  const offStatus = host.on('agent/status', notify)
  const offRemove = host.on('agent/inbox/discarded', notify)
  signal.addEventListener('abort', resume, { once: true })
  try {
    if (agent.status === 'idle' && busy(agent)) await changed
    else await Promise.race([changed, agent.whenIdle()])
    signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', resume)
    offStatus()
    offRemove()
  }
}

export class MemorySession implements ReviewRunner {
  private readonly ctx: Context
  private readonly host: Host
  private readonly sessions: BriefroomSessions
  private readonly closing = new AbortController()
  private readonly listeners = new Set<(id: string) => void>()
  private readonly retired = new Map<string, string>()

  constructor(ctx: Context, sessions: BriefroomSessions) {
    this.ctx = ctx
    this.sessions = sessions
    const host = this.host = ctx as unknown as Host
    ctx.effect(() => () => this.closing.abort())
    host.on('workspace/session-archived', ({ sessionId }) => this.detach(sessionId))
    host.on('workspace/session-deleted', ({ sessionIds }) => {
      for (const id of sessionIds) this.detach(id)
    })
    host.on('session/event', (session, event) => {
      if (event.type === 'turn/end') {
        const requestId = this.retired.get(session.id)
        if (requestId) {
          const agent = host.agents.get(session.id)
          if (agent) withdraw(agent, requestId)
          this.retired.delete(session.id)
        }
      }
      if (event.type === 'agent-preset/selected' && event.data.agentPreset !== 'standard') this.detach(session.id)
    })
    // DSH restores an interrupted pre-step claim before announcing the Agent.
    host.on('agent/created', ({ agent, source }) => {
      if (source !== 'startup' && legacyWorker.test(agent.id) && agent.session.header.origin === 'subagent') {
        throw new Error('Briefroom memory review unavailable.')
      }
      const requestId = this.retired.get(agent.id)
      if (requestId) this.retire(agent.id, requestId)
    }, { global: true })
  }

  retire(sessionId: string, requestId: string) {
    const agent = this.host.agents.get(sessionId)
    this.retired.set(sessionId, requestId)
    if (agent) {
      withdraw(agent, requestId)
      if (agent.status === 'idle') this.retired.delete(sessionId)
    }
  }

  async sessionAvailable(sessionId: string, provider?: string) {
    try { return await this.sessions.binding(sessionId, true, provider) === 'ready' }
    catch { return true } // Registry startup failure does not invalidate a binding.
  }

  onDetached(listener: (id: string) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private detach(id: string) {
    for (const notify of this.listeners) notify(id)
  }

  private async valid(id: string, provider: string) {
    if (await this.sessions.binding(id, true, provider) === 'ready') return true
    this.detach(id)
    return false
  }

  async ensure(sessionId: string | undefined, title: string, signal: AbortSignal, provider?: string) {
    const live = AbortSignal.any([signal, this.closing.signal])
    live.throwIfAborted()
    if (sessionId && await this.sessions.binding(sessionId, true, provider, true) === 'ready') {
      live.throwIfAborted()
      return sessionId
    }
    live.throwIfAborted()
    const id = await this.sessions.ensure(undefined, title)
    live.throwIfAborted()
    if (await this.sessions.binding(id) !== 'ready') throw new Error('记忆管理会话不可用。')
    live.throwIfAborted()
    return id
  }

  async run(task: ReviewTask): Promise<Outcome> {
    const { sessionId } = task
    const lost = new AbortController()
    const signal = AbortSignal.any([task.signal, lost.signal, this.closing.signal])
    const off = this.onDetached(id => { if (id === sessionId) lost.abort() })
    let offDispose: Off | undefined
    try {
      signal.throwIfAborted()
      if (!await this.valid(sessionId, task.environment.provider)) return 'stopped'
      signal.throwIfAborted()
      const resolved = await this.host.sessionController.resolveAgent(sessionId)
      if ('error' in resolved) return 'failed'
      const { agent } = resolved
      if (agent.id !== sessionId || this.host.agents.get(sessionId) !== agent) return 'failed'
      offDispose = this.host.on('agent/disposed', event => { if (event.agent === agent) lost.abort() })
      for (;;) {
        await waitForReader(this.host, agent, signal)
        if (this.host.agents.get(sessionId) !== agent) return 'failed'
        if (busy(agent)) continue
        const route = await reviewModel(this.ctx, task.environment, signal)
        signal.throwIfAborted()
        if (!await this.valid(sessionId, task.environment.provider)) return 'stopped'
        signal.throwIfAborted()
        if (this.host.agents.get(sessionId) !== agent) return 'failed'
        if (!busy(agent)) {
          const result = await deliver(this.host, agent, task, route, signal)
          if (result === 'failed' && agent.status !== 'idle') this.retire(sessionId, task.requestId)
          return result
        }
      }
    } catch {
      return signal.aborted ? 'stopped' : 'failed'
    } finally {
      offDispose?.()
      off()
    }
  }
}

// Hold DSH's idle reservation only across prompt admission. Waking messages
// remain queued until this job exits. No permission, tool or team changes.
async function deliver(host: Host, root: Agent, task: ReviewTask, route: Selection, signal: AbortSignal): Promise<Outcome> {
  const { requestId, sessionId } = task
  let messageId: string | undefined
  let openTurn: number | undefined
  let owned: number | undefined
  let committed = false
  let recorded = false
  let hasReader = false
  let steering = false
  let turnSignal: AbortSignal | undefined
  let grace: ReturnType<typeof setTimeout> | undefined
  let revoked = false
  let closed = false
  let finish!: (outcome: Outcome) => void
  const done = new Promise<Outcome>(resolve => { finish = resolve })
  const revoke = () => {
    if (revoked || owned === undefined) return
    revoked = true
    task.ended?.()
    // Native cancellation may be acknowledged while a tool remains stuck.
    // Release the manager without claiming a successful stop or retrying.
    if (!closed) grace = setTimeout(() => end('failed'), 5000)
  }
  const end = (outcome: Outcome) => {
    if (closed) return
    closed = true
    finish(outcome)
    revoke()
  }
  const abort = () => {
    if (closed) return
    revoke()
    if (owned === undefined || owned !== openTurn || hasReader || host.agents.get(sessionId) !== root) {
      end('stopped')
      // The maintenance callback may have returned, but DSH need not have
      // released its reservation yet. Retract our queued item before wake.
      if (owned === undefined && messageId) withdraw(root, requestId, messageId)
      return
    }
    // cancel() acknowledges the request, not the end. DSH may still return
    // an unopened claim to nextTurn before emitting turn/end.
    try { host.sessionController.cancel({ sessionId }) }
    catch { end('failed') }
  }
  const offs = [
    host.on('agent/inbox/inserted', ({ agent, message }) => {
      if (agent === root && !messageId && matches(message, requestId)) messageId = message.id
    }),
    host.on('agent/inbox/discarded', ({ agent }) => {
      if (agent === root && steering && !closed && !revoked && !root.inbox.nextStep.length) {
        steering = false
        task.interrupted(false)
      }
    }),
    host.on('agent/inbox/claimed', ({ agent, message, turn }) => {
      if (closed || revoked || agent !== root || turn !== openTurn) return
      if (owned === undefined && message.id === messageId && matches(message, requestId)) {
        // A next-step input can be claimed before the waking next-turn
        // message in the same batch. Never take ownership of that turn.
        if (hasReader) return end('failed')
        owned = turn
        task.claimed()
      } else {
        hasReader = true
        if (turn !== owned) return
        // An owner can steer this review. Other sources may continue their
        // own conversation but cannot inherit the automatic review grant.
        const { kind, principal, rpcId } = message.source
        if (kind !== 'user' || principal !== undefined || !rpcId || rpcId === requestId) return end('stopped')
        steering = root.inbox.nextStep.length > 0
        task.interrupted(steering)
      }
    }),
    host.on('session/event', (session, event) => {
      if (closed || session !== root.session) return
      if (event.type === 'turn/start') {
        if (owned !== undefined) return end('failed')
        openTurn = event.data.turn
        return
      }
      if (owned === undefined || openTurn !== owned) return
      if (!revoked && event.type === 'agent/inbox/spliced' && event.data.target === 'next-step' && event.data.inserted.length) {
        steering = true
        task.interrupted(true)
      } else if (event.type === 'user/message' && event.data.id === messageId && matches(event.data, requestId)) {
        committed = true
      } else if (event.type === 'assistant/message' && event.data.turn === owned) {
        const blocks = event.data.message.content
        recorded = committed && !event.data.interrupted && !blocks.some(block => block.type === 'tool-call') &&
          blocks.some(block => block.type === 'text' && block.text?.trim())
      } else if (event.type === 'turn/end' && event.data.turn === owned) {
        openTurn = undefined
        const reason = event.data.reason.kind
        end(revoked || reason === 'aborted' ? 'stopped' : reason === 'completed' && recorded ? 'completed' : 'failed')
      }
    }),
    host.on('agent/pre-step', async (step, next) => {
      if (closed || step.agent !== root || owned !== step.turn) return next()
      if (!selected(step.modelSelection, route)) {
        end('failed')
        return hasReader ? next() : { kind: 'reject' }
      }
      if (!turnSignal) {
        turnSignal = step.signal
        if (turnSignal.aborted) revoke()
        else turnSignal.addEventListener('abort', revoke, { once: true })
      }
      return next()
    }),
  ]
  signal.addEventListener('abort', abort, { once: true })
  try {
    signal.throwIfAborted()
    await root.runMaintenance(async maintenance => {
      const sending = AbortSignal.any([signal, maintenance])
      sending.throwIfAborted()
      const text = task.prompt()
      if (!text) return end('completed')
      try {
        await host.sessionController.prompt({
          sessionId, requestId, mode: 'queue', content: [{ type: 'text', text }],
        }, sending)
        if (sending.aborted) return end('stopped')
        // DSH also acknowledges old requests without creating a message.
        // Never transfer a claim to that history, or jump ahead of a user.
        if (!messageId || root.inbox.nextTurn[0]?.id !== messageId || root.inbox.nextStep.length ||
            host.agents.get(sessionId) !== root) return end('failed')
        root.model.select(route)
        if (!selected(root.model.current(), route)) end('failed')
      } catch {
        end(sending.aborted ? 'stopped' : 'failed')
      } finally {
        if (closed && messageId) withdraw(root, requestId, messageId)
      }
    })
    return await Promise.race([done, root.whenIdle().then((): Outcome => revoked ? 'stopped' : 'failed')])
  } finally {
    clearTimeout(grace)
    signal.removeEventListener('abort', abort)
    turnSignal?.removeEventListener('abort', revoke)
    for (const off of offs) off()
    end('failed')
    if (messageId) withdraw(root, requestId, messageId)
  }
}
