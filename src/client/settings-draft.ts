import type { SettingsDocument, SettingsFields, SettingsSlot } from '../settings.ts'
import { resolveSettings } from '../settings.ts'

export interface Draft { base: SettingsDocument; mine: SettingsDocument }

export interface LanguageOption { readonly id:string; readonly label:string }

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

export function validateDraft(doc: SettingsDocument): string | undefined {
  function check(fields: SettingsFields) {
    if ([fields.minStories,fields.maxStories].some(n=>!Number.isInteger(n)||n<1||n>20)) return '条数应为 1 到 20 的整数。'
    if (fields.minStories > fields.maxStories) return '目标条数的下限不能高于上限。'
    if (!fields.language.trim()) return '请填写简报语言。'
  }
  const error = check(resolveSettings(doc.global))
  if (error) return error
  for (const slot of doc.slots) {
    if (!slot.name.trim()) return '请给简报时段起个名字。'
    const label = '「' + slot.name + '」'
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(slot.time) || !slot.days.length ||
        slot.days.some(d=>!Number.isInteger(d)||d<1||d>7)) return label + '需要时间和至少一个出刊日。'
    if (slot.timeZone!=='UTC' && !slot.timeZone.includes('/')) return label + '的时区无效，请选择列表中的时区。'
    try { new Intl.DateTimeFormat('zh-CN',{timeZone:slot.timeZone}) }
    catch { return label + '的时区无效，请选择列表中的时区。' }
    const error = check(resolveSettings(doc.global,slot.overrides))
    if (error) return label + error
  }
}
