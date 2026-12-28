import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import type { EventAction, EventSnapshot, Follow, NewsEvent } from '../events.ts'
import type { SettingsSlot } from '../settings.ts'
import { webLink } from './reader.ts'
import './tracker.css'

interface State extends EventSnapshot {message?:string;eventId?:string}
interface Form { event?:NewsEvent; follow?:Follow; storyId?:string; split?:boolean; version:number }
const kinds={baseline:'首次核实',repost:'同稿转载',unchanged:'无变化',failed:'待核实',progress:'新进展',met:'达到条件',correction:'更正'}
const stamp=(n:number)=>new Date(n).toLocaleString('zh-CN',{dateStyle:'medium',timeStyle:'short'})
const date=(value?:string)=>value?new Date(Date.parse(value)-new Date(value).getTimezoneOffset()*60000).toISOString().slice(0,10):''
const active=(f:Follow)=>f.status==='active' && (!f.until || Date.parse(f.until)>Date.now())
const health=(event:NewsEvent)=>{
  if (!event.follows.length) return '未追踪'
  if (event.follows.every(f=>f.status==='stopped')) return '已停止'
  if (!event.follows.some(active)) return event.follows.some(f=>f.status==='paused')?'已暂停':'已到期'
  if (event.checks.some(c=>c.pending)) return '有新进展'
  return event.checks[0] ? kinds[event.checks[0].kind] : '待核查'
}
async function request(command?:EventAction,signal?:AbortSignal):Promise<State>{
  const res=await fetch('briefroom/events',{
    method:command?'POST':'GET',credentials:'same-origin',cache:'no-store',signal,
    headers:{'X-Briefroom':'1','Content-Type':'application/json'},body:command?JSON.stringify(command):undefined,
  })
  if (!res.headers.get('content-type')?.includes('application/json')) throw new Error('无法连接事件库，请检查插件状态。')
  const data=await res.json()
  if (!res.ok || !data.events) throw new Error(data.error || '请重新加载追踪列表。')
  return data
}

function Edit({form,slots,busy,apply,cancel}:{form:Form;slots:SettingsSlot[];busy:boolean;apply:(action:EventAction)=>void;cancel:()=>void}) {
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
      ...(aliases.length?{aliases}:{}),condition:read('condition')||'有实质进展时报道',
      priority:read('priority')?'high':'normal',slotId:(data.has('slotId')?read('slotId'):follow?.slotId)||null,
      intervalDays:Number(read('intervalDays'))||null,milestone:instant('milestone'),until:instant('until',true)})
  }}>
    <fieldset disabled={busy}>
      {split || !event ? <label>{split?'拆分到新事件':'事件或公开链接'}
        <input autoFocus required name="name" maxLength={300} placeholder="例如，某部电影的上映日期"/></label>
        : <strong>{event.name}</strong>}
      {split ? <p>把所选报道独立归入新事件，保留原刊和原来的追踪条件。</p> : <>
        <label>关心什么变化
          <textarea name="condition" defaultValue={follow?.condition} rows={3} maxLength={600} autoFocus={!!event}
            placeholder="有实质进展时报道"/></label>
        <label className="br-t-priority"><input type="checkbox" name="priority" defaultChecked={follow?.priority==='high'}/>优先核查</label>
        <details open={!!follow?.slotId || !!follow?.milestone || !!follow?.intervalDays || !!follow?.until}>
          <summary>范围与检查时间</summary>
          {!event && <label>别名<input name="aliases" placeholder="用逗号分隔"/></label>}
          <label>适用时段<select name="slotId" defaultValue={follow?.slotId ?? ''}>
            <option value="">不限时段</option>
            {follow?.slotId && !slots.some(s=>s.id===follow.slotId) && <option disabled value={follow.slotId}>原时段不可用</option>}
            {slots.map(s=><option key={s.id} value={s.id}>{s.name} · {s.time}</option>)}
          </select></label>
          <label>每隔几天核查<input name="intervalDays" type="number" min={1} max={365} defaultValue={follow?.intervalDays} placeholder="自动调整"/></label>
          <div className="br-t-dates">
            <label>关键日期<input type="date" name="milestone" defaultValue={date(follow?.milestone)}/></label>
            <label>追踪至<input type="date" name="until" defaultValue={date(follow?.until)}/></label>
          </div>
        </details>
        <p>在下一次符合条件的采编中按优先级核查，不会另建定时任务。</p>
      </>}
      <div className="br-t-actions">
        <button className="br-main" type="submit">{split?'确认拆分':follow?'保存修改':'开始追踪'}</button>
        <button type="button" onClick={cancel}>取消</button>
      </div>
    </fieldset>
  </form>
}

export function Tracker({storyId,jump}:{storyId?:string;jump?:(id:string)=>void}) {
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
        if (!event) return setError('此报道尚未进入事件库，请稍后重新打开。')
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
    {error && <div role="alert">{error} <button disabled={busy} onClick={()=>request().then(d=>{setData(d);open('')}).catch(e=>setError(e.message))}>重新读取</button></div>}
    {!data ? !error && <p role="status">正在读取…</p>
      : form ? <Edit key={form.follow?.id ?? 'add'} form={form} slots={slots} apply={apply} busy={busy} cancel={()=>open(target)}/>
      : current ? <>
        <button onClick={()=>open('')}><ChevronLeft size={15}/>全部追踪</button>
        <h3>{current.name}</h3>
        {!!current.aliases.length && <p>{current.aliases.join(' · ')}</p>}
        {data.message && data.eventId===target && <p role="status">{data.message}</p>}
        {current.follows.map(f=>{
          const slot=slots.find(s=>s.id===f.slotId)
          return <article key={f.id}>
            <small>{f.status==='stopped'?'已停止':f.status==='paused'?'已暂停':active(f)?'追踪中':'已到期'}
              {f.priority==='high'?' · 优先':''}{f.slotId?' · '+(slot?.name??'原时段不可用'):''}</small>
            <strong>{f.condition}</strong>
            {f.lastCheckedAt && <p>上次核查 {stamp(f.lastCheckedAt)}</p>}
            {active(f) && <p>下次核查 {f.nextAt<=Date.now()?'下次适用的采编':stamp(f.nextAt)+' 之后'}</p>}
            {f.status!=='stopped' && <div className="br-t-actions">
              {stopping===f.id ? <>
                <span>停止后会保留已刊报道和时间线。</span>
                <button disabled={busy} onClick={()=>apply({action:'stop',followId:f.id})}>确认停止</button>
                <button onClick={()=>setStopping('')}>取消</button>
              </> : <>
                <button disabled={busy} onClick={()=>setForm({event:current,follow:f,version:data.version})}>编辑条件</button>
                <button disabled={busy} onClick={()=>apply({action:f.status==='paused'?'resume':'pause',followId:f.id})}>{f.status==='paused'?'恢复':'暂停'}</button>
                <button disabled={busy} onClick={()=>setStopping(f.id)}>停止追踪</button>
              </>}
            </div>}
          </article>
        })}
        <button disabled={busy} onClick={()=>setForm({event:current,version:data.version})}><Plus size={15}/>添加条件</button>
        <h4>时间线</h4>
        {!current.stories.length && !current.checks.length && <p>尚未核查，也没有关联报道。</p>}
        {[...current.checks,...current.stories].sort((a,b)=>('checkedAt' in b?b.checkedAt:b.publishedAt)-('checkedAt' in a?a.checkedAt:a.publishedAt))
          .map(item=>'storyId' in item?<article key={item.storyId}>
            <small>{stamp(item.publishedAt)} · 已刊出</small>
            <button className="br-t-title" onClick={()=>jump?.(item.storyId)}>{item.title}<ArrowRight size={15}/></button>
            {item.correction && <p>更正 · {item.correction}</p>}
            <button onClick={()=>setForm({split:true,storyId:item.storyId,version:data.version})}>拆分报道</button>
          </article>:<article key={item.id}>
            <small>{stamp(item.checkedAt)} · {kinds[item.kind]}{item.pending?' · 待刊':''}</small>
            <p>{item.summary}</p>
            {item.sources.map((url,i)=>webLink(url)&&<a key={url+i} href={url} target="_blank" rel="noopener noreferrer">来源 {i+1}</a>)}
          </article>)}
      </> : <>
        <div className="br-t-actions">
          {data.events.some(e=>e.follows.length) && <input aria-label="查找事件" placeholder="查找事件" value={query} onChange={e=>setQuery(e.target.value)}/>}
          <button className="br-main" onClick={()=>setForm({version:data.version})}><Plus size={16}/>新增追踪</button>
        </div>
        {!following.length && <p>{query?'没有匹配的追踪。':'还没有追踪。即使从未报道过，也能从这里开始。'}</p>}
        {following.map(event=><button key={event.id} className="br-line" onClick={()=>open(event.id)}>
          <span><small>{health(event)} · {event.stories.length} 篇报道</small><strong>{event.name}</strong>
            {event.checks[0] && <p>{event.checks[0].summary}</p>}</span><ChevronRight size={15}/>
        </button>)}
      </>}
  </div>
}
