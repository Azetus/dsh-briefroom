import { useLocale } from './i18n.tsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BriefroomProps, Snapshot } from '../shared.ts'
import { BriefroomApp } from './App.tsx'

type Updates = {version: string; snapshot: Snapshot}
type Navigation = Pick<BriefroomProps,'onAsk' | 'onOpen'>

async function request(since: string, signal?: AbortSignal, command?: object, locale?:string): Promise<Updates | undefined> {
  const response = await fetch('briefroom/api' + (since ? '?since=' + encodeURIComponent(since) : ''), {
    headers: {'X-Briefroom':'1', ...(command && {'Content-Type':'application/json'}), ...(locale && {'X-Briefroom-Locale':locale})},
    method: command ? 'POST' : 'GET',
    body: command ? JSON.stringify(command) : undefined,
    credentials:'same-origin', cache:'no-store', signal,
  })
  if (response.status === 204) return
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('reader.connectionError')
  const result = await response.json()
  if (!response.ok || !result.snapshot) throw new Error(result.error || 'reader.connectionFailed')
  return result
}

export function Connected(props: Navigation) {
  const {t,locale}=useLocale()
  const [snapshot,setSnapshot] = useState<Snapshot>()
  const [error,setError] = useState<string>()
  const [navigationError,setNavigationError] = useState<string>()
  const version = useRef('')
  const receive = useCallback((update?: Updates) => {
    if (update) {
      const [oldId,oldCounter] = version.current.split('/')
      const [id,counter] = update.version.split('/')
      if (id === oldId && Number(oldCounter) > Number(counter)) return
      version.current = update.version
      setSnapshot(update.snapshot)
    }
    setError(undefined)
  },[])
  useEffect(() => {
    const ctrl = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        const update = await request(version.current,ctrl.signal)
        if (ctrl.signal.aborted) return
        receive(update)
        timer = setTimeout(read,120)
      } catch (err) {
        if (ctrl.signal.aborted) return
        setError(err instanceof Error && !(err instanceof TypeError) ? err.message : 'reader.reconnecting')
        timer = setTimeout(read,2500)
      }
    }
    void read()
    return () => { ctrl.abort(); clearTimeout(timer) }
  },[receive])
  const send = useCallback(async (command: object) => {
    try {
      receive(await request('',undefined,command,locale))
    } catch (err) {
      if (err instanceof TypeError) throw new Error('reader.interrupted')
      throw err
    }
  },[receive,locale])
  const markRead=useCallback((id:string)=>send({action:'read',id}),[send])
  if (!snapshot && !error) return <div className="br-room" role="status">{t('reader.opening')}</div>
  return <BriefroomApp {...props} snapshot={snapshot ?? {issues:[],exchanges:[]}} error={error ?? navigationError}
    onOpen={id => {
      try { props.onOpen(id); setNavigationError(undefined) }
      catch { setNavigationError('reader.sessionMissing') }
    }}
    onGenerate={(attempt,selection) => send(attempt ? {action:'retry', id:attempt} : {action:'generate', id:crypto.randomUUID(), selection})}
    onQuestion={input => send({action:'ask',input,id:crypto.randomUUID()})}
    onRead={markRead} onCancel={id => send({action:'cancel',id})}/>
}
