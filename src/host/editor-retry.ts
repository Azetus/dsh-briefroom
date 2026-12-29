import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Editor } from './edition-control.ts'

interface Request {
  agent:Editor
  turn:number
  step:number
  signal:AbortSignal
  config:{provider:string}
  reason:{kind:string;failure?:{code:string;message:string;providerRetryAfterMs?:number}}
  retryPolicy?:{mode:string;maxRetries?:number;retryableCodes?:string[];initialDelayMs:number;maxDelayMs:number;jitterRatio:number}
}
type Decision={kind:string}|undefined
interface Host {
  on(name:'agent/request-finish',listener:(request:Request,next:()=>Promise<Decision>)=>Promise<Decision>):()=>void
  on(name:'session/event',listener:(session:Editor['session'],event:{type:string;data:{turn:number;step:number;retry:number}})=>void):()=>void
}

const defaults=['EMPTY_RESPONSE','INVALID_TOOL_ARGUMENTS','RATE_LIMIT','SERVER','TIMEOUT','TRANSPORT']

// Supplement only the known rc.1 default. An explicit list, a different
// backoff or a future provider policy owns recovery without our intervention.
function recoverable({config,reason,retryPolicy:p}:Request) {
  const failure=reason.failure
  if(config.provider!=='deepseek-official' || reason.kind!=='error' || !failure ||
    failure.providerRetryAfterMs || p?.mode!=='normal' || p.maxRetries!==5 ||
    p.initialDelayMs!==500 || p.maxDelayMs!==10000 || p.jitterRatio!==0.1 ||
    p.retryableCodes?.length!==defaults.length || !defaults.every(code=>p.retryableCodes!.includes(code))) return false
  return (failure.code==='STREAM_CLOSED' && failure.message==='DeepSeek Messages stream ended before message_stop') ||
    (failure.code==='MALFORMED_RESPONSE' && failure.message==='DeepSeek Messages stream: duplicate message_start')
}

export function editorRetry(ctx:Context,root:Editor,stop:AbortSignal,authorized:(turn:number)=>boolean) {
  const host=ctx as unknown as Host
  const lifetime=new AbortController()
  let attempted:string|undefined
  let exhausted:string|undefined
  const events=host.on('session/event',(session,{type,data})=>{
    if(session!==root.session) return
    if(['permission/preset','sandbox/mode','approval/policy','agent-preset/selected','model/selection'].includes(type)) lifetime.abort()
    if(type==='llm/retry' && data.retry>=5) exhausted=data.turn+'/'+data.step
  })
  const finish=host.on('agent/request-finish',async(request,next)=>{
    const result=await next()
    if(result!==undefined || request.agent!==root || !recoverable(request)) return result
    const key=request.turn+'/'+request.step
    const signal=AbortSignal.any([lifetime.signal,stop,request.signal])
    if(signal.aborted || !authorized(request.turn) || key===attempted || key===exhausted) return
    attempted=key
    await delay(request.retryPolicy!.initialDelayMs,undefined,{signal}).catch(()=>{})
    if(!signal.aborted && authorized(request.turn)) return {kind:'retry'}
  })
  return ()=>{lifetime.abort();finish();events()}
}
