import { randomUUID } from 'node:crypto'
import type { EditionEnvironment,Published } from '../shared.ts'
import type { SettingsFields } from '../settings.ts'
import type { LibraryService,ReviewerRecord } from './library.ts'
import type { ReviewRunner } from './memory-session.ts'
import type { InterestReview } from './interest-review.ts'
import type { PersonalizationInput } from './personalization.ts'
import { reviewGuidance,reviewPrefix,reviewPromptText,reviewTitle } from './review-prompt.ts'

interface Trigger {issueId:string; fields:SettingsFields; environment:EditionEnvironment}
interface Task {
  requestId:string
  sessionId?:string
  scope:SettingsFields[]
  stop:AbortController
  review?:InterestReview
  claimed:boolean
  revision:number
  read?:number
  steering?:boolean
  ended:boolean
  saved?:number
}
const sameModel=(a:EditionEnvironment,b:EditionEnvironment)=>
  a.provider===b.provider && a.model===b.model && a.effort===b.effort
const waiting=(state?:ReviewerRecord)=>state?.status==='waiting' || state?.status==='running'

// One independent root per binding. The edition has already committed when
// this service is notified. It never waits for a memory turn or its final note.
export class MemoryManager {
  private readonly library:LibraryService
  private readonly runner:ReviewRunner
  private readonly locale:()=>string
  private readonly tracked:()=>string[]
  private readonly pending=new Map<string,Trigger>()
  private readonly notified=new Set<string>()
  private readonly off: (()=>void)[]
  private active?:Task
  private work?:Promise<void>
  private closed=false
  constructor(library:LibraryService,runner:ReviewRunner,locale:()=>string,tracked:()=>string[]) {
    this.library=library
    this.runner=runner
    this.locale=locale
    this.tracked=tracked
    this.off=[
      library.onMemoryChange((action,enabled)=>{
        if(action==='clear' || !enabled) this.stop()
        else if(this.active) this.active.revision++
      }),
      runner.onDetached(id=>{
        if(this.active?.sessionId===id) this.stop()
        if(library.reviewer()?.sessionId!==id) return
        void library.updateReviewer(state=>state?.sessionId===id ?
          {status:'stopped',lastReviewedAt:state.lastReviewedAt} : state).catch(()=>{})
      }),
    ]
  }

  async restore() {
    const prior=this.library.reviewer()
    if(!prior) return
    // A cold inbox can survive several restarts before its owner opens it.
    if(prior.sessionId && prior.requestId?.startsWith(reviewPrefix)) this.runner.retire?.(prior.sessionId,prior.requestId)
    const receipt=this.library.lastReview()
    const invalid=prior.sessionId && await this.runner.sessionAvailable?.(prior.sessionId,prior.provider)===false
    await this.library.updateReviewer(state=>{
      if(!state) return
      if(invalid && state.sessionId===prior.sessionId) {
        return {status:'stopped',lastReviewedAt:state.lastReviewedAt}
      }
      if(!waiting(state)) return state
      // No automatic re-prompt. The worker may have committed just before
      // shutdown, even if DSH never appended an assistant reply.
      if(receipt && receipt.requestId===state.requestId) return {...state,status:'idle',lastReviewedAt:receipt.at}
      return {...state,status:'stopped'}
    })
  }

  published(issue:Published,fields:SettingsFields) {
    if(this.closed || !issue.environment || this.library.ticket()===undefined) return
    // Newsroom already deduplicates persisted editions, including on restart.
    if(this.library.reviewer()?.issueId===issue.runId || this.notified.has(issue.runId)) return
    this.notified.add(issue.runId)
    if(this.notified.size>300) this.notified.delete(this.notified.values().next().value!)
    this.pending.set(issue.runId,{issueId:issue.runId,environment:issue.environment,fields})
    this.pump()
  }
  private pump() {
    if(this.work || !this.pending.size || this.closed) return
    this.work=this.next().catch(()=>{}).finally(()=>{
      this.work=undefined
      this.pump()
    })
  }
  private async next() {
    const {environment,issueId}=this.pending.values().next().value!
    const scope:SettingsFields[]=[]
    const collect=()=>{
      for(const [id,t] of this.pending) {
        if(!sameModel(t.environment,environment)) continue
        this.pending.delete(id)
        scope.push(t.fields)
      }
    }
    collect()
    const requestId=reviewPrefix+randomUUID()
    if(!this.due(requestId,scope)) return
    const stop=new AbortController()
    const task:Task={requestId,scope,stop,claimed:false,revision:0,ended:false}
    this.active=task
    let status:ReviewerRecord['status']='failed'
    let timer:ReturnType<typeof setTimeout>|undefined
    try {
      const initial=await this.library.updateReviewer(state=>{
        stop.signal.throwIfAborted()
        return {...state,requestId,issueId,status:'waiting'}
      })
      const reuse=!initial?.replaceNext && initial?.provider===environment.provider ? initial.sessionId : undefined
      task.sessionId=reuse
      const sessionId=await this.runner.ensure(reuse,reviewTitle(this.locale()),stop.signal,environment.provider)
      task.sessionId=sessionId
      await this.library.updateReviewer(state=>{
        stop.signal.throwIfAborted()
        if(state?.requestId!==requestId) throw new Error('Stale review.')
        return {...state,sessionId,provider:environment.provider,
          replaceNext:initial?.replaceNext ? false : state.replaceNext}
      })
      stop.signal.throwIfAborted()
      const result=await this.runner.run({
        sessionId,requestId,environment,signal:stop.signal,
        prompt:()=>{
          stop.signal.throwIfAborted()
          // While waiting for an occupied session, absorb later issues with
          // the same model. Once the request starts the batch is frozen.
          collect()
          task.review=this.due(requestId,scope)
          return task.review ? reviewPromptText(requestId,this.locale()) : undefined
        },
        claimed:()=>{
          task.claimed=true
          // User activity may occupy this root before dispatch. Start the
          // exception deadline only after DSH actually takes our request.
          timer=setTimeout(()=>stop.abort(),15*60_000)
          void this.library.updateReviewer(state=>state?.requestId===requestId ?
            {...state,status:'running'} : state).catch(()=>{})
        },
        interrupted:pending=>{task.steering=pending;task.revision++},
        ended:()=>{task.ended=true},
      })
      status=result==='completed' ? (task.saved!==undefined || !task.review ? 'idle' : 'failed') : result
    } catch {
      // A failed or aborted reservation never overrides a saved issue.
      status=stop.signal.aborted ? 'stopped' : 'failed'
    } finally {
      clearTimeout(timer)
      task.ended=true
      this.active=undefined
      await this.library.updateReviewer(state=>state?.requestId===requestId ?
        {...state,status,lastReviewedAt:task.saved ?? state.lastReviewedAt} : state)
    }
  }
  private due(requestId:string,scope:SettingsFields[]) {
    const review=this.library.beginReview(requestId,true)
    if(!review) return
    const pending=this.library.notice(review,scope)
    if(pending.observations || pending.interests) return review
  }

  execute(sessionId:string,input:PersonalizationInput,signal:AbortSignal) {
    const task=this.active
    if(!task || task.sessionId!==sessionId || task.requestId!==input.runId || !task.review ||
        !task.claimed || task.ended || task.stop.signal.aborted) throw new Error('No active memory review in this turn.')
    const review=task.review
    const version=this.library.ticket()
    signal.throwIfAborted()
    if(version===undefined) throw new Error('Personalization disabled.')
    if(task.steering) throw new Error('Wait for the reader’s new instruction, then refresh the review.')
    if(task.saved!==undefined) return {status:'already_saved',at:task.saved}
    if(input.action==='review' && input.purpose!=='suggest') {
      if(task.read!==task.revision || version!==review.version) review.refresh(version)
      const page=this.library.review(review,input.offset ?? 0,task.scope,this.tracked())
      task.read=task.revision
      return {...page,guidance:reviewGuidance}
    }
    if(input.action!=='report') throw new Error('Use review with purpose learn before reporting.')
    const revision=task.revision
    const verify=()=>{
      signal.throwIfAborted()
      task.stop.signal.throwIfAborted()
      if(this.active!==task || task.ended || task.read!==revision || task.revision!==revision ||
          this.library.ticket()!==review.version) throw new Error('Refresh this review before reporting changes.')
    }
    return this.library.saveReview(review,task.scope,{changes:input.changes ?? [],reviewed:input.reviewed},verify)
      .then(receipt=>{task.saved=receipt.at;return receipt})
  }

  private stop() {
    this.pending.clear()
    this.active?.stop.abort()
  }
  async close() {
    this.closed=true
    this.off.forEach(off=>off())
    this.stop()
    await this.work
  }
}
