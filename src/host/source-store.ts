import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type { SourceObservation } from './source-observations.ts'
import { technique } from './source-experience.ts'

const str=z.string()
const int=z.number().int().nonnegative()
const day=86_400_000
export const limits={channels:120,visits:24,unassigned:180,methods:36,insights:12,bytes:1_500_000}
const ref=z.object({runId:str,storyId:str.optional(),eventId:str.optional(),checkId:str.optional(),
  title:str.optional(),candidates:z.array(str)})
const visitSchema=z.object({
  id:str,runId:str,at:int,tool:z.enum(['web_search','web_fetch']),
  outcome:z.enum(['success','empty','http_error','tool_error']),
  url:str.optional(),requested:str.optional(),host:str,position:int.optional(),publishedAt:str.optional(),
  elapsedMs:int.optional(),statusCode:int.optional(),truncated:z.boolean().optional(),
  textLength:int.optional(),errorCode:str.optional(),refs:z.array(ref),
  language:str.optional(),region:str.optional(),reading:str.optional(),
  revisited:z.boolean().optional(),
})
const insightSchema=z.object({id:str,text:str,visits:z.array(str),
  revision:int.optional(),reason:str.optional(),technique:technique.optional(),
  groups:z.array(z.array(str)).optional(),
  // Singleton evidence derived solely from check annotations, keyed by visit.
  checks:z.record(str,z.array(str)).optional(),
  method:z.object({when:str,compare:str,against:str}).optional()})
const channelSchema=z.object({
  id:str,name:str,publisher:str.optional(),kind:str.optional(),inactive:z.boolean(),at:int,
  aliases:z.array(str),identifiers:z.array(str),account:str.optional(),topics:z.array(str),
  visits:z.array(visitSchema),insights:z.array(insightSchema),lastSuggested:int.optional(),
})
const stateSchema=z.object({
  version:int,generation:int,enabled:z.boolean(),channels:z.array(channelSchema),
  unassigned:z.array(visitSchema),methods:z.array(insightSchema),batches:z.array(str),
})
export type Visit=z.infer<typeof visitSchema>
export type Channel=z.infer<typeof channelSchema>
export type SourceState=z.infer<typeof stateSchema>
export type Insight=z.infer<typeof insightSchema>
export const emptyState=():SourceState=>({
  version:0,generation:0,enabled:true,channels:[],unassigned:[],methods:[],batches:[],
})
const spec={
  name:'briefroom_sources',version:1,layout:'per-record',tables:{memory:{valueSchema:stateSchema}},
}
export interface SourceTable {
  get(key:string):SourceState|undefined
  put(key:string,state:SourceState):Promise<void>
  update(key:string,change:(current:SourceState)=>SourceState):Promise<SourceState>
}
interface Domain {table(name:string):SourceTable;close():Promise<void>}

export function webKey(value:string) {
  const url=URL.parse(value)
  if(!url || !/^https?:\/\//i.test(value) || url.username || url.password || /[\s\\]/.test(value)) return
  url.hash=''
  return url.href
}

// Keep URL identity for matching only in the active attempt. Query values may
// contain signatures or reader searches. Never turn a stripped URL into a lead.
function page(value?:string) {
  if(!value) return
  const key=webKey(value)
  if(!key) return
  const url=new URL(key)
  url.search=''
  return url.href.length<=512 ? url.href : url.origin
}
export function fingerprint(...parts:(string|number)[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0,24)
}
export interface Captured {visit:Visit;lead?:string;failedUrl?:string}
export function project(runId:string,o:SourceObservation):Captured[] {
  const items=o.tool==='web_search' && o.hits?.length ? o.hits : [undefined]
  return items.map(hit=>{
    const raw=hit?.url ?? o.url ?? o.requestUrl
    const url=page(raw)
    const requested=page(o.requestUrl)
    const lead=hit || (o.tool==='web_fetch' && o.outcome==='success' && o.url) ? raw && webKey(raw) : undefined
    const visit:Visit={
      id:fingerprint(o.attemptId,o.sessionId,o.activationId,o.callSeq,hit?.position ?? 0),
      runId,at:o.at,tool:o.tool,outcome:o.outcome,host:url ? new URL(url).host : '',refs:[],
      ...(url && {url}),...(requested && {requested}),
      ...(hit && {position:hit.position}),
      ...(hit?.publishedAt && {publishedAt:hit.publishedAt.slice(0,50)}),
      ...(o.elapsedMs!==undefined && {elapsedMs:Math.round(o.elapsedMs)}),
      ...(o.statusCode!==undefined && {statusCode:o.statusCode}),
      ...(o.textLength!==undefined && {textLength:o.textLength}),
      ...(o.truncated!==undefined && {truncated:o.truncated}),
      ...(o.errorCode && /^[A-Z0-9_-]{1,64}$/.test(o.errorCode) && {errorCode:o.errorCode}),
    }
    // A failed fetch can be grouped with an independently identified article,
    // but it can never unlock research or count as a read.
    const failedUrl=o.tool==='web_fetch' && !lead && raw ? webKey(raw) : undefined
    return {visit,lead,failedUrl}
  })
}

function recent(visits:Visit[],now:number,max:number) {
  const kept=visits.filter(v=>v.at<=now+day && now-v.at<day*(v.outcome==='success'?90:14))
    .sort((a,b)=>b.at-a.at).slice(0,max)
  const remaining=new Set(kept.map(v=>v.id))
  for(const v of kept) for(const ref of v.refs) ref.candidates=ref.candidates.filter(id=>remaining.has(id))
  return kept
}

// A legacy visit was sufficient on its own. In a comparison all observations
// in one group are required. Independent repetitions are separate groups.
export function evidenceGroups(item:Insight) {
  return item.groups ?? item.visits.map(id=>[id])
}

export function addEvidence(item:Insight,groups:string[][]) {
  item.groups=[...groups,...evidenceGroups(item)]
  item.visits=[...new Set(item.groups.flat())]
}

export function supported(items:Insight[],evidence:Map<string,Visit>,max:number) {
  return items.flatMap(item=>{
    const newest=(a:string,b:string)=>evidence.get(b)!.at-evidence.get(a)!.at
    const seen=new Set<string>()
    const checks:Record<string,string[]>={}
    const groups=evidenceGroups(item).filter(ids=>{
      if(!ids.length || !ids.every(id=>evidence.has(id))) return false
      const id=ids[0]
      if(ids.length===1 && item.checks?.[id]) {
        const active=item.checks[id].filter(checkId=>evidence.get(id)!.refs.some(r=>r.checkId===checkId))
        if(!active.length) return false
        checks[id]=active
      }
      const key=JSON.stringify(ids.toSorted())
      if(seen.has(key)) return false
      seen.add(key)
      return true
    }).map(ids=>ids.toSorted(newest)).sort((a,b)=>newest(a[0],b[0])).slice(0,12)
    if(!groups.length) return []
    const kept={...item,visits:[...new Set(groups.flat())].sort(newest)}
    if(item.checks) {
      for(const id of Object.keys(checks)) if(!groups.some(g=>g.length===1 && g[0]===id)) delete checks[id]
      if(Object.keys(checks).length) kept.checks=checks
      else delete kept.checks
    }
    if(groups.some(ids=>ids.length>1)) kept.groups=groups
    else delete kept.groups
    return [kept]
  }).sort((a,b)=>evidence.get(b.visits[0])!.at-evidence.get(a.visits[0])!.at).slice(0,max)
}

// Clean inside the same record update as the edit, including eviction and merges.
// Readers repeat the expiry check so time alone cannot expose stale references.
export function prune(state:SourceState,now:number) {
  state.batches=state.batches.slice(-128)
  state.unassigned=recent(state.unassigned,now,limits.unassigned)
  state.channels=state.channels.sort((a,b)=>b.at-a.at).slice(0,limits.channels)
  for(const channel of state.channels) {
    channel.visits=recent(channel.visits,now,limits.visits)
    const own=new Map(channel.visits.map(v=>[v.id,v]))
    channel.insights=supported(channel.insights,own,limits.insights)
  }
  // Re-evaluate the full list after every eviction. A method outside the
  // initial top window may still have evidence when earlier ones lose it.
  const candidates=state.methods
  const cleanMethods=()=>{
    const all=new Map([...state.unassigned,...state.channels.flatMap(c=>c.visits)].map(v=>[v.id,v]))
    state.methods=supported(candidates,all,limits.methods)
  }
  cleanMethods()
  while(Buffer.byteLength(JSON.stringify(state))>limits.bytes) {
    if(state.unassigned.length) state.unassigned.splice(-32)
    else if(state.channels.length) {
      state.channels.splice(-Math.max(1,Math.ceil(state.channels.length/10)))
    } else throw new Error('Source memory is too large')
    cleanMethods()
  }
  return state
}

const stale=Symbol('discarded source batch')

export class SourceStore {
  private readonly table:SourceTable
  readonly now:()=>number
  constructor(table:SourceTable,now=Date.now){this.table=table;this.now=now}
  async init() {
    if(!this.table.get('state')) await this.table.put('state',emptyState())
  }
  get state() {
    const state=this.table.get('state')
    if(!state) throw new Error('Source memory unavailable')
    return state
  }
  ticket() {
    try {
      const state=this.state
      return state.enabled ? state.generation : undefined
    } catch {return}
  }
  update(apply:(draft:SourceState)=>void) {
    return this.table.update('state',current=>{
      const draft=structuredClone(current)
      apply(draft)
      draft.version++
      return prune(draft,this.now())
    })
  }
  async learn(generation:number,batch:string,apply:(draft:SourceState)=>void) {
    try {
      await this.update(draft=>{
        if(!draft.enabled || draft.generation!==generation || draft.batches.includes(batch)) throw stale
        apply(draft)
        draft.batches.push(batch)
      })
      return true
    } catch(error) {
      if(error===stale) return false
      throw error
    }
  }
}
export async function openSourceStore(ctx:Context) {
  const storage:{open(specification:typeof spec):Promise<Domain>}=ctx.get('storageDomain')
  const domain=await storage.open(spec)
  try {
    const store=new SourceStore(domain.table('memory'))
    await store.init()
    return {store,close:()=>domain.close()}
  } catch(error) {
    await domain.close()
    throw error
  }
}
