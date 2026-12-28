import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { useLocale } from './i18n.tsx'
import { legacyReader, progressOf, resumeLibrary } from '../library.ts'
import type { LibraryData } from '../library.ts'
import { publishedKey, restore, type Reader } from './reader.ts'
import type { Issue } from './issues.ts'

export const memoryChange='briefroom:memory'
class Rejected extends Error {}
export async function requestLibrary(body?:object):Promise<LibraryData> {
  const response=await fetch('briefroom/library',{
    method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000),
    headers:{'X-Briefroom':'1',...(body && {'Content-Type':'application/json'})},
    ...(body && {body:JSON.stringify(body)}),
  })
  const result=await response.json()
  if(response.status===400 || response.status===409) throw new Rejected(result.error || 'settings.reviewLibrary')
  if(!response.ok || !Array.isArray(result.saved)) throw new Error('settings.libraryUnavailable')
  return result
}

const migration=publishedKey+'.import'
function legacy(catalog:Issue[]) {
  try {
    const local=localStorage.getItem(publishedKey)
    const old=localStorage.getItem(migration)
    if(old==='done') return
    // Mark fresh browsers too, before the reader writes its first local
    // snapshot. A later reload must not import a stale copy as legacy data.
    if(!local) {
      localStorage.setItem(migration,'done')
      return
    }
    const device=old || crypto.randomUUID()
    localStorage.setItem(migration,device)
    return {action:'import',device,...legacyReader(restore(local,catalog))}
  } catch { return }
}

type Pending=Record<string,unknown>
export function useLibrary(reader:Reader,setReader:Dispatch<SetStateAction<Reader>>,catalog:Issue[],initial?:string) {
  const {t,message}=useLocale()
  const [data,setData]=useState<LibraryData>()
  const [error,setError]=useState('')
  const [sync]=useState(()=>({
    pending:[] as Pending[], first:true,busy:false,alive:false,local:reader,
    applied:undefined as Reader|undefined, start:legacy(catalog), navigated:!!initial,
  }))
  const issues=useRef(catalog)
  useEffect(()=>{ issues.current=catalog },[catalog])

  // Only install the last response after all intervening local actions have
  // been sent. A late acknowledgement must not undo a newer bookmark.
  const drain=useCallback(async()=>{
    if(sync.busy) return
    sync.busy=true
    let rejected=''
    try {
      let next:LibraryData|undefined
      if(sync.start) {
        try {
          next=await requestLibrary(sync.start)
          try {localStorage.setItem(migration,'done')} catch { /* The host also deduplicates imports. */ }
        }catch(error) {
          if(!(error instanceof Rejected)) throw error
          rejected=error.message
        }
        sync.start=undefined
      }
      if(!next && !sync.pending.length) next=await requestLibrary()
      while(sync.pending.length){
        try {next=await requestLibrary(sync.pending[0])}
        catch(error){
          if(!(error instanceof Rejected)) throw error
          rejected=error.message
          next=await requestLibrary()
        }
        sync.pending.shift()
      }
      if(!sync.alive || !next) return
      const latest=next
      const resume=sync.first && !sync.navigated
      sync.first=false
      setError(rejected)
      setData(latest)
      setReader(current=>{
        if(current!==sync.local || sync.pending.length || !issues.current.length) return current
        const restored=resumeLibrary(current,latest,issues.current,resume)
        if(JSON.stringify(current)===JSON.stringify(restored)) return current
        sync.applied=restored
        return restored
      })
    } catch {
      if(sync.alive) setError('settings.syncError')
    } finally { sync.busy=false }
  },[sync,setReader])
  const send=useCallback((body:Pending)=>{
    sync.pending.push(body)
    void drain()
  },[drain,sync])
  useEffect(()=>{
    sync.alive=true
    const refresh=()=>{ if(!document.hidden) void drain() }
    void drain()
    const timer=setInterval(refresh,30000)
    window.addEventListener(memoryChange,refresh)
    window.addEventListener('online',refresh)
    window.addEventListener('focus',refresh)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{
      sync.alive=false
      clearInterval(timer)
      window.removeEventListener(memoryChange,refresh)
      window.removeEventListener('online',refresh)
      window.removeEventListener('focus',refresh)
      document.removeEventListener('visibilitychange',refresh)
    }
  },[sync,drain])
  useEffect(()=>{
    const old=sync.local
    sync.local=reader
    if(old===reader || reader===sync.applied) return
    if(old.saved!==reader.saved){
      for(const storyId of new Set([...old.saved,...reader.saved])){
        const value=reader.saved.includes(storyId)
        if(value!==old.saved.includes(storyId)) send({action:'save',storyId,value})
      }
    }
    if(old.place!==reader.place || old.threads!==reader.threads){
      sync.navigated=true
      send({action:'progress',progress:progressOf(reader),version:data?.version})
    }
  },[sync,reader,send,data?.version])

  const signal=(kind:'question'|'skip',storyIds:string[])=>{
    if(data?.enabled && storyIds.length) send({action:'signal',kind,storyIds,version:data.version})
  }
  const later=data?.later ?? []
  return {
    error:error && (error.startsWith('settings.') ? t(error) : message(error)),enabled:!!data?.enabled,later,excluded:data?.excluded ?? [],
    toggleLater(storyId:string){ send({action:'later',storyId,value:!later.includes(storyId)}) },
    skip(storyId:string){ signal('skip',[storyId]) },
    question(storyIds:string[]){ signal('question',storyIds) },
    less(storyId:string){
      const story=issues.current.flatMap(i=>i.stories).find(s=>s.id===storyId)
      if(data?.enabled && story) send({action:'exclude',topic:story.topic,version:data.version})
    },
  }
}
