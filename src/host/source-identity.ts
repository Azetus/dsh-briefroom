import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { SourceCommand } from '../sources.ts'
import { webKey,type SourceState,type Channel } from './source-store.ts'
import { SettingsError } from './settings.ts'

const name=z.string().trim().min(1).max(100).regex(/^[^\p{Cc}\p{Cf}]+$/u)
const id=z.string().min(1).max(128)
export const channelHint=z.strictObject({
  name:name.describe('Name of the publishing channel.'),sourceId:id.optional().describe('Only a matching candidate from lookup. Omit when uncertain.'),
  canonicalUrl:z.string().max(512).optional().describe('Verified public channel homepage on the same host as the article. Needed for attribution even with sourceId. Never guess or use a post URL or signed URL.'),
  publisher:name.optional().describe('Parent publisher, if known. Distinct channels can share one publisher.'),
  kind:z.enum(['site','section','account','community','repository','other']).optional().describe('Kind of publishing channel. Omit when uncertain.'),
  accountId:name.optional().describe('Stable public platform ID only, not display name or mutable handle. Requires a verified homepage.'),
  aliases:z.array(name.describe('Known alternate name.')).max(4).optional().describe('Other names for this same channel.'),
})
export type ChannelHint=z.infer<typeof channelHint>
const normalized=(value:string)=>value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ')

// Query keys can identify accounts. Reject ambiguous/private links instead of
// collapsing several accounts into the same path or storing opaque query values.
export function identifier(value:string) {
  if(!value || value.length>512 || value.includes('#')) return
  const key=webKey(value)
  if(!key || key.length>512) return
  const url=new URL(key)
  for(const [key,value] of url.searchParams) {
    if(!/^(id|channel|user|account|org|section|profile)$/i.test(key) || !/^[\w.-]{1,80}$/.test(value)) return
  }
  return url.href
}
const unique=(values:string[],max:number)=>[...new Set(values)].slice(0,max)
const scoped=(url:string,accountId:string)=>JSON.stringify([new URL(url).host,accountId])
const labels=(c:Channel)=>[c.name,...c.aliases,...(c.publisher?[c.publisher]:[])]

export class ChannelIndex {
  readonly byId=new Map<string,Channel>()
  private readonly identifiers=new Map<string,Set<Channel>>()
  private readonly names=new Map<string,Set<Channel>>()
  constructor(channels:Channel[]) { for(const channel of channels) this.add(channel) }
  add(c:Channel) {
    this.byId.set(c.id,c)
    const index=(map:Map<string,Set<Channel>>,key:string)=>{
      const items=map.get(key) ?? new Set<Channel>()
      items.add(c)
      map.set(key,items)
    }
    for(const key of c.identifiers) index(this.identifiers,key)
    if(c.account) index(this.identifiers,c.account)
    for(const label of labels(c)) index(this.names,normalized(label))
  }
  candidates(hint:ChannelHint) {
    const candidates=new Set<Channel>()
    const url=hint.canonicalUrl && identifier(hint.canonicalUrl)
    if(url) {
      for(const c of this.identifiers.get(url) ?? []) candidates.add(c)
      if(hint.accountId) for(const c of this.identifiers.get(scoped(url,hint.accountId)) ?? []) candidates.add(c)
    }
    for(const key of [hint.name,hint.publisher,...(hint.aliases ?? [])]) {
      if(key) for(const item of this.names.get(normalized(key)) ?? []) candidates.add(item)
    }
    return [...candidates].filter(c=>!c.inactive)
  }

  // A name is only a hint. Even an explicit ID must agree with a verified
  // identifier. The same handle with a different stable account ID is a conflict.
  resolve(state:SourceState,hint:ChannelHint,host:string,at:number) {
    const url=hint.canonicalUrl && identifier(hint.canonicalUrl)
    if(!url || new URL(url).host!==host) return
    const account=hint.accountId && scoped(url,hint.accountId)
    const matches=new Set(this.identifiers.get(url))
    if(account) for(const c of this.identifiers.get(account) ?? []) matches.add(c)
    if(matches.size>1) return
    let [c]=matches
    if(hint.sourceId && c?.id!==hint.sourceId) return
    if(c) {
      if(c.inactive || (account && c.account && account!==c.account) ||
        (hint.kind && c.kind && hint.kind!==c.kind)) return
      if(!c.identifiers.includes(url) && c.identifiers.length>=8) return
      c.identifiers=unique([...c.identifiers,url],8)
      if(account) c.account??=account
      if(hint.publisher) c.publisher??=hint.publisher
      if(hint.kind) c.kind??=hint.kind
      c.at=Math.max(at,c.at)
    } else {
      c={id:randomUUID(),name:hint.name,at,inactive:false,identifiers:[url],aliases:[],topics:[],insights:[],visits:[],
        ...(hint.kind && {kind:hint.kind}),...(account && {account}),...(hint.publisher && {publisher:hint.publisher})}
      state.channels.push(c)
    }
    c.aliases=unique([...c.aliases,hint.name,...(hint.aliases ?? [])].filter(n=>n!==c.name),12)
    this.add(c)
    return c
  }
}

export const managementSchema=z.strictObject({
  action:z.enum(['get','update','correct','merge','forget','clear']).describe('Read, change enabled state, replace channel identity, merge channels, forget one entry or erase all.'),
  version:z.number().int().nonnegative().optional().describe('Latest source memory version from get. Required for writes.'),
  id:id.optional(),duplicateId:id.optional(),
  enabled:z.boolean().optional().describe('Required for update. False stops learning and editor retrieval.'),
  name:name.optional().describe('Full channel name for correct.'),
  publisher:z.string().trim().max(100).optional().describe('Parent publisher for correct. Empty or omitted clears it.'),
  identifiers:z.array(z.string().max(512).describe('Verified public channel URL, without fragment or private query.')).max(8)
    .optional().describe('All identity URLs for correct. Empty clears them.'),
  aliases:z.array(name.describe('One alternate channel name.')).max(12).optional().describe('All aliases for correct. Empty clears them.'),
  inactive:z.boolean().optional().describe('Required for correct. True excludes this channel from retrieval and attribution.'),
})
export function invalid():never {throw new SettingsError(400,'请检查请求内容。')}
export function sourceCommand(input:unknown):SourceCommand|{action:'get'} {
  const data=managementSchema.safeParse(input).data
  if(!data) return invalid()
  const {action,version,id,duplicateId,enabled,name,publisher,identifiers,aliases,inactive}=data
  if(action==='get') return {action}
  if(version===undefined) return invalid()
  if(action==='update' && enabled!==undefined) return {action,version,enabled}
  if(action==='clear') return {action,version}
  if(!id) return invalid()
  if(action==='forget') return {action,id,version}
  if(action==='merge' && duplicateId && duplicateId!==id) return {action,id,duplicateId,version}
  if(action==='correct' && name && identifiers && aliases && inactive!==undefined) {
    return {action,id,version,name,publisher,identifiers,aliases,inactive}
  }
  return invalid()
}

export function manageSources(state:SourceState,op:SourceCommand) {
  if(op.version!==state.version) throw new SettingsError(409,'设置已更新，请刷新后重试。')
  // Identity corrections also invalidate queued batches that carry the old identity.
  state.generation++
  if(op.action==='update') {state.enabled=op.enabled;return}
  if(op.action==='clear') {
    state.channels=[];state.unassigned=[];state.methods=[];state.batches=[]
    return
  }
  const channel=state.channels.find(c=>c.id===op.id)
  if(op.action==='forget') {
    if(channel) state.channels=state.channels.filter(c=>c!==channel)
    else {
      const owner=state.channels.find(c=>c.insights.some(i=>i.id===op.id))
      const list=owner?.insights ?? state.methods
      const index=list.findIndex(item=>item.id===op.id)
      if(index<0) return invalid()
      list.splice(index,1)
    }
    return
  }
  if(!channel) return invalid()
  if(op.action==='correct') {
    const ids=op.identifiers.map(value=>identifier(value) || invalid())
    if(state.channels.some(c=>c!==channel && c.identifiers.some(url=>ids.includes(url)))) return invalid()
    if(!channel.identifiers.some(url=>ids.includes(url))) delete channel.account
    channel.identifiers=unique(ids,8)
    channel.name=op.name
    channel.inactive=op.inactive
    channel.aliases=unique(op.aliases.filter(a=>a!==op.name),12)
    if(op.publisher) channel.publisher=op.publisher
    else delete channel.publisher
    return
  }
  const other=state.channels.find(c=>c.id===op.duplicateId)
  if(!other || (other.account && channel.account && channel.account!==other.account)) return invalid()
  const identifiers=[...new Set([...channel.identifiers,...other.identifiers])]
  if(identifiers.length>8) return invalid()
  channel.identifiers=identifiers
  if(other.account) channel.account??=other.account
  channel.aliases=unique([...channel.aliases,other.name,...other.aliases].filter(n=>n!==channel.name),12)
  channel.topics=unique([...channel.topics,...other.topics],12)
  channel.at=Math.max(channel.at,other.at)
  // Methods cite the stable observation, never another channel. Moving it
  // retains the supporting evidence; prune drops any evicted observations.
  channel.visits=[...new Map([...channel.visits,...other.visits].map(v=>[v.id,v])).values()]
  for(const item of other.insights) {
    const existing=channel.insights.find(i=>i.text===item.text)
    if(existing) {
      existing.groups.unshift(...item.groups)
      if(item.checks) existing.checks={...existing.checks,...item.checks}
    }
    else channel.insights.push(item)
  }
  state.channels=state.channels.filter(c=>c!==other)
}
