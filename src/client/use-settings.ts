import { useCallback, useEffect, useRef, useState } from 'react'
import type { SettingsData, SettingsDocument, SettingsUpdate } from '../settings.ts'
import { canDetach } from '../settings.ts'
import { mergeDraft, same, validateDraft } from './settings-draft.ts'
import { useLocale } from './i18n.tsx'
import type { Draft } from './settings-draft.ts'

const receipts = {
  enable:'settings.enabledAck',pause:'settings.paused',resume:'settings.resumed',run:'settings.requested',delete:'settings.deleted',unlink:'settings.unlinked',
}
export type ScheduleAction = keyof typeof receipts
type ScheduleCommand = {action: ScheduleAction; slotId: string; version: number}

async function request(signal: AbortSignal, since?: number, patch?: SettingsUpdate | ScheduleCommand): Promise<SettingsData | undefined> {
  const res = await fetch('briefroom/settings' + (since === undefined ? '' : '?since=' + since), {
    method:patch ? 'POST' : 'GET', credentials:'same-origin', cache:'no-store', signal,
    headers:{'X-Briefroom':'1', ...(patch ? {'Content-Type':'application/json'} : {})},
    body: patch ? JSON.stringify(patch) : undefined,
  })
  if (res.status === 204 && !patch) return
  if (!res.headers.get('content-type')?.includes('application/json')) throw new Error('settings.login')
  const result = await res.json()
  if (!res.ok || !result.document || !result.catalog) throw new Error(result.error || 'settings.readError')
  return result
}

// DSH may unmount the bundle page or reader when switching panels. Keep
// unsaved work in this window only. Neither entrance can save the other's draft.
const drafts = new Map<string,Draft>()

export function useSettings(entry: 'reader' | 'plugin') {
  const {t,message}=useLocale()
  const localize=(value:string)=>value.startsWith('settings.') ? t(value) : message(value)
  const [data, setData] = useState<SettingsData>()
  const [draft, setDraft] = useState<Draft | undefined>(() => drafts.get(entry))
  const [error, setError] = useState('')
  const [offline, setOffline] = useState('')
  const [saved, setSaved] = useState('')
  const [retained, setRetained] = useState('')
  const [saving, setSaving] = useState(false)
  const reading = useRef<AbortController | null>(null)
  const busy = useRef(false)
  const version = useRef<number | undefined>(undefined)
  const mounted = useRef(false)
  const receive = (next: SettingsData) => {
    setData(next)
    version.current = next.document.version
    setOffline('')
  }
  const refresh = useCallback(async (full = true) => {
    if (busy.current) return
    if (!full && (reading.current || document.hidden)) return
    reading.current?.abort()
    const ctrl = new AbortController()
    reading.current = ctrl
    try {
      const next = await request(AbortSignal.any([ctrl.signal,AbortSignal.timeout(15000)]),full ? undefined : version.current)
      if (ctrl.signal.aborted) return
      // The version covers editable settings only. DSH can report delivery,
      // publication or reading progress without advancing this revision.
      if (next) receive(next)
      else setOffline('')
    } catch (e) {
      if (!ctrl.signal.aborted) setOffline(e instanceof TypeError || e instanceof DOMException
        ? 'settings.reconnecting' : (e as Error).message)
    } finally {
      if (reading.current === ctrl) reading.current = null
    }
  },[])
  useEffect(() => {
    mounted.current = true
    let round = 0
    const resume = () => { if (!document.hidden) void refresh() }
    void refresh()
    const timer = setInterval(() => {
      if (!document.hidden && !reading.current) void refresh(++round % 8 === 0)
    },4000)
    window.addEventListener('online',resume)
    window.addEventListener('focus',resume)
    document.addEventListener('visibilitychange',resume)
    return () => {
      mounted.current = false
      reading.current?.abort()
      clearInterval(timer)
      window.removeEventListener('online',resume)
      window.removeEventListener('focus',resume)
      document.removeEventListener('visibilitychange',resume)
    }
  },[refresh])
  useEffect(() => {
    if (!draft) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload',warn)
    return () => window.removeEventListener('beforeunload',warn)
  },[draft])
  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(()=>setSaved(''),3000)
    return () => clearTimeout(timer)
  },[saved])

  const latest = data?.document
  const doc = draft?.mine ?? latest
  const conflict = draft && latest && !same(draft.base,latest) ? mergeDraft(draft,latest) : undefined
  const issue = doc && validateDraft(doc,t)
  const change = (mine?: SettingsDocument, base = draft?.base ?? latest) => {
    if (busy.current) return
    const next = mine && base && !same(mine,base) ? {base,mine} : undefined
    if (next) drafts.set(entry,next)
    else drafts.delete(entry)
    setDraft(next)
    setError('')
    setSaved('')
  }
  async function write(update: SettingsUpdate | ScheduleCommand) {
    if (busy.current) return
    busy.current = true
    reading.current?.abort()
    setSaving(true)
    setRetained('')
    setError('')
    setSaved('')
    try {
      const next = await request(AbortSignal.timeout(40000),undefined,update)
      if (!next) throw new Error('settings.noAck')
      if (draft && drafts.get(entry) === draft) drafts.delete(entry)
      if (!mounted.current) return
      receive(next)
      setDraft(undefined)
      if ('action' in update) {
        const old=data?.document.slots.find(s=>s.id===update.slotId)?.schedule
        const current=next.document.slots.find(s=>s.id===update.slotId)?.schedule
        if ((update.action==='delete'||update.action==='unlink') && old && canDetach(old) && !old.missing) {
          setRetained(old.id)
        }
        setSaved(current?.problem ? 'settings.reviewTask' : receipts[update.action])
      } else setSaved('settings.saved')
    } catch (e) {
      if (!mounted.current) return
      if (e instanceof TypeError || e instanceof DOMException) {
        setOffline('settings.checkPending')
        setError('settings.noResult')
      } else setError((e as Error).message)
    } finally {
      busy.current = false
      if (mounted.current) { setSaving(false); void refresh() }
    }
  }
  function save() {
    if (!draft || !latest || issue || conflict) return
    const {mine,base} = draft
    const update: SettingsUpdate = {version:base.version}
    if (!same(mine.global,base.global)) update.global = mine.global
    if (!same(mine.slots,base.slots)) update.slots = mine.slots
    return write(update)
  }
  function command(action: ScheduleAction, slotId: string) {
    if (!latest || draft || offline || !data?.scheduleAvailable) return
    return write({action,slotId,version:latest.version})
  }
  return { doc, catalog:data?.catalog, dirty:!!draft, change, issue, conflict,
    scheduleAvailable:!!data?.scheduleAvailable, deliveries:data?.deliveries, command,
    merge:()=>change(conflict?.result,latest), save, saving,
    saved:saved && (retained ? t(saved)+' '+t('settings.nativeRetained',{id:retained}) : t(saved)),
    offline:offline && localize(offline), error:error && localize(error), refresh,
    reload:()=>{setError('');return refresh()} }
}
