import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ChevronDown, RefreshCw } from 'lucide-react'
import type { SourceChannel, SourceCommand, SourceData, SourceEvidence, SourceInsight } from '../sources.ts'
import { useLocale } from './i18n.tsx'
import { webLink } from './reader.ts'
import { Select } from './SettingsFields.tsx'
import { evidenceLabel, requestSources, sourceCorrection, visibleMethods } from './source-settings.ts'
import './sources.css'

interface Pending { action:'correct'|'merge'|'forget'|'clear'; id?:string }
interface Actions {
  data:SourceData
  pending?:Pending
  choose:(next?:Pending)=>void
  write:(command:SourceCommand)=>void
}

function Reviewed({at,revision}:{at:number;revision?:number}) {
  const {t,locale}=useLocale()
  return <small>
    {revision!==undefined && t('sources.revision',{n:revision})+' · '}
    {t('sources.reviewed',{date:new Date(at).toLocaleDateString(locale,{dateStyle:'medium'})})}
  </small>
}

function Evidence({items,label,groups}:{items:SourceEvidence[];label:string;groups?:SourceEvidence[][]}) {
  const {t,locale}=useLocale()
  if(!items.length) return null
  const batches=groups?.length ? groups : [items]
  return <details className="brs-source-evidence">
    <summary>{label} · {items.length}</summary>
    {items.some(i=>i.result==='success') && <p>{t('sources.toolHint')}</p>}
    {batches.map((group,index)=><div key={index}>
      {batches.length>1 && <p>{t('sources.investigation',{n:index+1})}</p>}
      <ul>{group.map((item,i)=><li key={i}>
        <div>{[item.host,item.title].filter(Boolean).join(' · ')}</div>
        <small>{new Date(item.at).toLocaleString(locale,{dateStyle:'medium',timeStyle:'short'})}
          {' · '}{item.tool}{' · '}{evidenceLabel(item,t)}</small>
      </li>)}</ul>
    </div>)}
  </details>
}

function Forget({channel,actions,id}:{channel?:SourceChannel;actions:Actions;id:string}) {
  const {t}=useLocale()
  const {pending,choose,data,write}=actions
  if(pending?.action==='forget' && pending.id===id) return <div className="brs-banner" role="alert">
    <span>{channel?t('sources.forgetHint',{name:channel.name}):t('sources.forgetNote')}</span>
    <Button size="sm" onClick={()=>choose()}>{t('settings.cancel')}</Button>
    <Button size="sm" variant="outline" onClick={()=>write({action:'forget',id,version:data.version})}>{t('settings.delete')}</Button>
  </div>
  return <Button size="sm" onClick={()=>choose({action:'forget',id})}>
    {t(channel?'sources.forgetChannel':'settings.forget')}
  </Button>
}

function Note({item,actions}:{item:SourceInsight;actions:Actions}) {
  const {t}=useLocale()
  const {technique,reason}=item
  return <article className="brs-source-note">
    {!technique && <p>{item.text}</p>}
    {(technique || reason) && <dl className="brs-source-method">
      {technique && <>
        <dt>{t('sources.when')}</dt><dd>{technique.when}</dd>
        <dt>{t('sources.approach')}</dt><dd>{technique.approach}</dd>
        {technique.limitation && <><dt>{t('sources.limitation')}</dt><dd>{technique.limitation}</dd></>}
        {!!technique.tags?.length && <><dt>{t('sources.tags')}</dt><dd>{technique.tags.join(' · ')}</dd></>}
      </>}
      {reason && <><dt>{t('sources.reason')}</dt><dd>{reason}</dd></>}
    </dl>}
    <div className="brs-between"><Reviewed at={item.at} revision={item.revision}/><Forget id={item.id} actions={actions}/></div>
    <Evidence label={t('sources.evidence')} items={item.evidence} groups={item.groups}/>
  </article>
}

function Correction({item,actions}:{item:SourceChannel;actions:Actions}) {
  const {t}=useLocale()
  const [active,setActive]=useState(!item.inactive)
  const [invalid,setInvalid]=useState(false)
  return <form className="brs-source-form" onSubmit={e=>{
    e.preventDefault()
    const command=sourceCorrection(item.id,actions.data.version,new FormData(e.currentTarget),active)
    setInvalid(!command)
    if(command) actions.write(command)
  }}>
    <label>{t('sources.name')}<input autoFocus required className="brs-input" maxLength={100} name="name" defaultValue={item.name}/></label>
    <label>{t('sources.publisher')}<input className="brs-input" maxLength={100} name="publisher" defaultValue={item.publisher}/></label>
    <label>{t('sources.identifiers')}<textarea className="brs-input" name="identifiers" rows={2} spellCheck={false} defaultValue={item.identifiers.join('\n')}/></label>
    <label>{t('reader.aliases')}<textarea className="brs-input" name="aliases" rows={2} defaultValue={item.aliases.join('\n')}/></label>
    <small>{t('sources.lines')}</small>
    <div className="brs-between">
      <span>{t('sources.active')}</span>
      <Switch checked={active} label={t('sources.active')} onChange={setActive}/>
    </div>
    {invalid && <p role="alert">{t('sources.invalid')}</p>}
    <div className="brs-line">
      <Button size="sm" onClick={()=>actions.choose()}>{t('settings.cancel')}</Button>
      <Button type="submit" size="sm" variant="outline">{t('settings.confirmCorrect')}</Button>
    </div>
  </form>
}

function Merge({item,actions}:{item:SourceChannel;actions:Actions}) {
  const {t}=useLocale()
  const [id,setId]=useState('')
  const {channels,version}=actions.data
  const other=channels.find(c=>c.id===id)
  const describe=(c:SourceChannel)=>[c.name,c.identifiers[0] || c.id].join(' · ')
  return <div className="brs-source-form">
    <Select label={t('sources.chooseDuplicate')} value={id} onChange={setId}>
      <option value="">{t('sources.chooseDuplicate')}</option>
      {channels.filter(c=>c.id!==item.id).map(c=><option key={c.id} value={c.id}>{describe(c)}</option>)}
    </Select>
    {other && <p role="alert">{t('sources.mergeHint',{from:describe(other),to:describe(item)})}</p>}
    <div className="brs-line">
      <Button size="sm" onClick={()=>actions.choose()}>{t('settings.cancel')}</Button>
      <Button size="sm" variant="outline" disabled={!other}
        onClick={()=>actions.write({action:'merge',id:item.id,duplicateId:id,version})}>{t('sources.confirmMerge')}</Button>
    </div>
  </div>
}

function Channel({item,actions}:{item:SourceChannel;actions:Actions}) {
  const {t}=useLocale()
  const [open,setOpen]=useState(false)
  const {id,name,publisher,aliases,identifiers,inactive,observations,insights}=item
  const {pending,choose}=actions
  const mode=pending?.id===id ? pending.action : undefined
  return <article className="brs-source-channel">
    <button type="button" className="brs-source-title" aria-expanded={open} onClick={()=>{
      if(open && (mode || insights.some(i=>i.id===pending?.id))) choose()
      setOpen(!open)
    }}>
      <span>
        <strong>{name}</strong>
        {inactive && <small> · {t('sources.inactive')}</small>}
        {publisher && publisher!==name && <span> · {publisher}</span>}
        {!open && identifiers[0] && <small className="brs-source-url">{identifiers[0]}</small>}
      </span>
      <Reviewed at={item.at}/>
      <ChevronDown size={16} aria-hidden="true"/>
    </button>
    {open && <div className="brs-source-body">
      {mode==='correct' ? <Correction item={item} actions={actions}/> : <>
        {identifiers.length>0 && <p>{t('sources.identifiers')}
          {identifiers.map(url=><span key={url} className="brs-source-url">
            {webLink(url)?<a href={url} target="_blank" rel="noopener noreferrer">{url}</a>:url}
          </span>)}
        </p>}
        {aliases.length>0 && <p>{t('reader.aliases')} · {aliases.join(' · ')}</p>}
        {mode==='merge' ? <Merge item={item} actions={actions}/> : <div className="brs-line">
          {mode!=='forget' && <>
            <Button size="sm" variant="outline" onClick={()=>choose({action:'correct',id})}>{t('settings.correct')}</Button>
            {actions.data.channels.length>1 && <Button size="sm" onClick={()=>choose({action:'merge',id})}>{t('sources.merge')}</Button>}
          </>}
          <Forget channel={item} id={id} actions={actions}/>
        </div>}
      </>}
      <Evidence label={t('sources.tools')} items={observations}/>
      {insights.length>0 && <><h3>{t('sources.judgment')}</h3>
        {insights.map(note=><Note key={note.id} item={note} actions={actions}/>)}</>}
    </div>}
  </article>
}

export function SourceSettings() {
  const {t}=useLocale()
  const [data,setData]=useState<SourceData>()
  const [pending,setPending]=useState<Pending>()
  const [query,setQuery]=useState('')
  const [tab,setTab]=useState<'methods'|'channels'>('channels')
  const [busy,setBusy]=useState(false)
  const [saved,setSaved]=useState(false)
  const [error,setError]=useState('')
  const alert=useRef<HTMLDivElement>(null)
  const lock=useRef(false)
  const seq=useRef(0)
  const version=useRef<number | undefined>(undefined)
  function receive(next:SourceData) {
    version.current=next.version
    setData(next)
    setPending(undefined)
    setError('')
  }
  const refresh=useCallback(async(full=false)=>{
    if(lock.current || document.hidden) return
    const n=++seq.current
    try {
      const next=await requestSources(undefined,full?undefined:version.current)
      if(seq.current!==n) return
      if(next) receive(next)
      else setError('')
    } catch(e) {
      if(seq.current===n) setError((e as Error).message==='settings.login'?'settings.login':'sources.unavailable')
    }
  },[])

  // Freeze the displayed revision for edits and confirmations. Never retry a
  // destructive command against a newer copy after a conflict or lost response.
  useEffect(()=>{
    if(pending || busy || error) return
    // Time can retire evidence without a write. Refresh the projection on
    // resume and periodically even if the stored revision is unchanged.
    let round=0
    const check=()=>void refresh(true)
    const timer=setInterval(()=>void refresh(++round%8===0),15000)
    window.addEventListener('focus',check)
    window.addEventListener('online',check)
    document.addEventListener('visibilitychange',check)
    if(!data) check()
    return ()=>{
      seq.current++
      clearInterval(timer)
      window.removeEventListener('focus',check)
      window.removeEventListener('online',check)
      document.removeEventListener('visibilitychange',check)
    }
  },[refresh,pending,busy,error,data])
  useEffect(()=>{
    if(!saved) return
    const timer=setTimeout(()=>setSaved(false),2400)
    return ()=>clearTimeout(timer)
  },[saved])
  useEffect(()=>{if(error) alert.current?.scrollIntoView({block:'center'})},[error])
  function choose(next?:Pending) {
    seq.current++
    setPending(next)
    if(error==='sources.invalid') setError('')
  }
  async function write(command:SourceCommand) {
    if(lock.current) return
    lock.current=true
    seq.current++
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      const next=await requestSources(command)
      if(!next) throw new Error()
      receive(next)
      if(command.action==='clear') setQuery('')
      setSaved(true)
    } catch(e) {
      const key=(e as Error).message
      if(key!=='sources.invalid' && command.action!=='correct') setPending(undefined)
      setError(['sources.conflict','sources.invalid','settings.login'].includes(key)?key:'settings.memoryPending')
    } finally {
      lock.current=false
      setBusy(false)
    }
  }
  const warning=error && <div ref={alert} role="alert" className="brs-banner">
    <span>{t(error)}</span>
    {error!=='sources.invalid' && <Button size="sm" onClick={()=>void refresh(true)}>{t('settings.refresh')}</Button>}
  </div>
  if(!data) return warning || <p role="status">{t('settings.loading')}</p>
  const actions={data,pending,choose,write}
  const {channels,methods,unassigned,enabled}=data
  const search=query.trim().toLowerCase()
  const matches=(text:string)=>text.toLowerCase().includes(search)
  const rows=tab==='channels'
    ? channels.filter(c=>[c.name,c.publisher ?? '',...c.aliases,...c.identifiers,...c.insights.flatMap(i=>[i.text,i.reason ?? ''])].some(matches))
      .map(item=><Channel key={item.id} item={item} actions={actions}/>)
    : visibleMethods(methods,query,t).map(item=><Note key={item.id} item={item} actions={actions}/>)
  return <div className="brs-sources">
    {warning}
    <fieldset disabled={busy || (!!error && error!=='sources.invalid')} onKeyDown={e=>{
      if(pending && e.key==='Escape' && !e.nativeEvent.isComposing){e.preventDefault();choose()}
    }}>
      <div className="brs-between">
        <p>{t('settings.immediate')}</p>
        <div className="brs-line">
          <small role="status">{busy?t('settings.saving'):saved?t('settings.saved'):''}</small>
          <Button size="sm" icon={<RefreshCw size={14}/>} disabled={!!pending} onClick={()=>void refresh(true)}>{t('settings.refresh')}</Button>
        </div>
      </div>
      <div className="brs-field">
        <div className="brs-caption">
          <strong>{t('sources.enable')}</strong>
          <p>{t('sources.hint')}</p>
          {!enabled && <p>{t('sources.paused')}</p>}
        </div>
        <Switch label={t('sources.enable')} checked={enabled} disabled={!!pending}
          onChange={value=>void write({action:'update',enabled:value,version:data.version})}/>
      </div>
      <div className="brs-between brs-source-tabs">
        <div className="brs-tags">
          {(['channels','methods'] as const).map(key=><button type="button" key={key} aria-pressed={tab===key}
            onClick={()=>{setTab(key);setQuery('');choose()}}>{t('sources.'+key)} · {data[key].length}</button>)}
        </div>
        <Button size="sm" disabled={!!pending || !(channels.length || methods.length || unassigned)}
          onClick={()=>choose({action:'clear'})}>{t('settings.clear')}</Button>
      </div>
      {pending?.action==='clear' && <div className="brs-banner" role="alert">
        <span>{t('sources.clearHint')}</span>
        <Button size="sm" onClick={()=>choose()}>{t('settings.cancel')}</Button>
        <Button size="sm" variant="outline" onClick={()=>void write({action:'clear',version:data.version})}>{t('settings.confirmClear')}</Button>
      </div>}
      {tab==='channels' && unassigned>0 && <small>{t('sources.unassigned',{count:unassigned})}</small>}
      {(data[tab].length>(tab==='methods'?0:5) || query) && <input type="search" className="brs-input" value={query}
        aria-label={t('sources.find')} placeholder={t('sources.find')} onChange={e=>{setQuery(e.target.value);choose()}}/>}
      {rows.length ? rows : <p className="brs-source-empty">{t(search?'sources.noMatches':tab==='channels'?'sources.noChannels':'sources.noMethods')}</p>}
    </fieldset>
  </div>
}
