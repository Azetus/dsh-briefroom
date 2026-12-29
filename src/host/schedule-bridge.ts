import type { Context } from '@deepseek-ai/cordis'
import type { SettingsSlot } from '../settings.ts'
import { SettingsError } from './settings.ts'
import { directoryStatus, unavailableDirectory, type WorkspaceRegistry } from './work-directory.ts'

// Narrow host contract. Keep the optional Schedule plugin out of the browser
// bundle and allow its service to disappear or reappear with the profile.
export interface ScheduleEntry {
  id: string
  title: string
  prompt: string
  kind: string
  time?: string
  timeZone?: string
  weekdays?: number[]
  target: { kind:string; create?:{workspaceId?:string; agentPreset?:string; cwd?:string} }
  status: 'active' | 'paused' | 'ended'
  scheduledAt: string
  updatedAt?: string
  deliveryFloorEndsAt?: string
  lastDelivery?: {scheduledAt:string; deliveredAt:string; messageId:string; targetSessionId:string}
}

type Daily = {time:string; time_zone:string}
type Timing = {kind:'daily'; daily:Daily} | {kind:'weekly'; weekly:Daily & {weekdays:number[]}}
type Edit = {id:string; expectedUpdatedAt:string|null} & (
  | {action:'delete'}
  | {action:'update'; patch:{active:boolean} | {title:string; timing:Timing}}
)
type Missing = {id:string; code:'schedule_not_found'}
interface Schedule {
  view(request:{id:string}): Promise<ScheduleEntry | Missing>
  create(request:{
    title:string; prompt:string; timing:Timing
    target:{kind:'new'; create:{workspaceId:string; agentPreset:'standard'}}
  }, actor:undefined, signal:AbortSignal): Promise<ScheduleEntry>
  edit(request:Edit, actor:undefined, signal:AbortSignal):
    Promise<ScheduleEntry | Missing | {id:string; code:'schedule_conflict'} | {id:string; deleted:true}>
  run(request:{id:string}, signal:AbortSignal): Promise<ScheduleEntry | Missing | {id:string; code:'schedule_execution_pending'}>
}
export type ScheduleAction = 'enable' | 'pause' | 'resume' | 'delete' | 'run' | 'update'

export function schedulePrompt(slotId:string): string {
  return `Briefroom · ${slotId}\nFollow the Briefroom editorial instructions attached to this delivery. If the editing context is missing, stop without generating a briefing.`
}

// These exact strings are part of the persisted Schedule contract. Never
// retranslate a stored task or its receipts when the user changes language.
export function schedulePrompts(slotId:string): readonly string[] {
  return [
    schedulePrompt(slotId),
    `Briefroom · ${slotId}\n请按本次投递附带的简报室采编要求执行。若未收到本期采编上下文，请停止，不要自行生成。`,
  ]
}

// The caller checks the stored task ID independently. Identical instructions
// are never a reason to adopt an unbound task.
export function matchesSchedule(
  entry:Pick<ScheduleEntry,'kind'|'prompt'|'target'>, slotId:string, workspaceId:string,
): boolean {
  const {target} = entry
  return (entry.kind === 'daily' || entry.kind === 'weekly') && schedulePrompts(slotId).includes(entry.prompt)
    && target.kind === 'new' && target.create?.workspaceId === workspaceId
    && target.create.agentPreset === 'standard' && target.create.cwd === undefined
}

const everyDay = [1,2,3,4,5,6,7]
function timing(slot:SettingsSlot, previous?:ScheduleEntry): Timing {
  // Preserve seconds set in DSH when editing just the name, zone or weekdays.
  const time = previous?.time?.slice(0,5) === slot.time ? previous.time : slot.time + ':00'
  const daily = {time, time_zone:slot.timeZone}
  return slot.days.length === 7 ? {kind:'daily',daily}
    : {kind:'weekly',weekly:{...daily,weekdays:slot.days.toSorted((a,b)=>a-b)}}
}

function readback(slot:SettingsSlot, entry:ScheduleEntry): SettingsSlot {
  const enabled = entry.status === 'active'
  // DSH 0.4 exposes acknowledgements, not a failure log. An overdue timer
  // can still be waiting for the delivery floor or a slow inbox write.
  const due = Math.max(Date.parse(entry.scheduledAt), entry.deliveryFloorEndsAt ? Date.parse(entry.deliveryFloorEndsAt) : 0)
  const overdue = enabled && Date.now() > due + 60_000
  return {
    ...slot, name:entry.title, time:entry.time!.slice(0,5), timeZone:entry.timeZone!,
    days:entry.kind === 'daily' ? [...everyDay] : [...entry.weekdays!],
    schedule:{
      id:entry.id, workspaceId:entry.target.create!.workspaceId!, enabled,
      ...(entry.updatedAt && {updatedAt:entry.updatedAt}),
      ...(enabled && {nextAt:entry.scheduledAt}),
      ...(entry.lastDelivery && {lastAt:entry.lastDelivery.deliveredAt,lastOccurrence:entry.lastDelivery.scheduledAt}),
      ...(overdue && {deliveryError:'已过计划时间，DSH 尚未确认投递。'}),
    },
  }
}

const unavailable = 'DSH 定时任务服务不可用，请检查当前配置。'
const changed = 'DSH 定时任务已变更，请刷新并核对后再操作。'
const problems={
  missing:'原生任务已删除，简报室不会自动重建。',
  detached:'原生任务的提示、目标或周期已变更，简报室已停止管理。',
  workspace_missing:'原工作区已删除，DSH 中的定时任务仍在，不能自动迁移。',
  directory_missing:'Briefroom 工作目录缺失。启动简报任务时会尝试恢复原目录。',
  directory_unavailable:unavailableDirectory,
  unreadable:'无法读取 DSH 定时任务，显示上次状态。',
}

export class ScheduleBridge {
  private readonly ctx: Context
  private readonly workspace: () => Promise<string>
  constructor(ctx:Context, workspace:() => Promise<string>) {
    this.ctx = ctx
    this.workspace = workspace
  }

  private get services() {
    const schedule: Schedule | undefined = this.ctx.get('schedule')
    const registry: WorkspaceRegistry | undefined = this.ctx.get('workspaceRegistry')
    if (typeof schedule?.view === 'function' && typeof schedule.create === 'function'
      && typeof schedule.edit === 'function' && typeof schedule.run === 'function'
      && typeof registry?.get === 'function' && typeof registry.environments?.mainDirectory==='function') {
      return {schedule,registry}
    }
  }

  get available() { return !!this.services }

  private async lookup(slot:SettingsSlot) {
    const services = this.services
    if (!services) throw new SettingsError(400,unavailable)
    const {schedule,registry} = services
    const {id,workspaceId} = slot.schedule!
    const entry = await schedule.view({id})
    if (entry.id !== id) throw new SettingsError(409,changed)
    if ('code' in entry) return {failure:'missing'} as const
    // Old bindings have just a task ID. Pin their actual workspace only
    // after a successful lookup. A new registration at the same path never
    // substitutes for a missing ID or takes over the original assignment.
    const target=entry.target.create?.workspaceId
    if (!target || !matchesSchedule(entry,slot.id,workspaceId ?? target)) return {failure:'detached'} as const
    const space=registry.get(target)
    if (!space) return {failure:'workspace_missing'} as const
    const path=registry.environments.mainDirectory(space.defaultEnvironmentId)
    const status=await directoryStatus(path)
    const current=registry.get(target)
    if (!current) return {failure:'workspace_missing'} as const
    if (registry.environments.mainDirectory(current.defaultEnvironmentId)!==path) throw new SettingsError(409,changed)
    if (status==='changed') return {failure:'detached'} as const
    if (status==='missing') return {failure:'directory_missing'} as const
    if (status==='unavailable') return {failure:'directory_unavailable'} as const
    return {entry,schedule}
  }

  async inspect(slot:SettingsSlot): Promise<SettingsSlot> {
    if (!slot.schedule) return slot
    try {
      const result=await this.lookup(slot)
      if (result.entry) return readback(slot,result.entry)
      const {failure}=result
      const {id,workspaceId,lastAt,lastOccurrence}=slot.schedule
      return {...slot,schedule:{id,enabled:false,failure,problem:problems[failure],
        ...(workspaceId && {workspaceId}),...(failure==='missing' && {missing:true}),
        ...(lastAt && {lastAt}),...(lastOccurrence && {lastOccurrence})}}
    } catch {
      // A transient read error gives no evidence that the task was deleted.
      const {missing:_,...last}=slot.schedule
      return {...slot,schedule:{...last,failure:'unreadable',problem:problems.unreadable}}
    }
  }

  async apply(slot:SettingsSlot, action:ScheduleAction, signal:AbortSignal): Promise<SettingsSlot> {
    signal.throwIfAborted()
    const {schedule:binding,...draft} = slot
    if (!binding) {
      if (action !== 'enable') throw new SettingsError(400,'请先启用此时段的定时任务。')
      const services = this.services
      if (!services) throw new SettingsError(400,unavailable)
      const workspaceId = await this.workspace()
      signal.throwIfAborted()
      const created = await services.schedule.create({
        title:slot.name, prompt:schedulePrompt(slot.id), timing:timing(slot),
        target:{kind:'new',create:{workspaceId,agentPreset:'standard'}},
      },undefined,signal)
      // Keep the returned ID even if readback is temporarily unavailable.
      // Retrying create after a successful native commit would duplicate it.
      return this.inspect({...slot,schedule:{id:created.id,workspaceId,enabled:false}})
    }

    if (action==='enable') throw new SettingsError(400,changed)
    const lookup=await this.lookup(slot)
    signal.throwIfAborted()
    if (lookup.failure) throw new SettingsError(400,problems[lookup.failure])
    const {entry,schedule}=lookup
    if (binding.problem) throw new SettingsError(409,changed)
    if (entry.updatedAt !== binding.updatedAt) throw new SettingsError(409,changed)
    const id = binding.id
    const revision = {id,expectedUpdatedAt:entry.updatedAt ?? null}
    const result = action === 'run' ? await schedule.run({id},signal)
      : await schedule.edit(action === 'delete' ? {...revision,action:'delete'} : {
        ...revision,action:'update',patch:action === 'update'
          ? {title:slot.name,timing:timing(slot,entry)} : {active:action !== 'pause'},
      },undefined,signal)
    if ('code' in result) {
      if (result.code === 'schedule_execution_pending') {
        throw new SettingsError(400,'DSH 正在投递或仍在最小投递间隔内，请稍后再试。')
      }
      throw new SettingsError(409,changed)
    }
    if (result.id!==id) throw new SettingsError(409,changed)
    if ('deleted' in result) return draft
    if (!matchesSchedule(result,slot.id,entry.target.create!.workspaceId!)) throw new SettingsError(409,changed)
    return readback(slot,result)
  }
}
