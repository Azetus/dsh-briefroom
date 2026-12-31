// Shared by the host, the reader and the bundle's settings page.
// Missing keys inherit. A null model or effort explicitly selects the host default.
export interface ModelRef { provider: string; model: string }

export const presets = ['concise','analysis','casual','dialogue','custom'] as const
export type Preset = typeof presets[number]

export interface SettingsFields {
  model: ModelRef | null
  effort: string | null
  team: boolean
  /** Requested cumulative new contributors per edition. null leaves the choice to DSH. */
  maxSubagents: number | null
  language: string
  minStories: number
  maxStories: number
  regions: string[]
  topics: string[]
  scope: 'prefer' | 'only'
  instructions: string
  persona: {preset: Preset; text: string; customText?:string}
}
export const scheduleFailures=['missing','workspace_missing','detached','directory_missing','directory_unavailable','unreadable'] as const
export function canDetach(schedule:SettingsSlot['schedule']) {
  return schedule?.failure==='missing' || schedule?.failure==='workspace_missing' || schedule?.failure==='detached'
}
export interface SettingsSlot {
  id: string
  name: string
  time: string
  timeZone: string
  days: number[]
  overrides: Partial<SettingsFields>
  schedule?: {
    id:string; workspaceId:string; enabled:boolean; nextAt?:string; updatedAt?:string
    failure?:typeof scheduleFailures[number]
    problem?:string; missing?:boolean; lastAt?:string; lastOccurrence?:string; deliveryError?:string
  }
}
export interface SettingsDocument {
  version: number
  global: Partial<SettingsFields>
  slots: SettingsSlot[]
}
export type SettingsUpdate = Pick<SettingsDocument,'version'> & Partial<Omit<SettingsDocument,'version'>>
export interface SettingsCatalog {
  models: (ModelRef & {name:string; efforts:string[]; defaultEffort?:string})[]
  current?: ModelRef & {effort?:string}
  timeZone: string
}
export interface DeliveryState {
  unconfirmed?:boolean
  status:'queued'|'running'|'published'|'failed'|'cancelled'|'skipped'
  skipReason?:'newer'|'expired'
  scheduledAt:string
  error?:string
  runId?:string
  read?:boolean
}
export interface SettingsData {
  document: SettingsDocument
  catalog: SettingsCatalog
  scheduleAvailable?:boolean
  deliveries?:Record<string,DeliveryState>
}

export const defaults: SettingsFields = {
  model: {provider:'deepseek-official',model:'deepseek-flash'},
  effort:'high', team:true, maxSubagents:4, language:'auto', minStories:3, maxStories:5,
  regions:[], topics:[], scope:'prefer', instructions:'',
  persona:{preset:'concise',text:''},
}

export function isMaxSubagents(value:unknown):value is number|null {
  return value===null || (typeof value==='number' && Number.isSafeInteger(value) && value>=0)
}

export type EditionOverrides = Partial<Pick<SettingsFields, 'language' | 'maxSubagents'>>

// Arrays and model / persona records are atomic options. Empty lists and false
// deliberately override inherited selections, just as explicit text does.
export function resolveSettings(
  global: Partial<SettingsFields> = {},
  slot: Partial<SettingsFields> = {},
  once: Partial<SettingsFields> = {},
): SettingsFields {
  return structuredClone({...defaults, ...global, ...slot, ...once})
}

export function settingSource(key: keyof SettingsFields, doc: SettingsDocument, slot?: SettingsSlot) {
  return slot && Object.hasOwn(slot.overrides, key) ? '时段' : Object.hasOwn(doc.global, key) ? '全局' : '内置'
}
