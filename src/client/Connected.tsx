import { useCallback, useEffect, useRef, useState } from 'react'
import type { BriefroomProps, Snapshot } from '../shared.ts'
import { BriefroomApp } from './App.tsx'

type Updates = {version: string; snapshot: Snapshot}
type Navigation = Pick<BriefroomProps,'onAsk' | 'onOpen'>

async function request(since: string, signal?: AbortSignal, command?: object): Promise<Updates | undefined> {
  const response = await fetch('briefroom/api' + (since ? '?since=' + encodeURIComponent(since) : ''), {
    headers: {'X-Briefroom':'1', ...(command ? {'Content-Type':'application/json'} : {})},
    method: command ? 'POST' : 'GET',
    body: command ? JSON.stringify(command) : undefined,
    credentials:'same-origin', cache:'no-store', signal,
  })
  if (response.status === 204) return
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('无法连接编辑部，请检查 DSH 登录和插件状态。')
  const result = await response.json()
  if (!response.ok || !result.snapshot) throw new Error(result.error || '简报室连接失败。')
  return result
}

export function Connected(props: Navigation) {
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
        setError(err instanceof Error ? err.message : '编辑部已断开，正在重连…')
        timer = setTimeout(read,2500)
      }
    }
    void read()
    return () => { ctrl.abort(); clearTimeout(timer) }
  },[receive])
  const send = useCallback(async (command: object) => {
    try {
      receive(await request('',undefined,command))
    } catch (err) {
      if (err instanceof TypeError) throw new Error('连接中断，请查看消息状态再决定是否重试。')
      throw err
    }
  },[receive])
  const markRead=useCallback((id:string)=>send({action:'read',id}),[send])
  if (!snapshot && !error) return <div className="br-room" role="status">正在打开简报…</div>
  return <BriefroomApp {...props} snapshot={snapshot ?? {issues:[],exchanges:[]}} error={error ?? navigationError}
    onOpen={id => {
      try { props.onOpen(id); setNavigationError(undefined) }
      catch { setNavigationError('无法打开关联会话，请在 DSH 工作区确认它是否仍然可用。') }
    }}
    onGenerate={(attempt,selection) => send(attempt ? {action:'retry', id:attempt} : {action:'generate', id:crypto.randomUUID(), selection})}
    onQuestion={input => send({action:'ask',input,id:crypto.randomUUID()})}
    onRead={markRead} onCancel={id => send({action:'cancel',id})}/>
}
