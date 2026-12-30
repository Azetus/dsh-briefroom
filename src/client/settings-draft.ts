import type { SettingsDocument, SettingsFields, SettingsSlot } from '../settings.ts'
import { isMaxSubagents, resolveSettings } from '../settings.ts'
import { scopePresets } from '../topics.ts'
import { defaultT, type Translate } from './dictionaries.ts'

export interface Draft { base: SettingsDocument; mine: SettingsDocument }

export interface LanguageOption { readonly id:string; readonly label:string }

export function tagList(values:string[],kind:keyof typeof scopePresets,locale:string,t:Translate) {
  if (!values.length) return t(kind==='regions'?'settings.world':'settings.all')
  const labels=values.map(value=>{
    const key=scopePresets[kind].get(value)
    return key ? t(key) : value
  })
  return new Intl.ListFormat(locale,{type:'unit',style:'short'}).format(labels)
}

// Use DSH's own display order and self-names. Keep the persisted text of
// older selections, including languages that now belong under "Other".
export function languageMenu(locales:readonly LanguageOption[],language:string,t:Translate) {
  const choices=[
    {value:'auto',label:t('settings.auto')},
    ...locales.map(({id,label})=>({
      value:id==='zh' && language==='简体中文' ? language : label,
      label,
    })),
    {value:'',label:t('settings.otherLanguage')},
  ]
  const selected=choices.find(choice=>choice.value===language && choice.value!=='')
  return {choices,value:selected?.value ?? '',label:selected?.label ?? language}
}

export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  return Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => Object.hasOwn(b,key) && same(Reflect.get(a,key),Reflect.get(b,key)))
}

// Changes on different fields (including independent overrides) can coexist.
// Overlapping edits require an explicit choice before the next save.
export function mergeDraft({base,mine}: Draft, latest: SettingsDocument) {
  let conflicts = 0
  function mergeKeys<T extends object>(before: T, local: T, remote: T): T {
    const out = {...remote}
    for (const key of new Set([...Object.keys(before), ...Object.keys(local)]) as Set<keyof T>) {
      if (same(local[key],before[key])) continue
      if (!same(remote[key],before[key]) && !same(remote[key],local[key])) conflicts++
      if (Object.hasOwn(local,key)) out[key] = local[key]
      else delete out[key]
    }
    return out
  }
  const slots: SettingsSlot[] = []
  const ids = new Set([...latest.slots, ...mine.slots].map(s=>s.id))
  for (const id of ids) {
    const old = base.slots.find(s=>s.id===id)
    const a = mine.slots.find(s=>s.id===id)
    const b = latest.slots.find(s=>s.id===id)
    if (same(old,a)) {
      if (b) slots.push(b)
    } else if (a && b && old) {
      // A local draft may change the timing, but only DSH can change the binding.
      const {overrides: prior, schedule: _priorSchedule, ...original} = old
      const {overrides: local, schedule: _localSchedule, ...left} = a
      const {overrides: remote, ...right} = b
      slots.push({...mergeKeys(original,left,right),overrides:mergeKeys(prior,local,remote)})
    } else {
      if (!same(b,old) && !same(a,b)) conflicts++
      // A remote deletion can only be restored as a draft. Conversely, a
      // draft removed locally might since have acquired a live task.
      if (b?.schedule) slots.push(b)
      else if (a) {
        const {schedule, ...unbound} = a
        slots.push(unbound)
      }
    }
  }
  const result = {version:latest.version, global:mergeKeys(base.global,mine.global,latest.global), slots}
  return {result,conflicts}
}

type Style=SettingsFields['persona']

// Preserve verbatim custom instructions even while a built-in preset is active.
export function chooseStyle(previous:Style,preset:Style['preset'],copy?:string):Style {
  const customText=previous.preset==='custom' ? previous.text : previous.customText
  if(preset==='custom') return {preset,text:copy ?? customText ?? ''}
  return {preset,text:'',...(customText && {customText})}
}

export function validateDraft(doc: SettingsDocument,t:Translate=defaultT): string | undefined {
  function check(fields: SettingsFields) {
    // A cleared numeric input has valueAsNumber=NaN. Never serialize it as null (unlimited).
    if (!isMaxSubagents(fields.maxSubagents)) return t('settings.invalidSubagents')
    if ([fields.minStories,fields.maxStories].some(n=>!Number.isInteger(n)||n<1||n>20)) return t('settings.invalidCount')
    if (fields.minStories > fields.maxStories) return t('settings.invalidRange')
    if (!fields.language.trim()) return t('settings.invalidLanguage')
  }
  const error = check(resolveSettings(doc.global))
  if (error) return error
  for (const slot of doc.slots) {
    if (!slot.name.trim()) return t('settings.invalidName')
    const invalid=(detail:string)=>t('settings.slotError',{name:slot.name,detail})
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(slot.time) || !slot.days.length ||
        slot.days.some(d=>!Number.isInteger(d)||d<1||d>7)) return invalid(t('settings.invalidTime'))
    if (slot.timeZone!=='UTC' && !slot.timeZone.includes('/')) return invalid(t('settings.invalidZone'))
    try { new Intl.DateTimeFormat('en',{timeZone:slot.timeZone}) }
    catch { return invalid(t('settings.invalidZone')) }
    const error = check(resolveSettings(doc.global,slot.overrides))
    if (error) return invalid(error)
  }
}
