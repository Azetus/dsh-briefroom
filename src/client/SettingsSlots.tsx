import { useId, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { CalendarClock, ChevronLeft, ChevronRight, Play, Plus, Trash2 } from 'lucide-react'
import { resolveSettings } from '../settings.ts'
import type { SettingsData, SettingsDocument, SettingsSlot } from '../settings.ts'
import type { ScheduleAction } from './use-settings.ts'

const week = ['一','二','三','四','五','六','日']
const everyDay = week.map((_,i)=>i+1)
const zones = Intl.supportedValuesOf('timeZone')
const repeat = (days:number[]) => {
  if (days.length===7) return '每天'
  if (days.join()==='1,2,3,4,5') return '工作日'
  if (days.join()==='6,7') return '周末'
  return '周'+days.map(d=>week[d-1]).join('、')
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
const stages = {queued:'排队中',running:'采编中',published:'已出刊',failed:'未出刊',cancelled:'已取消'}
function taskLabel({schedule}:SettingsSlot, available:boolean) {
  if (!schedule) return '草稿'
  if (!available) return '状态待核对'
  if (schedule.missing) return '任务已删除'
  if (schedule.problem) return '需检查任务'
  return schedule.enabled ? '已启用' : '已暂停'
}

function Progress({slot,service}:{slot:SettingsSlot;service:Scheduling}) {
  const {schedule}=slot
  if (!schedule) return null
  const delivery=service.deliveries?.[slot.id]
  function when(value:string) {
    // The time zone can be incomplete while the user edits a bound slot.
    try {
      return new Date(value).toLocaleString('zh-CN',{
        timeZone:slot.timeZone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',
      })
    } catch { return value }
  }
  return <div className="brs-progress">
    {service.available && (schedule.problem || schedule.missing
      ? <p>{schedule.problem || 'DSH 中已没有这个任务。'} 可在编辑时段中解除关联，保留草稿。</p>
      : schedule.enabled && schedule.nextAt && <small>下次采编 {when(schedule.nextAt)}</small>)}
    {schedule.deliveryError && <p>{schedule.deliveryError}</p>}
    {!delivery && schedule.lastAt && <small>上次投递 {when(schedule.lastAt)} · 暂无采编回执，请核对原生会话</small>}
    {delivery && <small>{delivery.unconfirmed?'投递待核实':'最近投递'} {when(schedule.lastAt ?? delivery.scheduledAt)}
      {schedule.lastAt && Date.parse(schedule.lastAt)-Date.parse(delivery.scheduledAt)>=60_000 &&
        '（原计划 '+when(delivery.scheduledAt)+'）'} · {stages[delivery.status]}
      {delivery.status==='published' && delivery.read!==undefined && (delivery.read?' · 已读':' · 未读')}
    </small>}
    {delivery?.error && <p>{delivery.error}</p>}
  </div>
}

function Actions({slot,service}:{slot:SettingsSlot;service:Scheduling}) {
  const {schedule,id}=slot
  const {available,locked,command}=service
  if (!available || schedule?.problem || schedule?.missing) return null
  if (!schedule) return <Button size="sm" variant="outline" disabled={locked}
    onClick={()=>command('enable',id)}>启用定时</Button>
  const status=service.deliveries?.[id]?.status
  return <span className="brs-line">
    <Button size="sm" disabled={locked} onClick={()=>command(schedule.enabled?'pause':'resume',id)}>
      {schedule.enabled?'暂停':'恢复'}
    </Button>
    <Button size="sm" variant="outline" icon={<Play size={13}/>}
      disabled={locked || status==='queued' || status==='running'} onClick={()=>command('run',id)}>立即执行</Button>
  </span>
}

export function Slots({doc,homeZone,change,open,...service}:Props) {
  const [edit, setEdit] = useState('')
  const [deleting,setDeleting] = useState<number>()
  const current=doc.slots.find(s=>s.id===edit)
  const listId = useId()
  function create() {
    const n=doc.slots.length
    const slot:SettingsSlot={
      id:crypto.randomUUID(),name:n===0?'晨报':n===1?'晚报':'时段 '+(n+1),time:n===1?'19:00':'08:00',
      days:everyDay,timeZone:timeZone(homeZone),overrides:{},
    }
    change({...doc,slots:[...doc.slots,slot]})
    setEdit(slot.id)
    setDeleting(undefined)
  }
  const add = <Button variant="outline" size="sm" disabled={doc.slots.length>=20}
    icon={<Plus size={14}/>} onClick={create}>添加时段草稿</Button>
  if (!current) return <>
    {!doc.slots.length ? <div className="brs-empty">
      <CalendarClock size={32} strokeWidth={1.5}/>
      <strong>还没有简报时段</strong>
      <p>可以先为晨报、晚报或周报分别设置内容和风格。</p>
      {add}
    </div> : <>
      {doc.slots.some(s=>s.schedule?.enabled) && <p className="brs-note">
        停用或卸载简报室前，请先暂停定时出刊。DSH 会保留已启用的自动化任务。
      </p>}
      {doc.slots.map(s=>{
        const v=resolveSettings(doc.global,s.overrides)
        return <div className="brs-slot" key={s.id} role="group" aria-label={s.name+' · '+s.time}>
          <div className="brs-between">
            <strong>{s.name} · {s.time}</strong>
            <small>{taskLabel(s,service.available)}</small>
          </div>
          <p>{repeat(s.days)} · {s.timeZone}</p>
          <p>{v.regions.join('、')||'全球'} · {v.topics.join('、')||'综合'} · {v.minStories}–{v.maxStories} 条</p>
          <Progress slot={s} service={service}/>
          <div className="brs-between">
            <span className="brs-line">
              <Button size="sm" onClick={()=>{setEdit(s.id);setDeleting(undefined)}}>编辑时段</Button>
              <Button size="sm" onClick={()=>open(s.id)}>专属设置</Button>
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
  const blocked=!!bound && (!service.available || service.locked)
  const detached=bound?.missing || bound?.problem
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
      <Button size="sm" icon={<ChevronLeft size={15}/>} onClick={back}>全部时段</Button>
      <Button size="sm" icon={<Trash2 size={14}/>} disabled={blocked}
        onClick={()=>setDeleting(doc.version)}>{bound?'删除时段':'删除草稿'}</Button>
    </div>
    {deleting===doc.version ? <div className="brs-banner brs-remove" role="alert">
      <span>{bound && (detached ? '仅解除关联，不会改动 DSH 中的任务。' : '这会删除 DSH 中的定时任务。')}
        要{bound && '同时'}删除「{current.name}」及其专属设置吗？</span>
      <Button size="sm" onClick={()=>setDeleting(undefined)}>取消</Button>
      {bound && <Button size="sm" variant="outline" disabled={blocked} onClick={()=>remove('unlink')}>仅保留草稿</Button>}
      <Button size="sm" variant="outline" disabled={blocked} onClick={()=>remove('delete')}>确认删除</Button>
    </div> : <div className="brs-schedule">
      <div className="brs-between">
        <strong>{taskLabel(current,service.available)}</strong>
        <Actions slot={current} service={service}/>
      </div>
      <Progress slot={current} service={service}/>
    </div>}
    <fieldset disabled={!!bound && (!!detached || !service.available)}>
      <label className="brs-field"><strong>时段名称</strong>
        <input className="brs-input" maxLength={120} value={current.name} onChange={e=>patch({name:e.target.value})}/>
      </label>
      <label className="brs-field"><strong>出刊时间</strong>
        <input className="brs-input" type="time" value={current.time} onChange={e=>patch({time:e.target.value})}/>
      </label>
      <label className="brs-field"><strong>时区</strong>
        <input className="brs-input" aria-label="时区" list={listId} maxLength={100} value={current.timeZone}
          placeholder="Asia/Shanghai" onChange={e=>patch({timeZone:e.target.value})}/>
      </label>
      <datalist id={listId}>{[...new Set([timeZone(homeZone),'UTC',...zones])].map(zone=><option key={zone}>{zone}</option>)}</datalist>
      <div className="brs-field brs-stack">
        <div className="brs-between"><strong>重复日期</strong><span className="brs-line">
          <Button size="sm" onClick={()=>patch({days:everyDay})}>每天</Button>
          <Button size="sm" onClick={()=>patch({days:everyDay.slice(0,5)})}>工作日</Button>
          <Button size="sm" onClick={()=>patch({days:[6,7]})}>周末</Button>
        </span></div>
        <div className="brs-tags brs-days">
          {everyDay.map(d=>{
            const on=current.days.includes(d)
            return <button key={d} type="button" aria-label={'周'+week[d-1]} aria-pressed={on}
              onClick={()=>patch({days:on?current.days.filter(n=>n!==d):[...current.days,d].sort()})}>{week[d-1]}</button>
          })}
        </div>
      </div>
    </fieldset>
    <div className="brs-between brs-slot-bottom">
      <Button variant="outline" onClick={back}>完成编辑</Button>
      <Button onClick={()=>open(edit)}>设置此时段的内容 <ChevronRight size={14}/></Button>
    </div>
  </div>
}
