import type { SourceObservation } from './source-observations.ts'
import type { Contribution } from './source-notes.ts'
import { learnBatch } from './source-learning.ts'
import { fingerprint,project,type Captured,type SourceStore } from './source-store.ts'

// Never reuse evidence across attempts, even if a retry reuses the session.
export class SourceAttempt {
  private readonly store:SourceStore
  private readonly runId:string
  readonly attemptId:string
  private readonly generation?:number
  private readonly entries=new Map<string,Captured>()
  private readonly contributions:Contribution[]=[]
  private readonly suggested=new Set<string>()
  private closed=false
  constructor(store:SourceStore,runId:string,attemptId:string) {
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
  async finish() {
    const learn=this.enabled && this.entries.size>0
    this.closed=true
    if(!learn || this.generation===undefined) return
    await this.store.learn(this.generation,fingerprint(this.runId,this.attemptId),draft=>{
      learnBatch(draft,[...this.entries.values()],this.contributions,this.suggested)
    })
  }
}
