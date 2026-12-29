import { randomUUID } from 'node:crypto'
import { ChannelIndex } from './source-identity.ts'
import { tacticText,type Contribution,type Tactic } from './source-notes.ts'
import { addEvidence,evidenceGroups,prune,webKey,type Captured,type Insight,type SourceState,type Visit,type SourceStore } from './source-store.ts'
import { researchText } from './source-experience.ts'
import type { SourceReview } from './source-review.ts'
import type { SourceData,SourceEvidence,SourceInsight } from '../sources.ts'

function support(items:Insight[],text:string,visit:string,checkId?:string,method?:Tactic) {
  let item=items.find(i=>i.text===text)
  if(!item) {
    item={id:randomUUID(),text,visits:[],...(method && {method})}
    items.unshift(item)
  }
  // Only automatic notes from checks depend on a particular assessment.
  // A separate citation or unused lead can support the same lesson on its own.
  const known=item.visits.includes(visit)
  if(!checkId) delete item.checks?.[visit]
  else if(!known || item.checks?.[visit]) {
    const checks=item.checks ??= {}
    checks[visit] ??= []
    checks[visit].push(checkId)
  }
  if(!known) addEvidence(item,[[visit]])
}

export function learnBatch(state:SourceState,captured:Captured[],contributions:Contribution[],
  suggested:Map<string,Set<string>>,review:SourceReview) {
  const index=new ChannelIndex(state.channels)
  const annotations:Parameters<typeof support>[]=[]
  const byUrl=new Map<string,Visit[]>()
  for(const {visit,lead,failedUrl} of captured) {
    const key=lead ?? failedUrl
    if(!key) continue
    const visits=byUrl.get(key) ?? []
    visits.push(visit)
    byUrl.set(key,visits)
  }
  const assigned=new Set<string>()
  const owners=new Map<string,string>()
  const seen=new Set<string>()
  for(const note of contributions) {
    const url=webKey(note.href)
    if(!url) continue
    const matches=byUrl.get(url)
    if(!matches?.length) continue
    const successes=matches.filter(v=>v.outcome==='success')
    if(!successes.length) continue
    const pages=successes.filter(v=>v.tool==='web_fetch')
    const cited=!!(note.storyId || note.eventId)
    if(cited && !pages.length) continue
    const keys=JSON.stringify([note.storyId,note.eventId,note.checkId,url])
    if(seen.has(keys)) continue
    seen.add(keys)
    // One adoption per article or check and URL. Multiple successful fetches are
    // the candidate set; never attribute adoption to each contributor.
    // Keep a single adoption anchor on the newest candidate, so clipping
    // the observation window cannot discard the link but retain its lesson.
    const basis=(pages.length?pages:successes).sort((a,b)=>b.at-a.at)
    const first=basis[0]
    if(cited) {
      const ref={runId:first.runId,...(note.storyId && {storyId:note.storyId}),
        ...(note.eventId && {eventId:note.eventId}),...(note.checkId && {checkId:note.checkId}),
        ...(note.title && {title:note.title.slice(0,160)}),
        candidates:basis.map(v=>v.id).slice(0,24)}
      first.refs.push(ref)
    }
    if(!note.channel) continue
    const owner=owners.get(url)
    if(owner && note.channel.sourceId && note.channel.sourceId!==owner) continue
    const hint=owner ? {...note.channel,sourceId:owner} : note.channel
    const channel=index.resolve(state,hint,first.host,first.at)
    if(!channel) continue
    owners.set(url,channel.id)
    if(note.language) first.language=note.language
    if(note.region) first.region=note.region
    if(note.reading && pages.length) first.reading=note.reading
    for(const v of matches) {
      if(assigned.has(v.id)) continue
      const previous=suggested.get(channel.id)
      if(previous && !previous.has(v.id)) v.revisited=true
      channel.visits.push(v)
      assigned.add(v.id)
    }
    if(note.topic) channel.topics=Array.from(new Set([note.topic,...channel.topics])).slice(0,12)
    // Search hits alone can teach where to find a lead, not how a page reads.
    if(note.insight && pages.length && researchText(260).safeParse(note.insight).success) {
      annotations.push([channel.insights,note.insight,first.id,note.checkId])
    }
    if(note.method && note.method.compare!==note.method.against && pages.length &&
      note.reading!=='title' && note.reading!=='blocked') {
      annotations.push([state.methods,tacticText(note.method),first.id,note.checkId,note.method])
    }
  }
  for(const {visit} of captured) if(!assigned.has(visit.id)) state.unassigned.push(visit)
  // A citation can repeat either wording of a revision. It must not fork
  // the record or turn one leg of a comparison into independent evidence.
  const handled=review.apply(state)
  for(const row of annotations) {
    if(!handled.get(row[0])?.has(row[1])) support(...row)
  }
}

export type Reference=Pick<Visit['refs'][number],'runId'|'storyId'|'eventId'|'checkId'>
export type CheckReference=(ref:Reference)=>boolean

// Use the same live evidence set for review and for resolving an edit.
export function cleanSources(state:SourceState,exists:CheckReference,now:number) {
  function filterEvidence(visits:Visit[]) {
    const missing=new Set<string>()
    for(const v of visits) {
      if(v.refs.length) {
        const original=v.refs
        v.refs=original.filter(exists)
        // Superseding an assessment doesn't undo the underlying page access.
        if(!v.refs.length) for(const r of original) if(!r.checkId) for(const id of r.candidates) missing.add(id)
      }
    }
    return visits.filter(v=>!missing.has(v.id) || v.refs.length>0)
  }
  state.unassigned=filterEvidence(state.unassigned)
  for(const channel of state.channels) channel.visits=filterEvidence(channel.visits)
  return prune(state,now)
}

export function currentSources(store:SourceStore,exists:CheckReference) {
  return cleanSources(structuredClone(store.state),exists,store.now())
}

export function sourceView(store:SourceStore,exists:CheckReference):SourceData {
  const state=currentSources(store,exists)
  const evidence=(v:Visit):SourceEvidence=>({
    at:v.at,host:v.host,tool:v.tool,outcome:v.outcome,...(v.refs[0]?.title && {title:v.refs[0].title}),
    result:v.outcome!=='success'?'failure':v.tool==='web_search'?'hit':'success',
  })
  const records=new Map([...state.unassigned,...state.channels.flatMap(c=>c.visits)].map(v=>[v.id,evidence(v)]))
  function insights(items:Insight[]):SourceInsight[] {
    return items.map(item=>{
      const {id,text,visits,method,technique,reason,revision=1}=item
      const resolve=(key:string)=>records.get(key)!
      const matches=visits.map(resolve)
      return {id,text,revision,at:matches[0].at,evidence:matches,
        groups:evidenceGroups(item).map(group=>group.map(resolve)),
        ...(method && {method}),...(technique && {technique}),...(reason && {reason})}
    })
  }
  const channels=state.channels.map(c=>({
    id:c.id,name:c.name,identifiers:c.identifiers,aliases:c.aliases,inactive:c.inactive,
    ...(c.publisher && {publisher:c.publisher}),at:c.at,observations:c.visits.map(evidence),insights:insights(c.insights),
  }))
  return {enabled:state.enabled,version:state.version,channels,methods:insights(state.methods),unassigned:state.unassigned.length}
}
