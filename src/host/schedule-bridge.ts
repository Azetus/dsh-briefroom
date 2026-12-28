import type { Context } from '@deepseek-ai/cordis'
import type { SettingsSlot } from '../settings.ts'
import { SettingsError } from './settings.ts'
import { workDirectory } from './sessions.ts'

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
interface Registry {
  findByMainDirectory(path:string): Promise<readonly {id:string}[]>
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
      id:entry.id, enabled,
      ...(entry.updatedAt && {updatedAt:entry.updatedAt}),
      ...(enabled && {nextAt:entry.scheduledAt}),
      ...(entry.lastDelivery && {lastAt:entry.lastDelivery.deliveredAt,lastOccurrence:entry.lastDelivery.scheduledAt}),
      ...(overdue && {deliveryError:'已过计划时间，DSH 尚未确认投递。'}),
    },
  }
}

const unavailable = 'DSH 定时任务服务不可用，请检查当前配置。'
const changed = 'DSH 定时任务已变更，请刷新并核对后再操作。'
const detached = '原生任务的提示、目标或周期已变更，简报室已停止管理。'
const missing = '原生任务已删除，简报室不会自动重建。'

export class ScheduleBridge {
  private readonly ctx: Context
  private readonly workspace: () => Promise<string>
  constructor(ctx:Context, workspace:() => Promise<string>) {
    this.ctx = ctx
    this.workspace = workspace
  }

  private get services() {
    const schedule: Schedule | undefined = this.ctx.get('schedule')
    const registry: Registry | undefined = this.ctx.get('workspaceRegistry')
    if (typeof schedule?.view === 'function' && typeof schedule.create === 'function'
      && typeof schedule.edit === 'function' && typeof schedule.run === 'function'
      && typeof registry?.findByMainDirectory === 'function') {
      return {schedule,registry}
    }
  }

  get available() { return !!this.services }

  private async lookup(slot:SettingsSlot) {
    const services = this.services
    if (!services) throw new SettingsError(400,unavailable)
    const {schedule,registry} = services
    const id = slot.schedule!.id
    const entry = await schedule.view({id})
    if (entry.id !== id) throw new SettingsError(409,changed)
    if ('code' in entry) return {problem:missing}
    const spaces = await registry.findByMainDirectory(workDirectory())
    if (!spaces.some(space=>matchesSchedule(entry,slot.id,space.id))) return {problem:detached}
    return {entry,schedule}
  }

  async inspect(slot:SettingsSlot): Promise<SettingsSlot> {
    if (!slot.schedule) return slot
    try {
      const {entry,problem} = await this.lookup(slot)
      if (entry) return readback(slot,entry)
      const {id,lastAt} = slot.schedule
      return {...slot,schedule:{id,enabled:false,problem,...(problem === missing && {missing:true}),...(lastAt && {lastAt})}}
    } catch {
      // A transient read error gives no evidence that the task was deleted.
      return {...slot,schedule:{...slot.schedule,problem:'无法读取 DSH 定时任务，显示上次状态。'}}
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
      return readback(slot,created)
    }

    const {entry,schedule,problem} = await this.lookup(slot)
    signal.throwIfAborted()
    if (!entry) {
      // Never delete a task that now belongs to a different destination.
      if (action === 'delete') return draft
      throw new SettingsError(400,problem)
    }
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
    return 'deleted' in result ? draft : readback(slot,result)
  }
}
