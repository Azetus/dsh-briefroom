import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { resolveSettings } from '../settings.ts'
import type { SettingsCatalog, SettingsDocument, SettingsFields, SettingsUpdate } from '../settings.ts'

const short = z.string().trim().min(1).max(40)
const identifier = z.string().trim().min(1).max(256)
const labels = z.array(short).max(24).refine(items => new Set(items).size === items.length)
const count = z.number().int().min(1).max(20)
const fields = z.strictObject({
  model: z.strictObject({ provider: identifier, model: identifier }).nullable(),
  effort: identifier.nullable(),
  team: z.boolean(),
  language: short,
  minStories: count,
  maxStories: count,
  regions: labels,
  topics: labels,
  scope: z.enum(['prefer', 'only']),
  instructions: z.string().max(4000),
  persona: z.strictObject({
    preset: z.enum(['concise', 'analysis', 'casual', 'dialogue', 'custom']),
    text: z.string().max(4000),
  }),
}).partial() satisfies z.ZodType<Partial<SettingsFields>>

const slot = z.strictObject({
  id: identifier.max(128),
  name: short,
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timeZone: identifier.refine(timeZone => {
    // Schedule accepts UTC or an IANA Area/Location, not a numeric offset.
    if (timeZone !== 'UTC' && !timeZone.includes('/')) return false
    try { new Intl.DateTimeFormat('en', { timeZone }); return true } catch { return false }
  }),
  days: z.array(z.number().int().min(1).max(7)).min(1).max(7)
    .refine(days => new Set(days).size === days.length),
  overrides: fields,
  schedule: z.strictObject({
    id: identifier, enabled: z.boolean(), nextAt: z.iso.datetime({ offset: true }).optional(),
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

function nextDocument(current: SettingsDocument, update: SettingsUpdate): SettingsDocument {
  if (current.version !== update.version) {
    throw new SettingsError(409, '设置已在其他位置修改，请核对最新设置后再保存。')
  }
  const global = update.global ?? current.global
  const slots = update.slots ?? current.slots
  // Schedule owns every bound slot's delivery metadata. The settings UI
  // may edit editorial overrides but cannot forge a link or remove a task.
  const bound = (items: SettingsDocument['slots']) => items
    .filter(item => item.schedule).map(({ overrides, ...metadata }) => metadata)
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

export class SettingsService {
  private readonly domain: SettingsDomain
  private pending = Promise.resolve()

  constructor(domain: SettingsDomain) { this.domain = domain }

  get version() { return this.domain.global.get().version }
  read() { return structuredClone(this.domain.global.get()) }

  async update(input: unknown, signal?: AbortSignal) {
    const result = updateSchema.safeParse(input)
    if (!result.success) throw new SettingsError(400, '请检查设置字段、文本长度和时段格式。')
    // Serialize the revision check together with the durable write. The host
    // queues writes, but two independent reads can see the same old version.
    const operation = this.pending.then(async () => {
      signal?.throwIfAborted()
      const document = nextDocument(this.domain.global.get(), result.data)
      await this.domain.global.set(document)
      return structuredClone(document)
    })
    this.pending = operation.then(() => {}, () => {})
    return operation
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
