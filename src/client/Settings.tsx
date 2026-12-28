import { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ArrowLeft, CalendarClock, Check, Eye, Feather, Info, NotebookText, RefreshCw, SlidersHorizontal, Tags, UserRound } from 'lucide-react'
import { useLocale } from './i18n.tsx'
import { LibrarySettings } from './LibrarySettings.tsx'
import { SourceSettings } from './SourceSettings.tsx'
import type { SettingsFields } from '../settings.ts'
import type { BriefroomProps } from '../shared.ts'
import { General, Preferences, Preview, Select, Style } from './SettingsFields.tsx'
import { Slots } from './SettingsSlots.tsx'
import { useSettings } from './use-settings.ts'
import './settings.css'

const sections = {
  general:{icon:SlidersHorizontal},
  slots:{icon:CalendarClock},
  topics:{icon:Tags},
  style:{icon:Feather},
  memory:{icon:UserRound},
  sources:{icon:NotebookText},
  preview:{icon:Eye},
}
type Section = keyof typeof sections
type Confirm = 'leave' | 'discard' | undefined

export function settingsSection(hash?:string):Section | undefined {
  if(hash==='#briefroom/settings') return 'general'
  if(hash==='#briefroom/settings/slots') return 'slots'
  if(hash==='#briefroom/settings/sources') return 'sources'
}

export function Settings({onBack,onOpen,onGenerate,generating}: {
  onOpen:BriefroomProps['onOpen']
  onBack?:()=>void; onGenerate?:BriefroomProps['onGenerate']; generating?:boolean
}) {
  const {t,locale,message}=useLocale()
  const service = useSettings(onBack ? 'reader' : 'plugin')
  const {doc,catalog,dirty,change,issue,conflict,save,saving,saved,offline,error} = service
  const [section,setSection] = useState<Section>(()=>onBack ? settingsSection(location.hash) ?? 'general' : 'general')
  const [id,setId] = useState('')
  const [confirm,setConfirm] = useState<Confirm>()
  const [starting,setStarting] = useState(false)
  const [refreshing,setRefreshing] = useState(false)
  const [failure,setFailure] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const slot = doc?.slots.find(s=>s.id===id)
  async function generate() {
    if (!doc || !onGenerate || starting || generating || dirty || (id && !slot)) return
    setStarting(true)
    setFailure('')
    try {
      await onGenerate(undefined,{version:doc.version,slotId:slot?.id})
      onBack?.()
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : 'settings.startError')
      void service.refresh()
    } finally { setStarting(false) }
  }
  const back = () => {
    if (saving) return
    if (dirty) setConfirm('leave')
    else onBack?.()
  }
  const standalone = !!onBack
  useEffect(()=>{
    if (standalone) root.current?.focus({preventScroll:true})
  },[standalone])
  useEffect(()=>{
    if (doc && id && !slot) setId('')
  },[doc,id,slot])
  async function refreshSlots() {
    if (refreshing || saving) return
    setRefreshing(true)
    try { await service.reload() }
    finally { setRefreshing(false) }
  }
  function go(next:Section) {
    setSection(next)
    setConfirm(undefined)
    if (next==='slots') void refreshSlots()
    if (onBack) root.current?.scrollTo(0,0)
  }
  function update(fields:Partial<SettingsFields>) {
    if (!doc) return
    change(slot ? {...doc,slots:doc.slots.map(s=>s===slot?{...s,overrides:fields}:s)} : {...doc,global:fields})
  }
  const form = doc && catalog ? {doc,slot,catalog,update} : null
  const schedule = section==='slots'
  const immediate = section==='memory' || section==='sources'
  return <div ref={root} tabIndex={-1} className={'brs '+(onBack?'brs-page':'brs-inline')}
    aria-label={t('settings.heading')} role="region" lang={locale} onKeyDown={e=>{
      if (!onBack || e.key!=='Escape' || e.nativeEvent.isComposing || e.defaultPrevented) return
      e.stopPropagation()
      if (confirm) setConfirm(undefined)
      else back()
    }}>
    <div className="brs-sticky">
      <div className="brs-toolbar">
        <div className="brs-line">
          {onBack && <Button size="sm" onClick={back} disabled={saving} icon={<ArrowLeft size={17}/>} aria-label={t('settings.back')} title={t('settings.back')}>
            <span className="brs-back-label">{t('settings.back')}</span>
          </Button>}
          <strong>{t('settings.heading')}</strong>
        </div>
        <div className="brs-line">
          {saved && !dirty && <span className="brs-saved" role="status"><Check size={14}/>{saved}</span>}
          {dirty && <Button size="sm" disabled={saving} onClick={()=>setConfirm('discard')}>{t('settings.undo')}</Button>}
          {(!immediate || dirty) && <Button variant="primary" disabled={!dirty || saving || !!issue || !!conflict || !doc || !catalog}
            onClick={()=>{setConfirm(undefined);void save()}}>{saving ? dirty ? t('settings.saving') : t('settings.processing') : t('settings.save')}</Button>}
        </div>
      </div>
      {(offline || error || issue) && <div role="alert" className="brs-banner">
        <span>{offline || error || issue}</span>
        {offline && <Button size="sm" onClick={()=>void service.refresh()}>{t('settings.retry')}</Button>}
      </div>}
      {confirm && dirty ? <div role="alert" className="brs-banner">
        <span>{confirm==='leave'?t('settings.leave'):t('settings.discard')}</span>
        <Button size="sm" onClick={()=>setConfirm(undefined)}>{t('settings.continue')}</Button>
        <Button size="sm" variant="outline" onClick={()=>{
          change();setConfirm(undefined)
          if (confirm==='leave') onBack?.()
        }}>{confirm==='leave'?t('settings.discardBack'):t('settings.confirmDiscard')}</Button>
      </div> : conflict && <div role="alert" className="brs-banner">
        <span>{conflict.conflicts ? t('settings.conflict',{count:conflict.conflicts}) : t('settings.canMerge')}</span>
        <Button size="sm" onClick={()=>setConfirm('discard')}>{t('settings.loadLatest')}</Button>
        <Button size="sm" variant="outline" onClick={service.merge}>{conflict.conflicts?t('settings.keepMine'):t('settings.merge')}</Button>
      </div>}
    </div>
    {!form ? !offline && <p className="brs-loading" role="status">{t('settings.loading')}</p> :
      <div className="brs-layout">
        <nav className="brs-nav" aria-label={t('settings.sections')}>
          {(Object.keys(sections) as Section[]).map(key=>{
            const {icon:Icon} = sections[key]
            const label=t('settings.'+key)
            return <button type="button" className={'brs-nav-'+key} key={key}
              aria-current={section===key?'page':undefined} onClick={()=>go(key)}>
              <Icon size={17} strokeWidth={1.75}/><span>{label}</span>
            </button>
          })}
        </nav>
        <section className="brs-main">
          <div className="brs-between brs-heading">
            <h2>{t('settings.'+section)}</h2>
            {schedule && <Button icon={<RefreshCw size={14}/>} size="sm" disabled={saving || refreshing}
              onClick={()=>void refreshSlots()}>{refreshing?t('settings.refreshing'):t('settings.refresh')}</Button>}
            {!schedule && !immediate && form.doc.slots.length>0 && <Select label={t('settings.target')} value={slot?.id ?? ''} onChange={setId}>
              <option value="">{t('settings.global')}</option>
              {form.doc.slots.map(s=><option key={s.id} value={s.id}>{s.name || t('settings.unnamed')} · {s.time}</option>)}
            </Select>}
          </div>
          {schedule ? <p>{!service.scheduleAvailable
            ? t('settings.noService')
            : dirty ? t('settings.saveSchedule')
            : t('settings.scheduleHint')}</p>
            : section==='preview' && onGenerate ? <>
              <div className="brs-between brs-trial">
                <span>{dirty ? t('settings.saveFirst') : slot ? t('settings.once') : t('settings.useGlobal')}</span>
                <Button size="sm" variant="primary" disabled={starting || generating || dirty || saving || !!offline || !!(id && !slot)}
                  onClick={()=>void generate()}>{generating || starting ? t('settings.running') : t('settings.generate')}</Button>
              </div>
              {failure && <p role="alert">{failure==='settings.startError'?t(failure):message(failure)}</p>}
            </> : section==='preview' ? <p>{t('settings.previewHint')}</p>
            : immediate ? null
            : slot ? <p>{t('settings.override',{name:slot.name})}</p>
            : section==='topics' ? <p>{t('settings.topicHint')}</p>
            : section==='style' ? <p>{t('settings.styleHint')}</p> : null}
          <fieldset disabled={saving} key={schedule || immediate ? section : slot?.id ?? 'global'}>
            {section==='general' && <General {...form}/>}
            {section==='memory' && <LibrarySettings onOpen={onOpen}/>}
            {section==='sources' && <SourceSettings/>}
            {section==='topics' && <Preferences {...form}/>}
            {section==='style' && <Style {...form}/>}
            {section==='preview' && <Preview {...form}/>}
            {schedule && <Slots doc={form.doc} homeZone={form.catalog.timeZone} change={change}
              available={service.scheduleAvailable} deliveries={service.deliveries} command={service.command}
              locked={dirty || !!offline || refreshing}
              open={next=>{setId(next);go('topics')}}/>}
          </fieldset>
          {!schedule && !immediate && <p className="brs-note"><Info size={14}/>{slot ? t('settings.slotOnly') : t('settings.future')}</p>}
        </section>
      </div>}
  </div>
}
