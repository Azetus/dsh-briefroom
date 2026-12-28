import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { X } from 'lucide-react'
import type { MemoryCommand, MemoryData } from '../library.ts'
import { useLocale } from './i18n.tsx'
import { memoryChange, requestLibrary } from './use-library.ts'
import './library.css'

export function LibrarySettings() {
  const {locale,t,message}=useLocale()
  const date=(at:number)=>new Date(at).toLocaleDateString(locale,{month:'long',day:'numeric'})
  const [data,setData]=useState<MemoryData>()
  const [excluded,setExcluded]=useState('')
  const [edit,setEdit]=useState('')
  const [value,setValue]=useState('')
  const [confirm,setConfirm]=useState(false)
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
      if(sequence.current===n) setData(next)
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
      setEdit('')
      setConfirm(false)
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
  const errorText=error && (error.startsWith('settings.')?t(error):message(error))
  if(!data) return <p role="status">{errorText || t('settings.memoryLoading')}</p>
  return <fieldset className="brs-memory" disabled={busy}>
    <div className="brs-between">
      <p>{t('settings.immediate')}</p>
      <small role="status">{busy?t('settings.saving'):saved?t('settings.saved'):''}</small>
    </div>
    {error && <p className="brs-banner" role="alert">{errorText}</p>}
    <div className="brs-field">
      <div className="brs-caption"><strong>{t('settings.personal')}</strong>
        <p>{t('settings.personalHint')}</p>
      </div>
      <Switch label={t('settings.personal')} checked={data.enabled} onChange={enabled=>void write({action:'update',enabled})}/>
    </div>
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
      <Button size="sm" disabled={confirm} onClick={()=>setConfirm(true)}>{t('settings.clear')}</Button>
    </div>
    {confirm && <div className="brs-banner" role="alert">
      <span>{t('settings.clearHint')}</span>
      <Button size="sm" onClick={()=>setConfirm(false)}>{t('settings.cancel')}</Button>
      <Button size="sm" variant="outline" onClick={()=>void write({action:'clear'})}>{t('settings.confirmClear')}</Button>
    </div>}
    {!data.enabled ? <p>{t('settings.memoryOff')}</p> :
      <p>{t('settings.memoryOn')}</p>}
    {data.enabled && !data.interests.length && <p>{t('settings.noInterests')}</p>}
    {data.interests.map(item=><div key={item.topic} className="brs-slot">
      <div className="brs-between">
        <strong>{item.topic}</strong>
        <small>{item.corrected?t('settings.corrected'):t(item.confidence==='较高'?'settings.strong':item.confidence==='较弱'?'settings.weak':'settings.observing')} · {t('settings.expires',{date:date(item.expiresAt)})}</small>
      </div>
      {item.reasons.map(r=><p key={r.storyId+r.kind}>{date(r.at)} {t('settings.'+r.kind)} · {r.title}</p>)}
      {edit===item.topic ? <div className="brs-line">
        <input className="brs-input" aria-label={t('settings.correctedTopic')} value={value} maxLength={64} onChange={e=>setValue(e.target.value)}/>
        <Button size="sm" onClick={()=>setEdit('')}>{t('settings.cancel')}</Button>
        <Button size="sm" variant="outline" disabled={!value.trim() || value.trim()===item.topic}
          onClick={()=>void write({action:'correct',topic:item.topic,replacement:value.trim()})}>{t('settings.confirmCorrect')}</Button>
      </div> : <div className="brs-line">
        <Button size="sm" onClick={()=>{setEdit(item.topic);setValue(item.topic)}}>{t('settings.correct')}</Button>
        <Button size="sm" onClick={()=>void write({action:'forget',topic:item.topic})}>{t('settings.forget')}</Button>
        {!data.excluded.includes(item.topic) && <Button size="sm"
          onClick={()=>void write({action:'exclude',topic:item.topic})}>{t('settings.less')}</Button>}
      </div>}
    </div>)}
  </fieldset>
}
