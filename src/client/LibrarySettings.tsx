import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { X } from 'lucide-react'
import type { MemoryCommand, MemoryData } from '../library.ts'
import { memoryChange, requestLibrary } from './use-library.ts'
import './library.css'

const reasons={question:'追问',more:'展开',skip:'跳过'}
const date=(at:number)=>new Date(at).toLocaleDateString('zh-CN',{month:'long',day:'numeric'})

export function LibrarySettings() {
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
      if(sequence.current===n) setError('无法读取个性化设置，请重新连接简报室。')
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
        '操作结果尚未确认，请核对最新设置后再试。':(error as Error).message)
    }finally{
      lock.current=false
      setBusy(false)
      window.dispatchEvent(new Event(memoryChange))
      void refresh()
    }
  }
  if(!data) return <p role="status">{error || '正在读取个性化设置…'}</p>
  return <fieldset className="brs-memory" disabled={busy}>
    <div className="brs-between">
      <p>适用于所有时段。更改会立即保存。</p>
      <small role="status">{busy?'保存中…':saved?'已保存':''}</small>
    </div>
    {error && <p className="brs-banner" role="alert">{error}</p>}
    <div className="brs-field">
      <div className="brs-caption"><strong>个性化记忆</strong>
        <p>从展开、追问和主动跳过的报道中推断兴趣。关闭后暂停学习和使用，仍保留收藏与进度，执行主动追踪和编辑要求。</p>
      </div>
      <Switch label="个性化记忆" checked={data.enabled} onChange={enabled=>void write({action:'update',enabled})}/>
    </div>
    <div className="brs-field">
      <div className="brs-caption"><strong>从收藏发现后续</strong>
        <p>从最近 14 天的收藏中至多选两件事作为线索。优先核查主动追踪的事件。收藏不会自动加入追踪列表。</p>
        {!data.enabled && data.followSaved && <small>已暂停，开启个性化记忆后恢复。</small>}
      </div>
      <Switch label="从收藏发现后续" checked={data.followSaved} disabled={!data.enabled}
        onChange={followSaved=>void write({action:'update',followSaved})}/>
    </div>
    <h3>减少推荐</h3>
    <p>这些题材不会用于个性化选题。想限定报道范围，可以修改内容偏好和编辑要求。</p>
    <div className="brs-tags">
      {data.excluded.map(name=><button type="button" key={name} aria-label={'恢复推荐'+name}
        onClick={()=>void write({action:'restore',topic:name})}>{name}<X size={13}/></button>)}
    </div>
    <div className="brs-line">
      <input className="brs-input" aria-label="减少推荐的题材" placeholder="输入题材" maxLength={64}
        value={excluded} onChange={e=>setExcluded(e.target.value)}/>
      <Button size="sm" variant="outline" disabled={!excluded.trim()}
        onClick={()=>void write({action:'exclude',topic:excluded.trim()})}>添加</Button>
    </div>
    <div className="brs-between">
      <h3>推断兴趣</h3>
      <Button size="sm" disabled={confirm} onClick={()=>setConfirm(true)}>清空记忆</Button>
    </div>
    {confirm && <div className="brs-banner" role="alert">
      <span>清除推断兴趣，并停止用之前的收藏发现后续？收藏、阅读进度、减少推荐的题材和主动追踪都会保留。</span>
      <Button size="sm" onClick={()=>setConfirm(false)}>取消</Button>
      <Button size="sm" variant="outline" onClick={()=>void write({action:'clear'})}>确认清空</Button>
    </div>}
    {!data.enabled ? <p>已关闭，不读取推断兴趣。可以随时清空以前的记忆。</p> :
      <p>仅参考过去 30 天的行为。单篇报道带来的兴趣先观察，积累更多依据后才会影响选题。</p>}
    {data.enabled && !data.interests.length && <p>暂无兴趣记录。</p>}
    {data.interests.map(item=><div key={item.topic} className="brs-slot">
      <div className="brs-between">
        <strong>{item.topic}</strong>
        <small>{item.corrected?'已修正':item.confidence} · {date(item.expiresAt)}到期</small>
      </div>
      {item.reasons.map(r=><p key={r.storyId+r.kind}>{date(r.at)} {reasons[r.kind]}《{r.title}》</p>)}
      {edit===item.topic ? <div className="brs-line">
        <input className="brs-input" aria-label="修正后的兴趣" value={value} maxLength={64} onChange={e=>setValue(e.target.value)}/>
        <Button size="sm" onClick={()=>setEdit('')}>取消</Button>
        <Button size="sm" variant="outline" disabled={!value.trim() || value.trim()===item.topic}
          onClick={()=>void write({action:'correct',topic:item.topic,replacement:value.trim()})}>确认修正</Button>
      </div> : <div className="brs-line">
        <Button size="sm" onClick={()=>{setEdit(item.topic);setValue(item.topic)}}>修正</Button>
        <Button size="sm" onClick={()=>void write({action:'forget',topic:item.topic})}>忘记</Button>
        {!data.excluded.includes(item.topic) && <Button size="sm"
          onClick={()=>void write({action:'exclude',topic:item.topic})}>减少推荐</Button>}
      </div>}
    </div>)}
  </fieldset>
}
