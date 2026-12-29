import { randomUUID } from 'node:crypto'
import { lesson,type Lesson } from './source-experience.ts'
import { webKey,type Captured,type Insight,type Method,type SourceState } from './source-store.ts'
import type { ResearchInput } from './source-query.ts'

function summary(item:Insight|Method) {
  return {lessonId:item.id,revision:item.revision,...('technique' in item ? {technique:item.technique} : {insight:item.text})}
}

function collection(state:SourceState,sourceId?:string) {
  return sourceId ? state.channels.find(c=>c.id===sourceId && !c.inactive)?.insights : state.methods
}

// The editor can only reference observations and lesson revisions actually
// shown in this attempt. These capabilities never enter durable storage.
export class SourceReview {
  private readonly refs=new Map<string,string>()
  private readonly reviewed=new Map<string,number>()
  private readonly channels=new Set<string>()
  private readonly pending:Lesson[]=[]
  private version?:number

  read(state:SourceState,entries:Map<string,Captured>,{sourceId,lessonId,offset=0,leadUrl}:ResearchInput) {
    if(!entries.size) throw new Error('Investigate first. No web observations in this attempt.')
    // Several requests to one host may finish at the same time. Match only
    // an exact URL supplied by the editor, without echoing it in the results.
    const key=leadUrl && webKey(leadUrl)
    const matching=Array.from(entries.values()).filter(entry=>!leadUrl ||
      (key && (entry.lead===key || entry.failedUrl===key)))
    if(!matching.length) throw new Error('No matching observations in this attempt.')
    const channel=sourceId ? state.channels.find(c=>c.id===sourceId && !c.inactive) : undefined
    if(sourceId && !channel) throw new Error('Unavailable channel.')
    const items=lessonId ? collection(state,sourceId) : [...state.methods,...(channel?.insights ?? [])]
    const item=lessonId && items?.find(i=>i.id===lessonId)
    if(lessonId && !item) throw new Error('Unknown lessonId. Use sourceId only for a channel lesson.')
    if(channel) this.channels.add(channel.id)
    for(const i of item ? [item] : items ?? []) this.reviewed.set(i.id,i.revision)
    this.version=state.version
    const observations=matching.slice(offset,offset+48).map(({visit:v,position,statusCode})=>{
      const ref='v-'+v.id.slice(0,12)
      this.refs.set(ref,v.id)
      return {ref,tool:v.tool,outcome:v.outcome,host:v.host,at:v.at,
        ...(position!==undefined && {position}),
        ...(statusCode!==undefined && {statusCode}),
        ...(v.truncated!==undefined && {truncated:v.truncated})}
    })
    const nextOffset=offset+observations.length
    return {status:'ok',observations,
      ...(nextOffset<matching.length && {nextOffset}),
      ...(channel && {sourceId:channel.id}),
      ...(item && {detail:{...summary(item),...(item.reason && {reason:item.reason}),
        observationCount:new Set(item.groups.flat()).size}}),
      ...(!item && {methods:state.methods.map(summary),...(channel && {insights:channel.insights.map(summary)})})}
  }

  queue(state:SourceState,entries:Map<string,Captured>,lessons:Lesson[]) {
    if(this.version!==state.version) throw new Error('Review current lessons and observations first.')
    const batch=lessons.map(raw=>{
      const data=lesson.parse(raw)
      const {action,sourceId,lessonId:id,revision,insight,technique,reason,retainEvidence}=data
      if(sourceId && !this.channels.has(sourceId)) throw new Error('Review that channel first.')
      if(action==='create') {
        if(id || revision) throw new Error('Create does not take a lessonId or revision.')
      } else {
        const item=collection(state,sourceId)?.find(i=>i.id===id)
        if(!item || revision!==item.revision || this.reviewed.get(item.id)!==revision)
          throw new Error('Unknown or stale lesson. Review again.')
      }
      if(action==='revise' ? !reason : reason || retainEvidence!==undefined)
        throw new Error('Supply reason and optional retainEvidence only for revisions.')
      if(action==='confirm' ? insight || technique : sourceId ? !insight || technique : !technique || insight)
        throw new Error('Create or revise with technique for a method, insight for a channel. Confirm without text.')
      const observations=[...new Set(data.observations)].map(ref=>{
        const key=this.refs.get(ref)
        const entry=key && entries.get(key)
        if(!entry) throw new Error('Use current observation refs returned by review.')
        if(sourceId && !state.channels.find(c=>c.id===sourceId)?.identifiers.some(url=>new URL(url).host===entry.visit.host))
          throw new Error('Channel observation host mismatch.')
        return entry.visit.id
      })
      return {...data,observations}
    })
    // A retry must not silently overwrite an earlier decision on the same ID.
    const ids=new Set(this.pending.flatMap(item=>item.lessonId ?? []))
    for(const item of batch) {
      if(!item.lessonId) continue
      if(ids.has(item.lessonId)) throw new Error('Only one decision per existing lesson per attempt.')
      ids.add(item.lessonId)
    }
    this.pending.push(...batch)
    return {status:'queued',count:batch.length}
  }

  // Run after attribution in the same store update. A channel needs an
  // independent identity match on the report or citation, even on shared hosts.
  apply(state:SourceState) {
    const handled=new Map<Insight[],Set<string>>()
    for(const data of this.pending) {
      const {action,sourceId,observations,technique,lessonId,revision,insight}=data
      const channel=sourceId ? state.channels.find(c=>c.id===sourceId && !c.inactive) : undefined
      if(sourceId && !channel) continue
      if(channel && !observations.every(key=>channel.visits.some(v=>v.id===key))) continue
      const items=channel?.insights ?? state.methods
      const same=items.find(item=>'text' in item ? item.text===insight :
        item.technique.when===technique?.when && item.technique.approach===technique.approach)
      const reserved=channel && (handled.get(channel.insights) ?? new Set<string>())
      if(channel && reserved) {
        handled.set(channel.insights,reserved)
        if(insight) reserved.add(insight)
      }
      if(action==='create') {
        const meta={id:randomUUID(),revision:1,groups:[observations]}
        if(same) same.groups.unshift(observations)
        else if(channel && insight) channel.insights.unshift({...meta,text:insight})
        else if(technique) state.methods.unshift({...meta,technique})
        continue
      }
      const target=items.find(i=>i.id===lessonId)
      if(!target || target.revision!==revision) continue
      if('text' in target) reserved?.add(target.text)
      if(action==='revise') {
        if(same && same!==target) continue
        if(!data.retainEvidence) target.groups=[]
        target.reason=data.reason
        if('technique' in target && technique) target.technique=technique
        else if('text' in target && insight) target.text=insight
      }
      target.revision++
      target.groups.unshift(observations)
    }
    return handled
  }
}
