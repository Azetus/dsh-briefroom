import { randomUUID } from 'node:crypto'
import { lesson,techniqueText,type Lesson } from './source-experience.ts'
import { addEvidence,webKey,type Captured,type Insight,type SourceState } from './source-store.ts'
import type { ResearchInput } from './source-query.ts'

function summary(item:Insight) {
  const {id,revision=1,technique,text}=item
  return {id,revision,...(technique ? {when:technique.when,approach:technique.approach} : {text})}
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

  read(state:SourceState,entries:Map<string,Captured>,{sourceId,id,offset=0,leadUrl}:ResearchInput) {
    if(!entries.size) throw new Error('Investigate first. No web observations in this attempt.')
    // Several requests to one host may finish at the same time. Match only
    // an exact URL supplied by the editor, without echoing it in the results.
    const key=leadUrl && webKey(leadUrl)
    const matching=Array.from(entries.values()).filter(entry=>!leadUrl ||
      (key && (entry.lead===key || entry.failedUrl===key)))
    if(!matching.length) throw new Error('No matching observations in this attempt.')
    const channel=sourceId ? state.channels.find(c=>c.id===sourceId && !c.inactive) : undefined
    if(sourceId && !channel) throw new Error('Unavailable channel.')
    const items=[...state.methods,...(channel?.insights ?? [])]
    const item=id ? items.find(i=>i.id===id) : undefined
    if(id && !item) throw new Error('Unknown lesson in this review.')
    if(channel) this.channels.add(channel.id)
    for(const i of items) this.reviewed.set(i.id,i.revision ?? 1)
    this.version=state.version
    const observations=matching.slice(offset,offset+48).map(({visit:v})=>{
      const ref='v-'+v.id.slice(0,12)
      this.refs.set(ref,v.id)
      return {ref,tool:v.tool,outcome:v.outcome,host:v.host,at:v.at,
        ...(v.position!==undefined && {position:v.position}),
        ...(v.statusCode!==undefined && {statusCode:v.statusCode}),
        ...(v.truncated!==undefined && {truncated:v.truncated})}
    })
    const nextOffset=offset+observations.length
    return {status:'ok',methods:state.methods.map(summary),observations,
      ...(nextOffset<matching.length && {nextOffset}),
      ...(channel && {sourceId:channel.id,insights:channel.insights.map(summary)}),
      ...(item && {detail:{...summary(item),...(item.technique && {technique:item.technique}),...(item.reason && {reason:item.reason}),
        text:item.text,observationCount:item.visits.length}})}
  }

  queue(state:SourceState,entries:Map<string,Captured>,lessons:Lesson[]) {
    if(this.version!==state.version) throw new Error('Review current lessons and observations first.')
    const batch=lessons.map(raw=>{
      const data=lesson.parse(raw)
      const {action,sourceId,id,revision,insight,technique,reason,retainEvidence}=data
      if(sourceId && !this.channels.has(sourceId)) throw new Error('Review that channel first.')
      if(action==='create') {
        if(id || revision) throw new Error('Create does not take an existing ID or revision.')
      } else {
        const item=collection(state,sourceId)?.find(i=>i.id===id)
        if(!item || revision!==(item.revision ?? 1) || this.reviewed.get(item.id)!==revision)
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
    const ids=new Set(this.pending.flatMap(item=>item.id ?? []))
    for(const item of batch) {
      if(!item.id) continue
      if(ids.has(item.id)) throw new Error('Only one decision per existing lesson per attempt.')
      ids.add(item.id)
    }
    this.pending.push(...batch)
    return {status:'queued',count:batch.length}
  }

  // Run after attribution in the same store update. A channel needs an
  // independent identity match on the report or citation, even on shared hosts.
  apply(state:SourceState) {
    const handled=new Map<Insight[],Set<string>>()
    for(const data of this.pending) {
      const {action,sourceId,observations,technique,id,revision}=data
      const items=collection(state,sourceId)
      if(!items) continue
      if(sourceId) {
        const own=state.channels.find(c=>c.id===sourceId)!.visits
        if(!observations.every(key=>own.some(v=>v.id===key))) continue
      }
      const text=technique ? techniqueText(technique) : data.insight
      const reserved=handled.get(items) ?? new Set<string>()
      handled.set(items,reserved)
      if(text) reserved.add(text)
      if(action==='create') {
        const found=items.find(i=>i.text===text)
        if(found) addEvidence(found,[observations])
        else items.unshift({id:randomUUID(),revision:1,text:text!,visits:observations,
          groups:[observations],...(technique && {technique})})
        continue
      }
      const target=items.find(i=>i.id===id)
      if(!target || (target.revision ?? 1)!==revision) continue
      reserved.add(target.text)
      if(action==='revise') {
        if(items.some(i=>i!==target && i.text===text)) continue
        if(!data.retainEvidence) {
          target.visits=[]
          delete target.groups
        }
        target.text=text!
        target.reason=data.reason
        delete target.method
        if(technique) target.technique=technique
      }
      target.revision=revision!+1
      addEvidence(target,[observations])
    }
    return handled
  }
}
