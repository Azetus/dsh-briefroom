import { useId, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { CalendarClock, ChevronLeft, ChevronRight, Play, Plus, Trash2 } from 'lucide-react'
import { canDetach, resolveSettings } from '../settings.ts'
import type { SettingsData, SettingsDocument, SettingsSlot } from '../settings.ts'
import type { ScheduleAction } from './use-settings.ts'

import { useLocale, type Translate } from './i18n.tsx'
import { tagList } from './settings-draft.ts'

const everyDay = [1,2,3,4,5,6,7]
const weekday=(day:number,locale:string,long=false)=>new Date(Date.UTC(2024,0,day))
  .toLocaleDateString(locale,{weekday:long?'long':locale.startsWith('zh')?'narrow':'short',timeZone:'UTC'})
const zones = Intl.supportedValuesOf('timeZone')
const repeat = (days:number[],locale:string,t:Translate) => {
  if (days.length===7) return t('settings.daily')
  if (days.join()==='1,2,3,4,5') return t('settings.weekdays')
  if (days.join()==='6,7') return t('settings.weekends')
  return new Intl.ListFormat(locale,{type:'unit',style:'short'}).format(days.map(d=>weekday(d,locale,true)))
}
const timeZone = (zone:string) => zone==='UTC' || zone.includes('/') ? zone : 'UTC'

interface Scheduling {
  available: boolean
  locked: boolean
  deliveries: SettingsData['deliveries']
  command: (action:ScheduleAction,slotId:string)=>void
}
interface Props extends Scheduling {
  doc: SettingsDocument
  homeZone: string
  change: (next:SettingsDocument)=>void
  open: (id:string)=>void
}
function taskLabel({schedule}:SettingsSlot, available:boolean,t:Translate) {
  if (!schedule) return t('settings.draft')
  if (!available) return t('settings.unknown')
  if (schedule.missing) return t('settings.removedTask')
  if (schedule.problem) return t('settings.reviewTask')
  return schedule.enabled ? t('settings.enabled') : t('settings.paused')
}

function Progress({slot,service}:{slot:SettingsSlot;service:Scheduling}) {
  const {t,locale,message}=useLocale()
  const {schedule}=slot
  if (!schedule) return null
  const delivery=service.deliveries?.[slot.id]
  function when(value:string) {
    // The time zone can be incomplete while the user edits a bound slot.
    try {
      return new Date(value).toLocaleString(locale,{
        timeZone:slot.timeZone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',
      })
    } catch { return value }
  }
  return <div className="brs-progress">
    {service.available && (schedule.problem || schedule.missing
      ? <p>{schedule.problem ? message(schedule.problem) : t('settings.missing')}
        {canDetach(schedule) && <> {!schedule.missing && t('settings.nativeRetained',{id:schedule.id})} {t('settings.detachHint')}</>}</p>
      : schedule.enabled && schedule.nextAt && <small>{t('settings.next',{time:when(schedule.nextAt)})}</small>)}
    {schedule.deliveryError && <p>{message(schedule.deliveryError)}</p>}
    {!delivery && schedule.lastAt && <small>{t('settings.last',{time:when(schedule.lastAt)})}</small>}
    {delivery && <small>{delivery.unconfirmed?t('settings.unconfirmed'):t('settings.latest')} {when(schedule.lastAt ?? delivery.scheduledAt)}
      {schedule.lastAt && Date.parse(schedule.lastAt)-Date.parse(delivery.scheduledAt)>=60_000 &&
        t('settings.originalTime',{time:when(delivery.scheduledAt)})} · {t('settings.'+delivery.status)}
      {delivery.status==='skipped' && delivery.skipReason && ' · '+t('settings.skipReason.'+delivery.skipReason)}
      {delivery.status==='published' && delivery.read!==undefined && ' · '+t(delivery.read?'settings.read':'settings.unread')}
    </small>}
    {delivery?.error && <p>{message(delivery.error)}</p>}
  </div>
}

function Actions({slot,service}:{slot:SettingsSlot;service:Scheduling}) {
  const {t}=useLocale()
  const {schedule,id}=slot
  const {available,locked,command}=service
  if (!available || schedule?.problem || schedule?.missing) return null
  if (!schedule) return <Button size="sm" variant="outline" disabled={locked}
    onClick={()=>command('enable',id)}>{t('settings.enable')}</Button>
  const status=service.deliveries?.[id]?.status
  return <span className="brs-line">
    <Button size="sm" disabled={locked} onClick={()=>command(schedule.enabled?'pause':'resume',id)}>
      {schedule.enabled?t('settings.pause'):t('settings.resume')}
    </Button>
    <Button size="sm" variant="outline" icon={<Play size={13}/>}
      disabled={locked || status==='queued' || status==='running'} onClick={()=>command('run',id)}>{t('settings.run')}</Button>
  </span>
}

export function Slots({doc,homeZone,change,open,...service}:Props) {
  const {t,locale}=useLocale()
  const [edit, setEdit] = useState('')
  const [deleting,setDeleting] = useState<number>()
  const current=doc.slots.find(s=>s.id===edit)
  const listId = useId()
  function create() {
    const n=doc.slots.length
    const slot:SettingsSlot={
      id:crypto.randomUUID(),name:n===0?t('settings.morning'):n===1?t('settings.evening'):t('settings.newSlot',{number:n+1}),time:n===1?'19:00':'08:00',
      days:everyDay,timeZone:timeZone(homeZone),overrides:{},
    }
    change({...doc,slots:[...doc.slots,slot]})
    setEdit(slot.id)
    setDeleting(undefined)
  }
  const add = <Button variant="outline" size="sm" disabled={doc.slots.length>=20}
    icon={<Plus size={14}/>} onClick={create}>{t('settings.addSlot')}</Button>
  if (!current) return <>
    {!doc.slots.length ? <div className="brs-empty">
      <CalendarClock size={32} strokeWidth={1.5}/>
      <strong>{t('settings.empty')}</strong>
      <p>{t('settings.emptyHint')}</p>
      {add}
    </div> : <>
      {service.available && doc.slots.some(s=>s.schedule?.enabled && !s.schedule.problem) && <p className="brs-note">
        {t('settings.pauseHint')}
      </p>}
      {doc.slots.map(s=>{
        const v=resolveSettings(doc.global,s.overrides)
        return <div className="brs-slot" key={s.id} role="group" aria-label={s.name+' · '+s.time}>
          <div className="brs-between">
            <strong>{s.name} · {s.time}</strong>
            <small>{taskLabel(s,service.available,t)}</small>
          </div>
          <p>{repeat(s.days,locale,t)} · {s.timeZone}</p>
          <p>{tagList(v.regions,'regions',locale,t)} · {tagList(v.topics,'topics',locale,t)} · {t('settings.range',{min:v.minStories,max:v.maxStories})}</p>
          <Progress slot={s} service={service}/>
          <div className="brs-between">
            <span className="brs-line">
              <Button size="sm" onClick={()=>{setEdit(s.id);setDeleting(undefined)}}>{t('settings.editSlot')}</Button>
              <Button size="sm" onClick={()=>open(s.id)}>{t('settings.overrides')}</Button>
            </span>
            <Actions slot={s} service={service}/>
          </div>
        </div>
      })}
      {add}
    </>}
  </>
  function patch(delta:Partial<SettingsSlot>) {
    setDeleting(undefined)
    change({...doc,slots:doc.slots.map(s=>s.id===edit?{...s,...delta}:s)})
  }
  const back = () => {setEdit('');setDeleting(undefined)}
  const bound=current.schedule
  const detached=bound?.missing || bound?.problem
  const blocked=!!bound && (!service.available || service.locked || (!!detached && !canDetach(bound)))
  function remove(action:'delete'|'unlink') {
    if (bound) {
      service.command(action,edit)
      setDeleting(undefined)
    } else {
      change({...doc,slots:doc.slots.filter(s=>s.id!==edit)})
      back()
    }
  }
  return <div className="brs-slot-edit">
    <div className="brs-between">
      <Button size="sm" icon={<ChevronLeft size={15}/>} onClick={back}>{t('settings.allSlots')}</Button>
      <Button size="sm" icon={<Trash2 size={14}/>} disabled={blocked}
        onClick={()=>setDeleting(doc.version)}>{bound?t('settings.deleteSlot'):t('settings.deleteDraft')}</Button>
    </div>
    {deleting===doc.version ? <div className="brs-banner brs-remove" role="alert">
      <span>{bound && (detached ? t('settings.unlinkHint') : t('settings.deleteHint'))}
        {t('settings.deleteConfirm',{name:current.name})}</span>
      <Button size="sm" onClick={()=>setDeleting(undefined)}>{t('settings.cancel')}</Button>
      {bound && <Button size="sm" variant="outline" disabled={blocked} onClick={()=>remove('unlink')}>{t('settings.keepDraft')}</Button>}
      <Button size="sm" variant="outline" disabled={blocked} onClick={()=>remove('delete')}>{t('settings.delete')}</Button>
    </div> : <div className="brs-schedule">
      <div className="brs-between">
        <strong>{taskLabel(current,service.available,t)}</strong>
        <Actions slot={current} service={service}/>
      </div>
      <Progress slot={current} service={service}/>
    </div>}
    <fieldset disabled={!!bound && (!!detached || !service.available)}>
      <label className="brs-field"><strong>{t('settings.slotName')}</strong>
        <input className="brs-input" maxLength={120} value={current.name} onChange={e=>patch({name:e.target.value})}/>
      </label>
      <label className="brs-field"><strong>{t('settings.time')}</strong>
        <input className="brs-input" type="time" value={current.time} onChange={e=>patch({time:e.target.value})}/>
      </label>
      <label className="brs-field"><strong>{t('settings.zone')}</strong>
        <input className="brs-input" aria-label={t('settings.zone')} list={listId} maxLength={100} value={current.timeZone}
          placeholder="Asia/Shanghai" onChange={e=>patch({timeZone:e.target.value})}/>
      </label>
      <datalist id={listId}>{[...new Set([timeZone(homeZone),'UTC',...zones])].map(zone=><option key={zone}>{zone}</option>)}</datalist>
      <div className="brs-field brs-stack">
        <div className="brs-between"><strong>{t('settings.days')}</strong><span className="brs-line">
          <Button size="sm" onClick={()=>patch({days:everyDay})}>{t('settings.daily')}</Button>
          <Button size="sm" onClick={()=>patch({days:everyDay.slice(0,5)})}>{t('settings.weekdays')}</Button>
          <Button size="sm" onClick={()=>patch({days:[6,7]})}>{t('settings.weekends')}</Button>
        </span></div>
        <div className="brs-tags brs-days">
          {everyDay.map(d=>{
            const on=current.days.includes(d)
            return <button key={d} type="button" aria-label={weekday(d,locale,true)} aria-pressed={on}
              onClick={()=>patch({days:on?current.days.filter(n=>n!==d):[...current.days,d].sort()})}>{weekday(d,locale)}</button>
          })}
        </div>
      </div>
    </fieldset>
    <div className="brs-between brs-slot-bottom">
      <Button variant="outline" onClick={back}>{t('settings.done')}</Button>
      <Button onClick={()=>open(edit)}>{t('settings.content')} <ChevronRight size={14}/></Button>
    </div>
  </div>
}
