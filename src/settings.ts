// Shared by the host, the reader and the bundle's settings page.
// Missing keys inherit. A null model or effort explicitly selects the host default.
export interface ModelRef { provider: string; model: string }

export const personas = {
  concise: { name:'简洁客观', text:'先写发生了什么，再说明影响。用具体事实开篇，句子简短。省略问候、播报式串场和主观点评。' },
  analysis: { name:'深度分析', text:'先概括变化，再交代背景和因果关系。指出谁受影响、还有哪些不确定性。明确区分事实与分析。' },
  casual: { name:'轻松阅读', text:'用日常语言写短段落。遇到专业词汇时，顺手解释它和读者有什么关系。避免夸张和刻意的俏皮话。' },
  dialogue: { name:'对话式编辑', text:'像和一位熟悉的读者聊天，偶尔用简短的提问引出背景。每条只讲清一个重点，把更多细节留给追问。' },
  custom: { name:'自定义', text:'' },
}
export type Preset = keyof typeof personas

export interface SettingsFields {
  model: ModelRef | null
  effort: string | null
  team: boolean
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
    id:string; workspaceId?:string; enabled:boolean; nextAt?:string; updatedAt?:string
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
  status:'queued'|'running'|'published'|'failed'|'cancelled'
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
  effort:'high', team:true, language:'auto', minStories:3, maxStories:5,
  regions:[], topics:[], scope:'prefer', instructions:'',
  persona:{preset:'concise',text:''},
}

// Older documents embedded a Chinese prompt even for unedited presets.
// Keep handwritten text, and only treat exact legacy copies as built-ins.
export function normalizePersona(value:SettingsFields['persona']):SettingsFields['persona'] {
  if (value.preset==='custom') return {preset:'custom',text:value.text}
  if (value.text && value.text!==personas[value.preset].text) return {preset:'custom',text:value.text}
  return {preset:value.preset,text:'',...(value.customText!==undefined && {customText:value.customText})}
}

// Arrays and model / persona records are atomic options. Empty lists and false
// deliberately override inherited selections, just as explicit text does.
export function resolveSettings(
  global: Partial<SettingsFields> = {},
  slot: Partial<SettingsFields> = {},
  once: Partial<SettingsFields> = {},
): SettingsFields {
  const settings=structuredClone({...defaults, ...global, ...slot, ...once})
  settings.persona=normalizePersona(settings.persona)
  return settings
}

export function settingSource(key: keyof SettingsFields, doc: SettingsDocument, slot?: SettingsSlot) {
  return slot && Object.hasOwn(slot.overrides, key) ? '时段' : Object.hasOwn(doc.global, key) ? '全局' : '内置'
}
