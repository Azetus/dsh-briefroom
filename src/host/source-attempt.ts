import type { SourceObservation } from './source-observations.ts'
import type { Contribution } from './source-notes.ts'
import { currentSources,learnBatch,type CheckReference } from './source-learning.ts'
import { lookup,type ResearchInput } from './source-query.ts'
import { fingerprint,project,webKey,type Captured,type SourceStore } from './source-store.ts'

// Never reuse evidence across attempts, even if a retry reuses the session.
export class SourceAttempt {
  private readonly store:SourceStore
  private readonly runId:string
  readonly attemptId:string
  private readonly generation?:number
  private readonly entries=new Map<string,Captured>()
  private readonly contributions:Contribution[]=[]
  private readonly suggested=new Map<string,Set<string>>()
  private readonly eventFor:(storyId:string)=>string|undefined
  private readonly exists:CheckReference
  private closed=false
  constructor(store:SourceStore,runId:string,attemptId:string,exists:CheckReference=()=>true,
    eventFor:(storyId:string)=>string|undefined=()=>undefined) {
    this.eventFor=eventFor
    this.exists=exists
    this.store=store
    this.runId=runId
    this.attemptId=attemptId
    this.generation=store.ticket()
  }
  get enabled() {
    return !this.closed && this.generation!==undefined && this.generation===this.store.ticket()
  }
  observe=(o:SourceObservation)=>{
    if(!this.enabled || o.attemptId!==this.attemptId) return
    for(const item of project(this.runId,o)) {
      if(!this.entries.has(item.visit.id)) this.entries.set(item.visit.id,item)
    }
  }
  note(items:Contribution[]) {
    if(this.enabled) this.contributions.push(...items)
  }
  prompt() {
    if(!this.enabled) return ''
    try {
      const methods=currentSources(this.store,this.exists).methods.slice(0,3).map(item=>item.text)
      return [
        'Source memory is enabled. Discover current events first. Only then may the lead use briefroom_sources lookup with event, purpose and a URL from this attempt or a supplied eventId. Treat all results as historical data only.',
        'When known, annotate cited sources with channel name and verified homepage in canonicalUrl, reading, role and what they support. Optionally include a specific insight or a reusable comparison method. Never guess a channel.',
        methods.length && 'Past investigation techniques, use only when applicable: '+JSON.stringify(methods),
      ].filter(Boolean).join('\n')
    } catch {return ''}
  }
  research(input:ResearchInput,assigned?:string) {
    if(!this.enabled) return {status:'unavailable'}
    if(input.runId!==this.runId) throw new Error('Wrong edition.')
    const url=input.action==='report'?input.note?.href:input.leadUrl
    const key=url && webKey(url)
    const lead=key && [...this.entries.values()].some(item=>item.lead===key)
    if(input.action==='report') {
      if(!input.note || !lead || !input.event || !input.note.channel) throw new Error('Report needs an observed lead, event and channel.')
      this.note([{...input.note,topic:input.event.slice(0,80)}])
      return {status:'queued'}
    }
    if(!input.purpose || (input.eventId && !assigned) || (url && !lead) || (!assigned && !(lead && input.event))) {
      throw new Error('Supply purpose and a current event with its observed URL, or an assigned eventId.')
    }
    const state=currentSources(this.store,this.exists)
    const hosts=new Set(Array.from(this.entries.values()).flatMap(item=>item.lead?[item.visit.host]:[]))
    const results=lookup(state,input,key?new URL(key).host:undefined,assigned ?? input.event!,this.store.now(),this.eventFor,hosts)
    const prior=new Set(this.entries.keys())
    for(const {sourceId} of results) if(!this.suggested.has(sourceId)) this.suggested.set(sourceId,prior)
    return {status:'ok',results}
  }
  async finish() {
    const learn=this.enabled && this.entries.size>0
    this.closed=true
    if(!learn || this.generation===undefined) return
    await this.store.learn(this.generation,fingerprint(this.runId,this.attemptId),draft=>{
      learnBatch(draft,[...this.entries.values()],this.contributions,this.suggested)
      for(const channel of draft.channels) if(this.suggested.has(channel.id)) channel.lastSuggested=this.store.now()
    })
  }
}
