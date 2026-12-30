import type { Context } from '@deepseek-ai/cordis'
import type { ModelRef, SettingsFields } from '../settings.ts'
import type { EditionEnvironment } from '../shared.ts'

interface Selection extends ModelRef { reasoningEffort?: string }
type ModelSettings = Pick<SettingsFields, 'model' | 'effort'>
interface Editor {
  session: { header: { origin?: string } }
  status: string
  model: { select(value: Selection): void }
}
interface Services {
  llm: {
    listProviders(): { id: string }[]
    listModels(provider: string): Promise<{ id: string }[]>
    resolveModelInfo(provider: string, model: string, signal: AbortSignal): Promise<{
      reasoning?: { efforts: { id: string }[]; defaultEffort?: string }
    }>
    resolveCallConfig(value: Selection, signal: AbortSignal): Promise<Selection>
  }
  agentDefaultModel: { currentSelection(): Selection }
  subagents: {
    getProvider(name: string): unknown
    resolveMaxDepth(): number | undefined
    capacityOf(agent: Editor): { running: number; limit: number }
  }
  agentTeams: {
    setEnabled(agent: Editor, enabled: boolean, signal: AbortSignal): Promise<void>
    isEnabled(agent: Editor): boolean
  }
}
interface Host {
  agents: { get(id: string): Editor | undefined }
  tools: { getAll(agent: Editor): readonly { name: string }[] }
  get<K extends keyof Services>(key: K): Services[K] | undefined
}

// Keep lookup separate from session mutations. In particular, listModels
// cannot be cancelled, and must not change a session after a timeout.
async function lookup(host: Host, fields: ModelSettings, signal: AbortSignal): Promise<Selection> {
  const llm = host.get('llm')
  if (!llm) throw new Error('DSH 模型服务不可用，请检查提供方。')
  const defaults = fields.model ? undefined : host.get('agentDefaultModel')?.currentSelection()
  const route = fields.model ?? defaults
  if (!route) throw new Error('无法读取 DSH 默认模型，请在简报室设置中指定采编模型。')
  const { provider, model } = route
  if (!llm.listProviders().some(p => p.id === provider)) throw new Error('采编模型提供方不可用，请重新选择模型。')
  const entries = await llm.listModels(provider)
  signal.throwIfAborted()
  if (!entries.some(m => m.id === model)) throw new Error('当前提供方没有采编模型 ' + model + '，请重新选择。')
  const { reasoning } = await llm.resolveModelInfo(provider, model, signal)
  signal.throwIfAborted()
  // An explicit model with no effort uses its own default, even when the
  // current DSH selection happens to use the same model at another effort.
  const effort = fields.effort ?? defaults?.reasoningEffort ?? reasoning?.defaultEffort
  if (effort !== undefined && !reasoning?.efforts.some(e => e.id === effort)) {
    throw new Error(model + ' 不支持思考强度 ' + effort + '，请在简报室设置中重新选择。')
  }
  const choice = { provider, model, ...(effort !== undefined ? { reasoningEffort: effort } : {}) }
  await llm.resolveCallConfig(choice, signal)
  return choice
}

async function checkedModel(host: Host, fields: ModelSettings, signal: AbortSignal) {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(15000)])
  let cancel!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(limit.reason)
    limit.addEventListener('abort', cancel, { once: true })
  })
  try {
    return await Promise.race([lookup(host, fields, limit), cancelled])
  } catch (error) {
    signal.throwIfAborted()
    if (limit.aborted) throw new Error('查询采编模型超时，请检查 DSH 模型提供方并重试。')
    throw error
  } finally {
    limit.removeEventListener('abort', cancel)
  }
}

// A published edition carries a concrete route. Do not inherit new global
// preferences, configure a team, or fall back to a different provider.
export function reviewModel(ctx: Context, environment: EditionEnvironment, signal: AbortSignal) {
  const { provider, model, effort } = environment
  return checkedModel(ctx as unknown as Host, { model: { provider, model }, effort: effort ?? null }, signal)
}

function delegationLimit(host: Host, agent: Editor): string | undefined {
  try {
    const service = host.get('subagents')
    if (!service?.getProvider('spawn') || !host.tools.getAll(agent).some(tool => tool.name === 'subagent')) {
      return '当前会话没有可用的原生子代理'
    }
    if (service.resolveMaxDepth() === 0) return 'DSH 已将委派深度设为零'
    const { running, limit } = service.capacityOf(agent)
    if (running >= limit) return '当前子代理并发名额已用完'
  } catch {
    return '无法确认子代理服务状态'
  }
}

async function configureTeam(host: Host, agent: Editor, enable: boolean, signal: AbortSignal) {
  const teams = host.get('agentTeams')
  if (!teams) return false
  if (enable) {
    try {
      await teams.setEnabled(agent, true, signal)
      signal.throwIfAborted()
      if (teams.isEnabled(agent) && host.tools.getAll(agent).some(tool => tool.name === 'team_task_create')) {
        return true
      }
    } catch {
      signal.throwIfAborted()
    }
  }
  // A failed flush can still leave the board enabled. Reconcile the live
  // state even when the optional task tool plugin is missing.
  if (teams.isEnabled(agent)) {
    await teams.setEnabled(agent, false, signal)
    if (teams.isEnabled(agent)) throw new Error('无法关闭本次采编的团队任务板，请检查 DSH 团队协作设置。')
  }
  return false
}

export async function prepareEdition(
  ctx: Context, sessionId: string, fields: SettingsFields, signal: AbortSignal, maintenance=false,
): Promise<EditionEnvironment> {
  signal.throwIfAborted()
  const host = ctx as unknown as Host
  const agent = host.agents.get(sessionId)
  if (!agent || agent.session.header.origin === 'subagent') throw new Error('无法定位本期主编会话。')
  const selection = await checkedModel(host, fields, signal)
  signal.throwIfAborted()
  if (agent !== host.agents.get(sessionId) || (!maintenance && agent.status === 'running')) throw new Error('主编会话已变更，请稍后再试。')
  // sessionController.selectModel would also persist this selection as the
  // default for unrelated sessions. Only record it on this editor.
  agent.model.select(selection)
  const solo = fields.maxSubagents === 0
  const unavailable = solo ? undefined : delegationLimit(host, agent)
  const delegate = !solo && !unavailable
  const board = await configureTeam(host, agent, delegate && fields.team, signal)
  signal.throwIfAborted()
  const notice = unavailable ? unavailable + '，本期由主编独立采编。'
    : delegate && fields.team && !board ? '团队任务板不可用，本期仍可委派子代理。' : undefined
  return {
    provider: selection.provider, model: selection.model,
    ...(selection.reasoningEffort ? { effort: selection.reasoningEffort } : {}),
    delegate, board, ...(notice ? { notice } : {}),
  }
}
