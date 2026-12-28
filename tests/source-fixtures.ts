import { SourceStore,type SourceState,type SourceTable } from '../src/host/source-store.ts'
import type { SourceObservation } from '../src/host/source-observations.ts'

export const clock=Date.UTC(2026,10,12)
export function sample(fields:Partial<SourceObservation>={}):SourceObservation {
  return {attemptId:'attempt',activationId:'act',sessionId:'s',callSeq:1,at:clock,
    tool:'web_fetch',url:'https://news.example/post',outcome:'success',statusCode:200,...fields}
}

export class FixtureTable implements SourceTable {
  value?:SourceState
  fail=false
  now=clock
  get(){return this.value}
  async put(_key:string,state:SourceState){
    if(this.fail) throw new Error('disk')
    this.value=structuredClone(state)
  }
  async update(key:string,change:(current:SourceState)=>SourceState) {
    const next=change(this.value!)
    await this.put(key,next)
    return next
  }
  async open(){
    const store=new SourceStore(this,()=>this.now)
    await store.init()
    return store
  }
}
