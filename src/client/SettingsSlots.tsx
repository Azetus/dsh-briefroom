import { useId, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { CalendarClock, ChevronLeft, ChevronRight, Plus, Trash2 } from 'lucide-react'
import { resolveSettings } from '../settings.ts'
import type { SettingsDocument, SettingsSlot } from '../settings.ts'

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

interface Props {
  doc: SettingsDocument
  homeZone: string
  change: (next:SettingsDocument)=>void
  open: (id:string)=>void
}
export function Slots({doc,homeZone,change,open}:Props) {
  const [edit, setEdit] = useState('')
  const [deleting,setDeleting] = useState(false)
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
    setDeleting(false)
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
      {doc.slots.map(s=>{
        const v=resolveSettings(doc.global,s.overrides)
        const schedule=s.schedule
        return <div className="brs-slot" key={s.id}>
          <div className="brs-between">
            <strong>{s.name} · {s.time}</strong>
            <small>{!schedule ? '草稿' : schedule.enabled?'已启用':'已暂停'}</small>
          </div>
          <p>{repeat(s.days)} · {s.timeZone}</p>
          <p>{v.regions.join('、')||'全球'} · {v.topics.join('、')||'综合'} · {v.minStories}–{v.maxStories} 条</p>
          <div className="brs-between">
            <small>{schedule?.enabled && schedule.nextAt ?
              '下次出刊 '+new Date(schedule.nextAt).toLocaleString('zh-CN',{timeZone:s.timeZone}) : '暂无下次出刊时间'}</small>
            <span className="brs-line">
              {!schedule && <Button size="sm" onClick={()=>{setEdit(s.id);setDeleting(false)}}>编辑时段</Button>}
              <Button size="sm" variant="outline" onClick={()=>open(s.id)}>专属设置</Button>
            </span>
          </div>
        </div>
      })}
      {add}
    </>}
  </>
  function patch(delta:Partial<SettingsSlot>) {
    change({...doc,slots:doc.slots.map(s=>s.id===edit?{...s,...delta}:s)})
  }
  const back = () => {setEdit('');setDeleting(false)}
  return <div className="brs-slot-edit">
    <div className="brs-between">
      <Button size="sm" icon={<ChevronLeft size={15}/>} onClick={back}>全部时段</Button>
      <Button size="sm" icon={<Trash2 size={14}/>} onClick={()=>setDeleting(true)}>删除草稿</Button>
    </div>
    {deleting && <div className="brs-banner" role="alert">
      <span>删除此时段及其专属设置？</span>
      <Button size="sm" onClick={()=>setDeleting(false)}>取消</Button>
      <Button size="sm" variant="outline" onClick={()=>{
        change({...doc,slots:doc.slots.filter(s=>s.id!==edit)})
        back()
      }}>确认删除</Button>
    </div>}
    <label className="brs-field"><strong>时段名称</strong>
      <input className="brs-input" maxLength={40} value={current.name} onChange={e=>patch({name:e.target.value})}/>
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
    <div className="brs-between brs-slot-bottom">
      <Button variant="outline" onClick={back}>完成编辑</Button>
      <Button onClick={()=>open(edit)}>设置此时段的内容 <ChevronRight size={14}/></Button>
    </div>
  </div>
}
