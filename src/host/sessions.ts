import { changedTarget, checkDirectories, directoryStatus, prepareDirectory, unknownTarget, verifyLiveDirectory, type WorkspaceRegistry } from './work-directory.ts'
export { workDirectory } from './work-directory.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsFields } from '../settings.ts'
import type { EditionEnvironment } from '../shared.ts'
import { prepareEdition } from './edition-environment.ts'
import { runEdition } from './edition-run.ts'
import { EditionNotices, type EditionControl } from './edition-control.ts'
import type { SourceObservation } from './source-observations.ts'

export interface SessionProgress {
  status?: 'running' | 'searching' | 'approval' | 'waiting'
  approvalSessionId?: string
  interrupted?: string
  environment?: EditionEnvironment
  createdMemberId?: string
  answer?: string
  tool?: string
  fetched?: string
}

export interface ScheduledInput {
  messageId:string
  signal:AbortSignal
  ready:(setup:{prompt:string;environment:EditionEnvironment})=>void
}
interface EditionRequest {
  control?:EditionControl
  observe?:(observation:SourceObservation)=>void
  fields:SettingsFields
  render:(environment:EditionEnvironment)=>string
  incoming?:ScheduledInput
}

// Only the host provides these services. Keep the adapter independent of the Web client.
interface Input {
  id: string
  source: { kind: string; rpcId?: string }
}
interface Agent {
  id: string
  session: unknown
  status: 'running' | 'idle'
  inbox: { nextTurn: Input[]; nextStep: Input[]; remove(id: string): boolean }
  whenIdle(): Promise<void>
}
type Message = { content: { type: string; text?: string }[] }
type Event =
  | { type: 'turn/start'; data: { turn: number } }
  | { type: 'user/message'; data: Input }
  | { type: 'assistant/message'; data: { turn: number; message: Message; interrupted?: boolean } }
  | { type: 'assistant/attempt'; data: { turn: number } }
  | { type: 'tool/call'; data: { turn: number; name: string; callId: string } }
  | { type: 'tool/result'; data: { turn: number; message: { toolCallId: string; isError?: boolean }; meta?: {url?: string; statusCode?: number} } }
  | { type: 'approval/asked' | 'approval/decided'; data: { id: string } }
  | { type: 'turn/end'; data: { turn: number; reason: { kind: string; error?: { message: string } } } }
type Frame =
  | { type: 'start'; attemptId: string; turn: number }
  | { type: 'chunk'; attemptId: string; chunk: { type: string; text?: string } }
  | { type: 'end'; attemptId: string }
interface Host {
  workspaceRegistry: WorkspaceRegistry
  agents: { get(id: string): Agent | undefined }
  sessionController: {
    create(request: { workspaceId: string; agentPreset: string }): Promise<{ sessionId: string }>
    rename(request: { sessionId: string; title: string }): Promise<unknown>
    resolveAgent(sessionId: string): Promise<{ agent: Agent } | { error: Error }>
    prompt(request: {
      requestId: string; sessionId: string; mode: 'queue'; content: { type: 'text'; text: string }[]
    }, signal: AbortSignal): Promise<unknown>
    cancel(request: { sessionId: string }): { accepted: true }
  }
  sessionQuery: {
    observeSession(id: string): Promise<Disposable & {
      header: { agentPreset?: string; cwd?: string; origin?: string; isSeeded?: boolean; parentSession?: string }
      projections?: { values: { workingDirectory?:string|null;workingDirectoryHost?:unknown;agentPreset?: string; modelSelection?: { lastUsed?: { provider: string } | null } } }
      data: { readEvents(from?: number, to?: number): Promise<readonly Event[]> }
      cursor: number
    }>
  }
  on(name: 'session/event', listener: (session: { id: string }, event: Event) => void): () => void
  on(name: 'agent/inbox/claimed', listener: (payload: { agent: Agent; message: Input; turn: number }) => void): () => void
  on(name: 'agent/assistant-stream', listener: (payload: { agent: Agent; frame: Frame }) => void): () => void
}

function isReaderInput(message: Input): boolean {
  return message.source.kind === 'user' || message.source.kind === 'retry'
}

function failure(reason: { kind: string; error?: { message: string } }): Error {
  switch (reason.kind) {
    case 'aborted': return new Error('已停止本次请求。')
    case 'blocked': return new Error('DSH 未允许继续运行，请检查原生会话。')
    case 'max-tokens': return new Error('回答达到模型长度上限，请缩小范围后重试。')
    case 'interrupted': return new Error('DSH 会话意外中断，请检查原生会话。')
    default: return new Error(reason.error?.message || 'DSH 未完成本次请求，请检查原生会话。')
  }
}

// Replay and live collection share the exact same turn boundary. Only the final
// assistant message is authoritative. Never concatenate attempts or tool steps.
class Reply {
  requestId: string
  turn?: number
  owned = false
  result?: string | Error
  private answer = ''
  private attempt?: string
  private draft = ''
  private tools = new Map<string, string>()
  private approvals = new Set<string>()

  constructor(requestId: string) {
    this.requestId = requestId
  }

  event(event: Event): SessionProgress | undefined {
    if (this.result !== undefined) return
    const { type, data } = event
    if (type === 'turn/start') {
      this.turn = data.turn
    } else if (type === 'user/message' && isReaderInput(data)) {
      if (data.source.rpcId === this.requestId && this.turn !== undefined) {
        this.owned = true
        return { status: 'running' }
      }
      if (this.owned) this.result = new Error('原生会话中插入了另一条消息，请到会话查看回复。')
    } else if (this.owned && data && typeof data === 'object' && (!('turn' in data) || data.turn === this.turn)) {
      let fetched: string | undefined
      switch (type) {
        case 'assistant/attempt':
          this.attempt = undefined
          return { answer: '' }
        case 'assistant/message': {
          this.attempt = undefined
          const blocks = data.message.content
          this.answer = data.interrupted || blocks.some(block => block.type === 'tool-call')
            ? '' : blocks.filter(block => block.type === 'text').map(block => block.text).join('').trim()
          return { answer: this.answer }
        }
        case 'tool/call': this.tools.set(data.callId, data.name); break
        case 'tool/result': {
          const name = this.tools.get(data.message.toolCallId)
          this.tools.delete(data.message.toolCallId)
          const code = data.meta?.statusCode
          if (name === 'web_fetch' && !data.message.isError && code && code >= 200 && code < 300) {
            fetched = data.meta?.url
          }
          break
        }
        case 'approval/asked': this.approvals.add(data.id); break
        case 'approval/decided': this.approvals.delete(data.id); break
        case 'turn/end':
          this.result = data.reason.kind === 'completed' ? this.answer : failure(data.reason)
          return
        default: return
      }
      const active = [...this.tools.values()]
      const search = active.find(name => name === 'web_search' || name === 'web_fetch')
      const waiting = this.approvals.size > 0 || active.includes('ask_user')
      return { status: waiting ? 'approval' : search ? 'searching' : 'running',
        ...(fetched ? { fetched } : {}),
        ...(type === 'tool/call' ? { tool: data.name } : {}) }
    }
  }

  stream(frame: Frame): SessionProgress | undefined {
    if (this.result !== undefined || !this.owned) return
    if (frame.type === 'start' && frame.turn === this.turn) {
      this.attempt = frame.attemptId
      this.draft = ''
      return { answer: '', status: 'running' }
    }
    if (frame.type !== 'chunk' || frame.attemptId !== this.attempt) return
    if (frame.chunk.type === 'tool-call-delta') {
      this.attempt = undefined
      return { answer: '' }
    }
    if (frame.chunk.type === 'text-delta' && frame.chunk.text) {
      this.draft += frame.chunk.text
      return { answer: this.draft }
    }
  }
}

interface Active {
  reply: Reply
  stop: AbortController
  edition?: EditionRequest
}

export class BriefroomSessions {
  readonly notices=new EditionNotices()
  private readonly ctx: Context
  private host: Host
  private active = new Map<string, Active>()

  constructor(ctx: Context) {
    this.ctx = ctx
    this.host = ctx as unknown as Host
  }

  isArchived(sessionId: string) {
    return this.host.workspaceRegistry.archivedSessionIds.includes(sessionId)
  }

  async canResume(sessionId:string,prior:EditionControl,environment:EditionEnvironment) {
    const point=prior.checkpoint
    const root=point?.root.deref()
    if(!point || !root || prior.changed || prior.takeover || this.active.has(sessionId)) return false
    if(await this.binding(sessionId,true,environment.provider)!=='ready') return false
    const agent=this.host.agents.get(sessionId)
    if(root!==agent || root.status!=='idle' || root.session.seq!==point.seq ||
      agent.inbox.nextStep.length || agent.inbox.nextTurn.length) return false
    const current=(agent as Agent & {model?:{current():{provider:string;model:string;reasoningEffort?:string}|undefined}}).model?.current()
    return current?.provider===environment.provider && current.model===environment.model &&
      current.reasoningEffort===environment.effort
  }

  private checkArchive(sessionId: string) {
    if (this.isArchived(sessionId)) {
      throw new Error('关联的 DSH 会话已归档，请在原生工作区恢复后重试。')
    }
  }

  async workspaceId() {
    const registry=this.host.workspaceRegistry
    const space=await registry.create(await prepareDirectory(),'Briefroom')
    const main=registry.environments.mainDirectory(space.defaultEnvironmentId)
    if (await directoryStatus(main)!=='ready') throw new Error(changedTarget)
    return space.id
  }

  // An observation failure is not proof of deletion. Only a confirmed
  // mismatch may release a binding and allow a replacement to be created.
  async binding(sessionId: string, rootOnly = true, provider?: string, repair=false): Promise<'archived' | 'missing' | 'changed' | 'ready'> {
    if (this.isArchived(sessionId)) return 'archived'
    const registry=this.host.workspaceRegistry
    const space=registry.resolveBySession(sessionId)
    if (!space?.sessionIds.includes(sessionId)) return 'missing'
    const view = await this.host.sessionQuery.observeSession(sessionId)
    try {
      const { header } = view
      const values=view.projections?.values
      if (!values || values.workingDirectoryHost===undefined) throw new Error(unknownTarget)
      const last = values.modelSelection?.lastUsed
      if (provider && last && provider !== last.provider) return 'changed'
      if (rootOnly && (header.origin || header.parentSession || header.isSeeded)) return 'changed'
      if (values.workingDirectoryHost || !header.cwd || (values.agentPreset ?? header.agentPreset) !== 'standard') return 'changed'
      const main=registry.environments.mainDirectory(space.defaultEnvironmentId)
      const status=await checkDirectories(main,values.workingDirectory ?? header.cwd,repair)
      if (status==='changed') return 'changed'
      if (status==='repaired') return this.binding(sessionId,rootOnly,provider)
      if (registry.resolveBySession(sessionId)?.id!==space.id) return 'missing'
      return this.isArchived(sessionId) ? 'archived' : 'ready'
    } finally {
      view[Symbol.dispose]()
    }
  }

  async ensure(existingId: string | undefined, title: string): Promise<string> {
    if (existingId) {
      switch (await this.binding(existingId, false, undefined, true)) {
        case 'archived': throw new Error('关联的 DSH 会话已归档，请在原生工作区恢复后重试。')
        case 'missing': throw new Error('关联会话已删除或移出 Briefroom 工作区，请检查原生会话。')
        case 'changed': throw new Error('关联会话的目录或预设已变更，请检查原生会话的 standard 预设。')
      }
      return existingId
    }
    // Newsroom binds by issue ID. Two different issues may share a display title.
    const controller = this.host.sessionController
    const workspaceId=await this.workspaceId()
    const { sessionId } = await controller.create({ workspaceId, agentPreset: 'standard' })
    if (await this.binding(sessionId,false)!=='ready' || this.host.workspaceRegistry.resolveBySession(sessionId)?.id!==workspaceId) {
      throw new Error(changedTarget)
    }
    await controller.rename({ sessionId, title })
    return sessionId
  }

  private async verifyLive(sessionId:string,agent:Agent|undefined) {
    const registry=this.host.workspaceRegistry
    const space=registry.resolveBySession(sessionId)
    if (!agent || agent.id!==sessionId || !space?.sessionIds.includes(sessionId)) throw new Error(unknownTarget)
    await verifyLiveDirectory(this.ctx,agent,space.id,false)
    this.checkArchive(sessionId)
    if (this.host.agents.get(sessionId)!==agent || registry.resolveBySession(sessionId)?.id!==space.id) throw new Error(changedTarget)
  }

  async recover(sessionId: string, requestId: string): Promise<string | undefined> {
    const view = await this.host.sessionQuery.observeSession(sessionId)
    try {
      const reply = new Reply(requestId)
      for (const event of await view.data.readEvents(0, view.cursor + 1)) {
        reply.event(event)
        if (reply.result !== undefined) break
      }
      return typeof reply.result === 'string' ? reply.result : undefined
    } finally {
      view[Symbol.dispose]()
    }
  }

  cancel(sessionId: string, requestId: string): boolean {
    const task = this.active.get(sessionId)
    if (!task || task.reply.requestId !== requestId || task.reply.result !== undefined) return false
    task.stop.abort()
    if (task.edition) return true // runEdition owns cancellation of the native tree.
    if (task.reply.owned) this.host.sessionController.cancel({ sessionId })
    else this.removeQueued(sessionId, requestId)
    return true
  }

  private removeQueued(sessionId: string, requestId: string) {
    const inbox = this.host.agents.get(sessionId)?.inbox
    const queued = inbox?.nextTurn.find(message => message.source.rpcId === requestId)
    if (queued) inbox?.remove(queued.id)
  }

  async run(sessionId: string, requestId: string, text: string, onProgress: (p: SessionProgress) => void, edition?: EditionRequest): Promise<string> {
    this.checkArchive(sessionId)
    if (this.active.has(sessionId)) throw new Error('该会话正在处理上一条请求。')
    const reply = new Reply(requestId)
    const stop = new AbortController()
    this.active.set(sessionId, { reply, stop, edition })
    try {
      if (edition?.incoming) {
        // Schedule has already created and woken the standard root. The gate
        // holds its maintenance lock until the observer and model are ready.
        const {messageId,signal,ready}=edition.incoming
        const environment=await prepareEdition(this.ctx,sessionId,edition.fields,AbortSignal.any([signal,stop.signal]),true)
        await this.verifyLive(sessionId,this.host.agents.get(sessionId))
        signal.throwIfAborted()
        onProgress({environment})
        const prompt=edition.render(environment)
        return await runEdition(this.ctx,sessionId,requestId,prompt,onProgress,stop.signal,
          {messageId,ready:()=>ready({prompt,environment})},edition.observe,edition.control,this.notices)
      }
      // Resume first so a cold Session's pending native inbox is visible before admission.
      const resolved = await this.host.sessionController.resolveAgent(sessionId)
      if ('error' in resolved) throw resolved.error
      this.checkArchive(sessionId)
      stop.signal.throwIfAborted()
      const { agent } = resolved
      const checkIdle = () => {
        stop.signal.throwIfAborted()
        if (agent.status === 'running' || agent.inbox.nextTurn.length || agent.inbox.nextStep.some(isReaderInput)) {
          throw new Error('原生会话正在运行或有待处理的消息，请稍后再试。')
        }
      }
      checkIdle()
      if (edition) {
        const resume=edition.control?.resume
        if(resume && (resume.checkpoint.root.deref()!==agent || agent.inbox.nextStep.length ||
          resume.checkpoint.seq!==(agent.session as {seq:number}).seq || !resume.privateContextValid())) {
          throw new Error('采编会话未就绪，请稍后重试。')
        }
        const environment=await prepareEdition(this.ctx,sessionId,edition.fields,stop.signal)
        await this.verifyLive(sessionId,agent)
        checkIdle()
        if(resume && (agent.inbox.nextStep.length || !resume.privateContextValid())) {
          throw new Error('采编会话未就绪，请稍后重试。')
        }
        onProgress({environment})
        return await runEdition(this.ctx,sessionId,requestId,edition.render(environment),onProgress,stop.signal,
          undefined,edition.observe,edition.control,this.notices)
      }
      await this.verifyLive(sessionId,agent)
      checkIdle()
      return await this.collect(sessionId, reply, stop, text, onProgress)
    } finally {
      this.active.delete(sessionId)
    }
  }

  private async collect(sessionId: string, reply: Reply, stop: AbortController, text: string, onProgress: (p: SessionProgress) => void) {
    const { requestId } = reply
    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    // A pre-step failure or cancellation can close a turn before user/message is committed.
    const offClaim = this.host.on('agent/inbox/claimed', ({ agent, message, turn }) => {
      if (agent.id !== sessionId || message.source.rpcId !== requestId || reply.result !== undefined) return
      reply.turn = turn
      reply.owned = true
      if (stop.signal.aborted) this.host.sessionController.cancel({ sessionId })
    })
    const offEvent = this.host.on('session/event', (session, event) => {
      if (session.id !== sessionId) return
      const update = reply.event(event)
      if (update) onProgress(update)
      if (reply.result !== undefined) finish()
    })
    const offStream = this.host.on('agent/assistant-stream', ({ agent, frame }) => {
      if (agent.id !== sessionId) return
      const update = reply.stream(frame)
      if (update) onProgress(update)
    })
    try {
      await this.host.sessionController.prompt({
        sessionId, requestId, mode: 'queue', content: [{ type: 'text', text }],
      }, stop.signal)
      const agent = this.host.agents.get(sessionId)
      if (agent && reply.result === undefined) {
        if (stop.signal.aborted) this.removeQueued(sessionId, requestId)
        await Promise.race([done, agent.whenIdle()])
      }
      if (reply.result instanceof Error) throw reply.result
      if (reply.result !== undefined) return reply.result
      // A duplicate prompt may be acknowledged with no new events. Never re-send it.
      if (stop.signal.aborted) throw failure({ kind: 'aborted' })
      const restored = await this.recover(sessionId, requestId)
      if (restored !== undefined) return restored
      throw new Error('DSH 未完成本次请求，请检查原生会话。')
    } finally {
      offClaim()
      offEvent()
      offStream()
      // An aborted pre-step may have returned its claim. Never clear other native inputs.
      this.removeQueued(sessionId, requestId)
    }
  }
}
