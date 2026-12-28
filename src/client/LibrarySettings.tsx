import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ArrowUpRight, X } from 'lucide-react'
import type { MemoryCommand, MemoryData } from '../library.ts'
import { useLocale } from './i18n.tsx'
import { activityLabel, interestStatus, reviewerState } from './interest-text.ts'
import { memoryChange, requestLibrary } from './use-library.ts'
import './library.css'

export function LibrarySettings({onOpen}:{onOpen:(sessionId:string)=>void}) {
  const {locale,t,message}=useLocale()
  const date=useMemo(()=>new Intl.DateTimeFormat(locale,{dateStyle:'medium'}),[locale])
  const time=useMemo(()=>new Intl.DateTimeFormat(locale,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}),[locale])
  const reviewed=useMemo(()=>new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'}),[locale])
  const [data,setData]=useState<MemoryData>()
  const [excluded,setExcluded]=useState('')
  const [edit,setEdit]=useState<{topic:string;version:number}>()
  const [value,setValue]=useState('')
  const [confirm,setConfirm]=useState<number>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [saved,setSaved]=useState(false)
  const sequence=useRef(0)
  const lock=useRef(false)

  const refresh=useCallback(async()=>{
    if(lock.current || document.hidden) return
    const n=++sequence.current
    try {
      const next=await requestLibrary()
      if(sequence.current!==n) return
      setData(next)
      return next
    }catch {
      if(sequence.current===n) setError('settings.memoryError')
    }
  },[])
  useEffect(()=>{
    const check=()=>void refresh()
    check()
    const timer=setInterval(check,15000)
    window.addEventListener('focus',check)
    window.addEventListener('online',check)
    document.addEventListener('visibilitychange',check)
    return ()=>{
      clearInterval(timer)
      sequence.current++
      window.removeEventListener('focus',check)
      window.removeEventListener('online',check)
      document.removeEventListener('visibilitychange',check)
    }
  },[refresh])
  useEffect(()=>{
    if(!saved) return
    const timer=setTimeout(()=>setSaved(false),2400)
    return ()=>clearTimeout(timer)
  },[saved])
  async function write(command:MemoryCommand) {
    if(!data || lock.current) return
    // A refresh while a correction or confirmation is open must not
    // silently authorize a write against a newer set of interests.
    if(command.version!==undefined && command.version!==data.version) {
      setEdit(undefined)
      setConfirm(undefined)
      setError('settings.reviewLibrary')
      return
    }
    lock.current=true
    sequence.current++
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      const result=await requestLibrary({...command,version:data.version})
      setData(result)
      setSaved(true)
      if(command.action==='exclude') setExcluded('')
      setEdit(undefined)
      setConfirm(undefined)
    }catch(error){
      setError(error instanceof TypeError || error instanceof DOMException ?
        'settings.memoryPending':(error as Error).message)
    }finally{
      lock.current=false
      setBusy(false)
      window.dispatchEvent(new Event(memoryChange))
      void refresh()
    }
  }
  async function openReviewer(id:string) {
    // The session can be archived or replaced between settings refreshes.
    const latest=await refresh()
    if(!latest) return
    if(latest.reviewer?.sessionId!==id) return setError('reader.sessionMissing')
    try { onOpen(id) }
    catch { setError('reader.sessionMissing') }
  }
  const errorText=error && (error.startsWith('settings.') || error==='reader.sessionMissing'?t(error):message(error))
  if(!data) return <p role="status">{errorText || t('settings.memoryLoading')}</p>
  const {sessionId,canReplace,status}=reviewerState(data,t)
  const lastReview=data.reviewer?.lastReviewedAt
  return <fieldset className="brs-memory" disabled={busy}>
    <div className="brs-between">
      <p>{t('settings.immediate')}</p>
      <small role="status">{busy?t('settings.saving'):saved?t('settings.saved'):''}</small>
    </div>
    {error && <p className="brs-banner" role="alert">{errorText}</p>}
    <div className="brs-field">
      <div className="brs-caption"><strong>{t('settings.personal')}</strong>
        <p>{t('settings.personalHint')}</p>
        <details>
          <summary>{t('settings.memoryPrivacy')}</summary>
          <p>{t('settings.memoryPrivacyHint')}</p>
          <p>{t('settings.memorySessions')}</p>
          <p>{t('settings.memoryRetention')}</p>
        </details>
      </div>
      <Switch label={t('settings.personal')} checked={data.enabled} onChange={enabled=>void write({action:'update',enabled})}/>
    </div>
    <section className="brs-reviewer" aria-label={t('settings.reviewer.title')}>
      <div className="brs-between">
        <strong>{t('settings.reviewer.title')}</strong>
        <small role="status">{status}</small>
      </div>
      <p>{t('settings.reviewer.hint')}</p>
      {lastReview!==undefined && <small>{t('settings.reviewer.last',{date:reviewed.format(lastReview)})}</small>}
      <div className="brs-line">
        <Button size="sm" variant="outline" icon={<ArrowUpRight size={14}/>} disabled={!sessionId}
          onClick={()=>{if(sessionId) void openReviewer(sessionId)}}>{t('settings.reviewer.open')}</Button>
        <Button size="sm" disabled={!canReplace}
          onClick={()=>void write({action:'replaceSession',version:data.version})}>{t('settings.reviewer.replace')}</Button>
      </div>
    </section>
    <div className="brs-field">
      <div className="brs-caption"><strong>{t('settings.savedFollow')}</strong>
        <p>{t('settings.savedHint')}</p>
        {!data.enabled && data.followSaved && <small>{t('settings.savedPaused')}</small>}
      </div>
      <Switch label={t('settings.savedFollow')} checked={data.followSaved} disabled={!data.enabled}
        onChange={followSaved=>void write({action:'update',followSaved})}/>
    </div>
    <h3>{t('settings.less')}</h3>
    <p>{t('settings.lessHint')}</p>
    <div className="brs-tags">
      {data.excluded.map(name=><button type="button" key={name} aria-label={t('settings.restoreTopic',{name})}
        onClick={()=>void write({action:'restore',topic:name})}>{name}<X size={13}/></button>)}
    </div>
    <div className="brs-line">
      <input className="brs-input" aria-label={t('settings.excludeTopic')} placeholder={t('settings.enterTopic')} maxLength={64}
        value={excluded} onChange={e=>setExcluded(e.target.value)}/>
      <Button size="sm" variant="outline" disabled={!excluded.trim()}
        onClick={()=>void write({action:'exclude',topic:excluded.trim()})}>{t('settings.add')}</Button>
    </div>
    <div className="brs-between">
      <h3>{t('settings.interests')}</h3>
      <Button size="sm" disabled={confirm!==undefined} onClick={()=>setConfirm(data.version)}>{t('settings.clear')}</Button>
    </div>
    {confirm!==undefined && <div className="brs-banner" role="alert">
      <span>{t('settings.clearHint')}</span>
      <Button size="sm" onClick={()=>setConfirm(undefined)}>{t('settings.cancel')}</Button>
      <Button size="sm" variant="outline" onClick={()=>void write({action:'clear',version:confirm})}>{t('settings.confirmClear')}</Button>
    </div>}
    <p>{t(data.enabled?'settings.memoryOn':'settings.memoryOff')}</p>
    {data.enabled && !data.interests.length && <p>{t('settings.noInterests')}</p>}
    {data.enabled && data.interests.map(item=><div key={item.topic} className="brs-slot">
      <strong>{item.topic}</strong>
      <p className="brs-interest-status" data-eligible={item.eligible}>{interestStatus(item,t)}</p>
      <div className="brs-interest-dates">
        {item.lastSupportedAt!==undefined && <small>{t('settings.lastSupported',{date:date.format(item.lastSupportedAt)})}</small>}
        {item.lastReviewedAt!==undefined && <small>{t('settings.lastReviewed',{date:date.format(item.lastReviewedAt)})}</small>}
      </div>
      <ul className="brs-interest-reasons" aria-label={t('settings.reasons')}>
        {item.summary && <li>
          <small>{t('settings.archivedReasons')}</small>
          <p>{item.summary}</p>
        </li>}
        {!item.summary && !item.reasons.length && <li><small>{t('settings.noReasons')}</small></li>}
        {item.reasons.map(r=><li key={r.exchangeId ?? r.storyId+r.kind}>
          <small>{time.format(r.at)} · {activityLabel(r,t)}</small>
          <p>{r.title}</p>
          {r.observation && <p><span>{t('settings.observation')}</span> · {r.observation}</p>}
        </li>)}
      </ul>
      {edit?.topic===item.topic ? <div className="brs-line">
        <input className="brs-input" aria-label={t('settings.correctedTopic')} value={value} maxLength={64} onChange={e=>setValue(e.target.value)}/>
        <Button size="sm" onClick={()=>setEdit(undefined)}>{t('settings.cancel')}</Button>
        <Button size="sm" variant="outline" disabled={!value.trim() || value.trim()===item.topic}
          onClick={()=>void write({action:'correct',topic:item.topic,replacement:value.trim(),version:edit.version})}>{t('settings.confirmCorrect')}</Button>
      </div> : <div className="brs-line">
        <Button size="sm" onClick={()=>{setEdit({topic:item.topic,version:data.version});setValue(item.topic)}}>{t('settings.correct')}</Button>
        <Button size="sm" onClick={()=>void write({action:'forget',topic:item.topic})}>{t('settings.forget')}</Button>
        {!data.excluded.includes(item.topic) && <Button size="sm"
          onClick={()=>void write({action:'exclude',topic:item.topic})}>{t('settings.less')}</Button>}
      </div>}
    </div>)}
  </fieldset>
}
