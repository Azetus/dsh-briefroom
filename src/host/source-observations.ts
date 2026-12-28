// Ephemeral observations. Persist only a sanitized projection; these URLs are
// needed verbatim while matching the current edition's leads and citations.
export interface SourceObservation {
  attemptId:string
  sessionId:string
  activationId:string
  callSeq:number
  at:number
  elapsedMs?:number
  tool:'web_fetch'|'web_search'
  outcome:'success'|'empty'|'http_error'|'tool_error'
  requestUrl?:string
  url?:string
  statusCode?:number
  truncated?:boolean
  textLength?:number
  errorCode?:string
  hits?:{url:string;position:number;publishedAt?:string}[]
}

// Minimal projections of the host events. Some hosts omit provenance fields.
// Those events still drive progress, but are insufficient for learning.
interface Envelope { seq?:number; time?:number }
export interface CallEvent extends Envelope {
  type:'tool/call'
  data:{turn:number;step:number;callId:string;name:string;arguments?:string}
}
export interface ResultEvent extends Envelope {
  type:'tool/result'
  surfaceOp?:string
  sourceEventSeqs?:number[]
  data:{
    turn:number
    step:number
    message:{
      toolCallId:string
      isError?:boolean
      source?:{kind:string;callId:string}
      content?:{type:string;text?:string}[]
    }
    meta?:{statusCode?:number;url?:string;truncated?:boolean;sources?:{url:string;publishedAt?:string}[]}
    error?:{code:string}
  }
}

export interface SourceCall {
  tool:SourceObservation['tool']
  callSeq:number
  callId:string
  time?:number
  requestUrl?:string
}

function http(value:unknown):value is string {
  if (typeof value!=='string' || !/^https?:\/\//i.test(value) || /[\s\\]/.test(value)) return false
  const url=URL.parse(value)
  return !!url && !url.username && !url.password
}

const ordinal=(n:unknown):n is number=>typeof n==='number' && Number.isSafeInteger(n) && n>=0

// Don't retain the raw arguments, in particular the search terms.
export function sourceCall({data,seq,time}:CallEvent):SourceCall|undefined {
  const {turn,step,callId,name:tool}=data
  if ((tool!=='web_search' && tool!=='web_fetch') || !ordinal(seq) || !ordinal(turn) || !ordinal(step)
    || typeof callId!=='string' || !callId || typeof data.arguments!=='string') return
  let args:{url?:unknown;queries?:unknown}
  try { args=JSON.parse(data.arguments) } catch { return }
  const call={callSeq:seq,callId,time}
  if (tool==='web_fetch') {
    if (http(args?.url)) return {...call,tool,requestUrl:args.url}
  } else if (Array.isArray(args?.queries) && args.queries.length
    && args.queries.every(q=>typeof q==='string' && q.trim())) return {...call,tool}
}

type Attribution=Pick<SourceObservation,'attemptId'|'sessionId'|'activationId'>

const requestFailures=new Set([
  'WEB_REDIRECT_BLOCKED','WEB_PROVIDER_ERROR','WEB_UNSUPPORTED_CONTENT_TYPE','WEB_FETCH_TOO_LARGE',
  'WEB_FETCH_CERTIFICATE_INVALID','WEB_FETCH_CONNECTION_INTERRUPTED','WEB_FETCH_CONNECTION_REFUSED',
  'WEB_FETCH_CONNECTION_TIMEOUT','WEB_FETCH_DNS_FAILED','WEB_FETCH_NETWORK_ERROR',
  'WEB_FETCH_NETWORK_UNREACHABLE','WEB_FETCH_TIMEOUT',
])

// runEdition already checks the participant, turn, step and pending call.
// Require the original append event and the exact Session log edge as well.
export function sourceResult(call:SourceCall, result:ResultEvent, who:Attribution):SourceObservation|undefined {
  const {data:{message,meta,error},seq,time:at,sourceEventSeqs}=result
  if (!ordinal(seq) || seq<=call.callSeq || !ordinal(at) || result.surfaceOp!=='append'
    || !Array.isArray(sourceEventSeqs) || sourceEventSeqs.length!==1 || sourceEventSeqs[0]!==call.callSeq
    || message?.toolCallId!==call.callId || message.source?.kind!=='tool' || message.source.callId!==call.callId) return
  const {tool,callSeq,time,requestUrl}=call
  const base={
    ...who,tool,callSeq,at,
    ...(requestUrl && {requestUrl}),
    ...(ordinal(time) && at>=time && {elapsedMs:at-time}),
  }
  if (message.isError===true) {
    // A failed web request has no trustworthy HTTP metadata. Ignore denials,
    // cancellation and synthetic recovery outcomes, even if they cite a call.
    const code=error?.code
    if (!code || !requestFailures.has(code)) return
    return {...base,outcome:'tool_error',errorCode:code}
  }
  if (message.isError!==false || error!==undefined || !meta) return
  const truncation=typeof meta.truncated==='boolean' ? {truncated:meta.truncated} : {}
  if (tool==='web_search') {
    if (!Array.isArray(meta.sources)) return
    const hits=meta.sources.flatMap((source,i)=>{
      if (!http(source?.url)) return []
      const date=source.publishedAt
      const dated=typeof date==='string' && /^\d{4}-\d\d-\d\d[TZ .:+\d-]{0,32}$/.test(date) && Number.isFinite(Date.parse(date))
      return [{url:source.url,position:i+1,...(dated && {publishedAt:date})}]
    })
    // A nonempty list with no recognizable hits is not an empty result.
    if (meta.sources.length && !hits.length) return
    return {...base,...truncation,hits,outcome:hits.length?'success':'empty'}
  }
  const {url,statusCode}=meta
  if (!http(url) || !ordinal(statusCode) || statusCode<100 || statusCode>599) return
  const textLength=Array.isArray(message.content)
    ? message.content.reduce((n,b)=>n+(b?.type==='text' && typeof b.text==='string'?b.text.length:0),0)
    : undefined
  return {...base,...truncation,url,statusCode,...(textLength!==undefined && {textLength}),
    outcome:statusCode>=200 && statusCode<300?'success':'http_error'}
}
