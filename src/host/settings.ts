import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { canDetach, defaults, presets, resolveSettings, scheduleFailures } from '../settings.ts'
import type { SettingsCatalog, SettingsDocument, SettingsFields, SettingsUpdate } from '../settings.ts'
import type { ScheduleBridge } from './schedule-bridge.ts'
import type { DeliveryState, SettingsSlot } from '../settings.ts'

const short = z.string().trim().min(1).max(40)
const identifier = z.string().trim().min(1).max(256)
const labels = z.array(short.describe('One reader-selected label.')).max(24).refine(items => new Set(items).size === items.length)
const count = z.number().int().min(1).max(20)
export const subagentLimitDescription =
  `Requested cap on new subagents per edition across all levels, excluding the lead. Default ${defaults.maxSubagents}. 0 requests solo work. null removes the Briefroom limit. Use reset to inherit.`
export const personaSchema = z.strictObject({
  preset: z.enum(presets).describe('Writing style. Only custom accepts text.'),
  text: z.string().max(4000).describe('Verbatim reader style, required for custom.'),
})
const fields = z.strictObject({
  model: z.strictObject({ provider: identifier.describe('Provider ID from catalog.models.'), model: identifier.describe('Model ID under that provider.') }).nullable().describe('Editorial model. null selects the DSH default. Omit to leave unchanged.'),
  effort: identifier.nullable().describe('Supported reasoning effort ID. null uses the host default.'),
  team: z.boolean().describe('Allow the Agent Teams task board. Turning this off still permits direct delegation.'),
  maxSubagents: z.number().int().nonnegative().nullable().describe(subagentLimitDescription),
  language: short,
  minStories: count.describe('Target minimum stories, no more than maxStories.'),
  maxStories: count.describe('Upper limit on stories per issue.'),
  regions: labels.describe('Geographic scope. Empty allows all regions.'),
  topics: labels.describe('Subject scope. Empty allows all topics.'),
  scope: z.enum(['prefer', 'only']).describe('Prioritize selected scope (prefer) or restrict coverage to it (only).'),
  instructions: z.string().max(4000).describe('Persistent editorial requirements in the reader’s own words.'),
  // Built-in copy comes from the language dictionaries. An inactive draft
  // only belongs to a built-in selection in the settings document.
  persona: personaSchema.extend({customText: z.string().max(4000).optional()})
    .refine(p => p.preset==='custom' ? p.customText===undefined : p.text===''),
}).partial() satisfies z.ZodType<Partial<SettingsFields>>

const slot = z.strictObject({
  id: identifier.max(128),
  name: identifier.max(120).describe('Display name for this slot.'),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe('Local delivery time, 24-hour HH:mm.'),
  timeZone: identifier.refine(timeZone => {
    // Schedule accepts UTC or an IANA Area/Location, not a numeric offset.
    if (timeZone !== 'UTC' && !timeZone.includes('/')) return false
    try { new Intl.DateTimeFormat('en', { timeZone }); return true } catch { return false }
  }).describe('UTC or IANA time zone. Defaults to the host zone on creation.'),
  days: z.array(z.number().int().min(1).max(7).describe('Monday = 1 through Sunday = 7.')).min(1).max(7)
    .refine(days => new Set(days).size === days.length).describe('Distinct weekdays. Defaults to every day on creation.'),
  overrides: fields,
  schedule: z.strictObject({
    id: identifier, enabled: z.boolean(), nextAt: z.iso.datetime({ offset: true }).optional(),
    workspaceId:identifier, failure:z.enum(scheduleFailures).optional(),
    updatedAt: z.string().optional(), lastAt: z.string().optional(), lastOccurrence:z.string().optional(), problem: z.string().optional(),
    missing: z.boolean().optional(), deliveryError: z.string().optional(),
  }).optional(),
})

export { fields as settingsFieldsSchema, slot as settingsSlotSchema }

const documentSchema = z.strictObject({
  version: z.number().int().nonnegative(),
  global: fields,
  slots: z.array(slot).max(20).refine(slots => new Set(slots.map(s => s.id)).size === slots.length),
})
const updateSchema = documentSchema.partial({ global: true, slots: true })
  .refine(u => u.global !== undefined || u.slots !== undefined) satisfies z.ZodType<SettingsUpdate>

function validRange(global: Partial<SettingsFields>, overrides?: Partial<SettingsFields>) {
  const effective = resolveSettings(global, overrides)
  return effective.minStories <= effective.maxStories
}

// Keep the existing issues database and its schema untouched. A failed schema
// check must leave an unreadable settings document intact for recovery.
const spec = {
  name: 'briefroom_settings', version: 1, tables: {},
  global: {
    initial: { version: 0, global: {}, slots: [] },
    schema: documentSchema.refine(doc =>
      validRange(doc.global) && doc.slots.every(s => validRange(doc.global, s.overrides))),
  },
}
interface SettingsDomain {
  global: { get(): SettingsDocument; set(doc: SettingsDocument): Promise<void> }
  close(): Promise<void>
}

export class SettingsError extends Error {
  readonly status: 400 | 409
  constructor(status: 400 | 409, message: string) {
    super(message)
    this.status = status
  }
}

function nextDocument(current: SettingsDocument, update: SettingsUpdate, native:boolean): SettingsDocument {
  if (current.version !== update.version) {
    throw new SettingsError(409, '设置已在其他位置修改，请核对最新设置后再保存。')
  }
  const global = update.global ?? current.global
  const slots = update.slots ?? current.slots
  // Schedule owns every bound slot's delivery metadata. The settings UI
  // may edit editorial overrides but cannot forge a link or remove a task.
  const bound = (items: SettingsDocument['slots']) => items
    .filter(item => item.schedule).map(({ overrides, ...metadata }) =>
      native ? {id:metadata.id,schedule:metadata.schedule} : metadata)
    .sort((a,b) => a.id.localeCompare(b.id))
  if (!isDeepStrictEqual(bound(slots), bound(current.slots))) {
    throw new SettingsError(400, '已关联的定时任务只能通过 DSH 调度服务修改。')
  }
  if (!validRange(global)) throw new SettingsError(400, '默认篇幅的最少条数不能大于最多条数。')
  for (const item of slots) {
    if (!validRange(global, item.overrides)) {
      throw new SettingsError(400, '「' + item.name + '」继承后的最少条数大于最多条数，请检查篇幅。')
    }
  }
  return { version: current.version + 1, global, slots }
}

const management = z.strictObject({
  action:z.enum(['enable','pause','resume','delete','unlink','run']),
  slotId:identifier.max(128),version:documentSchema.shape.version,
})
type Scheduling = Pick<ScheduleBridge,'available'|'apply'|'inspect'>
function timing({name,time,timeZone,days}:SettingsSlot) { return {name,time,timeZone,days} }

export class SettingsService {
  private readonly domain: SettingsDomain
  private pending = Promise.resolve()
  private bridge?:Scheduling
  deliveries:()=>Record<string,DeliveryState> = () => ({})

  constructor(domain: SettingsDomain) { this.domain = domain }

  get version() { return this.domain.global.get().version }
  read() {
    return structuredClone(this.domain.global.get())
  }
  get available() { return !!this.bridge?.available }
  connect(bridge:Scheduling, deliveries:()=>Record<string,DeliveryState>) {
    this.bridge=bridge
    this.deliveries=deliveries
    return () => {
      if (this.bridge===bridge) { this.bridge=undefined; this.deliveries=()=>({}) }
    }
  }

  private serial<T>(fn:()=>Promise<T>) {
    const operation=this.pending.then(fn)
    this.pending=operation.then(()=>{},()=>{})
    return operation
  }

  private async refresh() {
    const current=this.read()
    const bridge=this.bridge
    if (!bridge?.available || !current.slots.some(s=>s.schedule)) return current
    const slots=await Promise.all(current.slots.map(s=>s.schedule ? bridge.inspect(s) : s))
    if (isDeepStrictEqual(current.slots,slots)) return current
    return this.commit({...current,slots,version:current.version+1})
  }

  sync() { return this.serial(()=>this.refresh()) }

  private async commit(document:SettingsDocument) {
    const checked=spec.global.schema.safeParse(document)
    if (!checked.success) throw new SettingsError(400,'DSH 任务数据与时段格式不兼容，请核对原生任务。')
    await this.domain.global.set(checked.data)
    return structuredClone(checked.data)
  }

  async manage(input:unknown, signal=AbortSignal.timeout(30000)) {
    const command=management.safeParse(input).data
    if (!command) throw new SettingsError(400,'请检查时段、操作和设置版本。')
    return this.serial(async()=>{
      const bridge=this.bridge
      if (!bridge?.available) throw new SettingsError(400,'DSH 定时服务不可用，请检查当前组合。')
      const doc=await this.refresh()
      if (command.version!==doc.version) throw new SettingsError(409,'时段已变化，请刷新核对后重试。')
      const index=doc.slots.findIndex(s=>s.id===command.slotId)
      const prior=doc.slots[index]
      const action=command.action
      if (!prior || !!prior.schedule===(action==='enable')) throw new SettingsError(400,'请核对时段是否已关联原生任务。')
      signal.throwIfAborted()
      // For an intact schedule, keeping the draft also cancels native runs.
      // A lost or repurposed target is never ours to edit. Transient read
      // failures do not authorize either kind of removal.
      let saved:SettingsSlot
      if (prior.schedule?.problem) {
        if (!canDetach(prior.schedule) || (action!=='unlink' && action!=='delete')) {
          throw new SettingsError(400,prior.schedule.problem)
        }
        const {schedule:_,...draft}=prior
        saved=draft
      } else saved=await bridge.apply(prior,action==='unlink'?'delete':action,signal)
      if (action==='delete') doc.slots.splice(index,1)
      else doc.slots[index]=saved
      doc.version++
      try { return await this.commit(doc) }
      catch (error) {
        if (action==='enable' && saved.schedule) {
          try { await bridge.apply(saved,'delete',AbortSignal.timeout(5000)) }
          catch { throw new SettingsError(400,'绑定保存失败，请在 DSH 核对已创建的任务 '+saved.schedule.id+'。') }
        }
        throw error
      }
    })
  }

  async update(input: unknown, signal?: AbortSignal) {
    const result = updateSchema.safeParse(input)
    if (!result.success) throw new SettingsError(400, '请检查设置字段、文本长度和时段格式。')
    // Serialize the revision check together with the durable write. The host
    // queues writes, but two independent reads can see the same old version.
    return this.serial(async () => {
      const current=await this.refresh()
      signal?.throwIfAborted()
      const document = nextDocument(current,result.data,this.available)
      let changed=0
      for (const [index,item] of document.slots.entries()) {
        if (!item.schedule) continue
        const prior=current.slots.find(s=>s.id===item.id)!
        if (!isDeepStrictEqual(timing(item),timing(prior))) {
          try {
            document.slots[index]=await this.bridge!.apply(item,'update',signal ?? AbortSignal.timeout(15000))
            changed++
          } catch (error) {
            if (!changed) throw error
            // DSH commits each task separately. Never roll back over another
            // user's concurrent changes or pretend the whole form was saved.
            await this.refresh()
            throw new SettingsError(409,'DSH 已修改部分时段，其他更改尚未保存。请核对最新时间后再提交。')
          }
        }
      }
      return this.commit(document)
    })
  }

  async close() {
    await this.pending
    await this.domain.close()
  }
}

export async function openSettings(ctx: Context) {
  const storage: { open(specification: typeof spec): Promise<SettingsDomain> } = ctx.get('storageDomain')
  return new SettingsService(await storage.open(spec))
}

interface ModelRegistry {
  listProviders(): { id: string }[]
  listModels(provider: string): Promise<{ id: string; name: string }[]>
  resolveModelInfo(provider: string, model: string, signal: AbortSignal): Promise<{
    reasoning?: { efforts: { id: string }[]; defaultEffort?: string }
  }>
}

async function listModels(llm: ModelRegistry, provider: string): Promise<SettingsCatalog['models']> {
  const signal = AbortSignal.timeout(4000)
  const load = async () => {
    const models = await llm.listModels(provider)
    signal.throwIfAborted()
    const entries = await Promise.allSettled(models.map(async ({ id, name }) => {
      const { reasoning } = await llm.resolveModelInfo(provider, id, signal)
      return {
        provider, model: id, name, efforts: reasoning?.efforts.map(e => e.id) ?? [],
        ...(reasoning?.defaultEffort ? { defaultEffort: reasoning.defaultEffort } : {}),
      }
    }))
    return entries.flatMap(entry => entry.status === 'fulfilled' ? [entry.value] : [])
  }
  // Some providers do not accept an AbortSignal for listing. Bound the wait
  // per provider so a failed route cannot block unrelated editor preferences.
  const timeout = new Promise<[]>(resolve => signal.addEventListener('abort', () => resolve([]), { once: true }))
  return Promise.race([load(), timeout]).catch(() => [])
}

export async function settingsCatalog(ctx: Context): Promise<SettingsCatalog> {
  const catalog: SettingsCatalog = { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, models: [] }
  // Catalog services can disappear independently during a host reconfiguration.
  // Unavailable metadata must never turn a successful save into an apparent failure.
  try {
    const defaults = ctx.get('agentDefaultModel')
    if (defaults) {
      const { provider, model, reasoningEffort } = defaults.currentSelection()
      catalog.current = { provider, model, ...(reasoningEffort ? { effort: reasoningEffort } : {}) }
    }
  } catch { /* The UI can still offer explicit selections. */ }
  try {
    const llm: ModelRegistry | undefined = ctx.get('llm')
    if (llm) {
      const groups = await Promise.all(llm.listProviders().map(p => listModels(llm, p.id)))
      catalog.models = groups.flat()
    }
  } catch { /* Keep stored selections when discovery is temporarily unavailable. */ }
  return catalog
}
