import { useLocale, type Translate } from './i18n.tsx'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { appliesTo, type EventAction, type EventCheck, type EventSnapshot, type Follow, type NewsEvent } from '../events.ts'
import type { SettingsSlot } from '../settings.ts'
import { hasUpstream, webLink } from './reader.ts'
import { checkHistory, checkSummary } from './tracker-text.ts'
import { Citation } from './Citation.tsx'
import './tracker.css'

interface State extends EventSnapshot {message?:string;eventId?:string}
interface Form { event?:NewsEvent; follow?:Follow; storyId?:string; split?:boolean; version:number }
const date=(value?:string)=>value?new Date(Date.parse(value)-new Date(value).getTimezoneOffset()*60000).toISOString().slice(0,10):''
const active=(f:Follow)=>f.status==='active' && (!f.until || Date.parse(f.until)>Date.now())
function preview(event:NewsEvent) {
  const enabled=event.follows.filter(active)
  const relevant=(check:EventCheck)=>enabled.some(f=>appliesTo(check,f.id))
  return event.checks.find(c=>c.pending && relevant(c)) ?? event.checks.find(relevant)
}
const health=(event:NewsEvent,check:EventCheck|undefined,t:Translate)=>{
  if (!event.follows.length) return t('reader.notFollowed')
  if (event.follows.every(f=>f.status==='stopped')) return t('reader.stopped')
  if (!event.follows.some(active)) return event.follows.some(f=>f.status==='paused')?t('reader.paused'):t('reader.expired')
  if (check?.pending) return t('reader.newUpdate')
  return check ? t('reader.check.'+check.kind) : t('reader.checkPending')
}
async function request(command?:EventAction,signal?:AbortSignal):Promise<State>{
  const res=await fetch('briefroom/events',{
    method:command?'POST':'GET',credentials:'same-origin',cache:'no-store',signal,
    headers:{'X-Briefroom':'1','Content-Type':'application/json'},body:command?JSON.stringify(command):undefined,
  })
  if (!res.headers.get('content-type')?.includes('application/json')) throw new Error('reader.eventError')
  const data=await res.json()
  if (!res.ok || !data.events) throw new Error(data.error || 'reader.reloadEvents')
  return data
}

function Edit({form,slots,busy,apply,cancel}:{form:Form;slots:SettingsSlot[];busy:boolean;apply:(action:EventAction)=>void;cancel:()=>void}) {
  const {t}=useLocale()
  const {event,follow,version,storyId,split}=form
  return <form onSubmit={e=>{
    e.preventDefault()
    const data=new FormData(e.currentTarget)
    const read=(key:string)=>String(data.get(key)??'').trim()
    const instant=(key:'milestone'|'until',end=false)=>{
      const prior=follow?.[key]
      if (prior && date(prior)===read(key)) return prior
      return read(key)?new Date(read(key)+(end?'T23:59:59':'T00:00:00')).toISOString():null
    }
    const name=read('name')
    const aliases=read('aliases').split(/[、,，]/).map(s=>s.trim()).filter(Boolean)
    if (split) return apply({action:'split',storyId,name,version})
    apply({action:follow?'update':'add',version,
      ...(event?{eventId:event.id}:storyId?{storyId}:{name}),...(follow?{followId:follow.id}:{}),
      ...(aliases.length?{aliases}:{}),condition:read('condition')||t('reader.defaultCondition'),
      priority:read('priority')?'high':'normal',slotId:(data.has('slotId')?read('slotId'):follow?.slotId)||null,
      intervalDays:Number(read('intervalDays'))||null,milestone:instant('milestone'),until:instant('until',true)})
  }}>
    <fieldset disabled={busy}>
      {split || !event ? <label>{split?t('reader.splitEvent'):t('reader.name')}
        <input autoFocus required name="name" maxLength={300} placeholder={t('reader.example')}/></label>
        : <strong>{event.name}</strong>}
      {split ? <p>{t('reader.splitHint')}</p> : <>
        <label>{t('reader.condition')}
          <textarea name="condition" defaultValue={follow?.condition} rows={3} maxLength={600} autoFocus={!!event}
            placeholder={t('reader.defaultCondition')}/></label>
        <label className="br-t-priority"><input type="checkbox" name="priority" defaultChecked={follow?.priority==='high'}/>{t('reader.priority')}</label>
        <details open={!!follow?.slotId || !!follow?.milestone || !!follow?.intervalDays || !!follow?.until}>
          <summary>{t('reader.scope')}</summary>
          {!event && <label>{t('reader.aliases')}<input name="aliases" placeholder={t('reader.comma')}/></label>}
          <label>{t('reader.slot')}<select name="slotId" defaultValue={follow?.slotId ?? ''}>
            <option value="">{t('reader.anySlot')}</option>
            {follow?.slotId && !slots.some(s=>s.id===follow.slotId) && <option disabled value={follow.slotId}>{t('reader.missingSlot')}</option>}
            {slots.map(s=><option key={s.id} value={s.id}>{s.name} · {s.time}</option>)}
          </select></label>
          <label>{t('reader.interval')}<input name="intervalDays" type="number" min={1} max={365} defaultValue={follow?.intervalDays} placeholder={t('reader.auto')}/></label>
          <div className="br-t-dates">
            <label>{t('reader.milestone')}<input type="date" name="milestone" defaultValue={date(follow?.milestone)}/></label>
            <label>{t('reader.until')}<input type="date" name="until" defaultValue={date(follow?.until)}/></label>
          </div>
        </details>
        <p>{t('reader.scheduleHint')}</p>
      </>}
      <div className="br-t-actions">
        <button className="br-main" type="submit">{split?t('reader.confirmSplit'):follow?t('reader.saveChanges'):t('reader.start')}</button>
        <button type="button" onClick={cancel}>{t('reader.cancel')}</button>
      </div>
    </fieldset>
  </form>
}

export function Tracker({storyId,jump}:{storyId?:string;jump?:(id:string)=>void}) {
  const {t,locale,message}=useLocale()
  const stamp=(n:number)=>new Date(n).toLocaleString(locale,{dateStyle:'medium',timeStyle:'short'})
  const [data,setData]=useState<State>()
  const [slots,setSlots]=useState<SettingsSlot[]>([])
  const [target,setTarget]=useState('')
  const [form,setForm]=useState<Form>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [stopping,setStopping]=useState('')
  const [query,setQuery]=useState('')
  const lock=useRef(false)
  const current=data?.events.find(e=>e.id===target)
  const describe=checkHistory(current?.checks ?? [],t)
  const following=data?.events.filter(e=>e.follows.length && [e.name,...e.aliases,...e.follows.map(f=>f.condition)]
    .some(v=>v.toLowerCase().includes(query.toLowerCase()))) ?? []
  useEffect(()=>{
    const control=new AbortController()
    const {signal}=control
    request(undefined,signal).then(result=>{
      if (signal.aborted) return
      setData(result)
      if (storyId){
        const event=result.events.find(e=>e.stories.some(s=>s.storyId===storyId))
        if (!event) return setError('reader.eventMissing')
        setTarget(event.id)
        if (!event.follows.length) setForm({event,storyId,version:result.version})
      }
    }).catch(e=>{if (!signal.aborted) setError(e.message)})
    void fetch('briefroom/settings',{signal,headers:{'X-Briefroom':'1'}})
      .then(r=>r.json()).then(d=>{if (!signal.aborted) setSlots(d.document?.slots??[])}).catch(()=>{})
    return ()=>control.abort()
  },[storyId])
  async function apply(command:EventAction){
    if (!data || lock.current) return
    lock.current=true
    setBusy(true)
    setError('')
    try{
      const result=await request({version:data.version,...command})
      setData(result)
      setTarget(result.eventId ?? '')
      setForm(undefined)
      setStopping('')
    } catch(e){ setError((e as Error).message) }
    finally {lock.current=false;setBusy(false)}
  }
  const open=(id:string)=>{setTarget(id);setStopping('');setError('');setForm(undefined)}
  return <div className="br-tracker">
    {error && <div role="alert">{error.startsWith('reader.')?t(error):message(error)} <button disabled={busy} onClick={()=>request().then(d=>{setData(d);open('')}).catch(e=>setError(e.message))}>{t('reader.reload')}</button></div>}
    {!data ? !error && <p role="status">{t('reader.loading')}</p>
      : form ? <Edit key={form.follow?.id ?? 'add'} form={form} slots={slots} apply={apply} busy={busy} cancel={()=>open(target)}/>
      : current ? <>
        <button onClick={()=>open('')}><ChevronLeft size={15}/>{t('reader.allEvents')}</button>
        <h3>{current.name}</h3>
        {!!current.aliases.length && <p>{current.aliases.join(' · ')}</p>}
        {data.message && data.eventId===target && <p role="status">{message(data.message)}</p>}
        {current.follows.map(f=>{
          const slot=slots.find(s=>s.id===f.slotId)
          const last=current.checks.find(c=>appliesTo(c,f.id))
          const pending=active(f) && current.checks.some(c=>c.pending && appliesTo(c,f.id))
          return <article key={f.id}>
            <small>{f.status==='stopped'?t('reader.stopped'):f.status==='paused'?t('reader.paused'):active(f)?t('reader.active'):t('reader.expired')}
              {f.priority==='high'?' · '+t('reader.high'):''}{f.slotId?' · '+(slot?.name??t('reader.missingSlot')):''}
              {pending && ' · '+t('reader.pending')}</small>
            <strong>{f.condition}</strong>
            {last?.conditionIds.length===1 && <p>{t('reader.check.'+last.kind)} · {last.summary}</p>}
            {active(f) && !f.lastCheckedAt && <p>{t('reader.checkPending')}</p>}
            {f.lastCheckedAt && <p>{t('reader.lastCheck',{time:stamp(f.lastCheckedAt)})}</p>}
            {active(f) && <p>{t('reader.nextCheck',{time:f.nextAt<=Date.now()?t('reader.due'):t('reader.after',{time:stamp(f.nextAt)})})}</p>}
            {f.status!=='stopped' && <div className="br-t-actions">
              {stopping===f.id ? <>
                <span>{t('reader.stopHint')}</span>
                <button disabled={busy} onClick={()=>apply({action:'stop',followId:f.id})}>{t('reader.confirmStop')}</button>
                <button onClick={()=>setStopping('')}>{t('reader.cancel')}</button>
              </> : <>
                <button disabled={busy} onClick={()=>setForm({event:current,follow:f,version:data.version})}>{t('reader.editCondition')}</button>
                <button disabled={busy} onClick={()=>apply({action:f.status==='paused'?'resume':'pause',followId:f.id})}>{f.status==='paused'?t('reader.resume'):t('reader.pause')}</button>
                <button disabled={busy} onClick={()=>setStopping(f.id)}>{t('reader.stop')}</button>
              </>}
            </div>}
          </article>
        })}
        <button disabled={busy} onClick={()=>setForm({event:current,version:data.version})}><Plus size={15}/>{t('reader.addCondition')}</button>
        <h4>{t('reader.timeline')}</h4>
        {!current.stories.length && !current.checks.length && <p>{t('reader.noHistory')}</p>}
        {[...current.checks,...current.stories].sort((a,b)=>
          ('checkedAt' in b?b.checkedAt:b.publishedAt)-('checkedAt' in a?a.checkedAt:a.publishedAt)
        ).map(item=>{
          if ('storyId' in item) return <article key={item.storyId}>
            <small>{stamp(item.publishedAt)} · {t('reader.published')}</small>
            <button className="br-t-title" onClick={()=>jump?.(item.storyId)}>{item.title}<ArrowRight size={15}/></button>
            {item.correction && <p>{t('reader.correction')} · {item.correction}</p>}
            <button onClick={()=>setForm({split:true,storyId:item.storyId,version:data.version})}>{t('reader.split')}</button>
          </article>
          const {status,conditions,superseded,retired}=describe(item)
          return <article key={item.id}>
            <small>{stamp(item.checkedAt)} · {status}</small>
            {conditions && <strong>{conditions}</strong>}
            {superseded && <p className="br-help">{superseded}</p>}
            {retired && <p className="br-help">{retired}</p>}
            <p>{item.summary}</p>
            {item.delta && item.delta!==item.summary && <p>{item.delta}</p>}
            {item.unresolved && <p>{t('reader.check.failed')} · {item.unresolved}</p>}
            {item.sources.map((url,i)=>webLink(url)&&<Citation key={url} note={item.notes?.find(n=>n.href===url)}>
              <a href={url} target="_blank" rel="noopener noreferrer">{t('reader.source',{n:i+1})}</a>
            </Citation>)}
            {item.notes && hasUpstream(item.notes) && <p className="br-help">{t('reader.upstreamHint')}</p>}
          </article>
        })}
      </> : <>
        <div className="br-t-actions">
          {data.events.some(e=>e.follows.length) && <input aria-label={t('reader.find')} placeholder={t('reader.find')} value={query} onChange={e=>setQuery(e.target.value)}/>}
          <button className="br-main" onClick={()=>setForm({version:data.version})}><Plus size={16}/>{t('reader.new')}</button>
        </div>
        {!following.length && <p>{query?t('reader.noMatches'):t('reader.noEvents')}</p>}
        {following.map(event=>{
          const check=preview(event)
          return <button key={event.id} className="br-line" onClick={()=>open(event.id)}>
            <span><small>{health(event,check,t)} · {t('reader.total',{count:event.stories.length})}</small><strong>{event.name}</strong>
              {check && <p>{checkSummary(check,event.follows.length>1,t)}</p>}</span><ChevronRight size={15}/>
          </button>
        })}
      </>}
  </div>
}
