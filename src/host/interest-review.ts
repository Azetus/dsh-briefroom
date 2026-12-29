import { createHash } from 'node:crypto'
import type { SettingsFields } from '../settings.ts'
import type { Published } from '../shared.ts'
import { containsScope,sameTopic } from '../topics.ts'
import { angle,assignedTo,canonical,day,excluded,focus,lastSupport,openCounters,suppressedArchive,type Evidence,type Learning } from './interests.ts'
import type { SourceObservation } from './source-observations.ts'
import { applyChanges,reportSchema,type Offered,type Report,type ReviewContext } from './interest-changes.ts'
export { changeSchema,type Change } from './interest-changes.ts'

const key=(id:string,version:number)=>JSON.stringify([id,version])
const digest=(topic:string)=>createHash('sha256').update(canonical(topic)).digest('hex')

// Scope constrains an editor's hints. The independent review covers the
// reader's whole library, subject to exclusions and the batch cutoff.
export function fits(fields:SettingsFields,blocked:string[],label:string,title=''):boolean {
  const text=canonical(label+' '+title)
  return !excluded(blocked,text) && (fields.scope!=='only' ||
    ((!fields.topics.length || fields.topics.some(t=>sameTopic(canonical(label),canonical(t)))) &&
     (!fields.regions.length || fields.regions.some(r=>containsScope(text,canonical(r),'regions')))))
}

// Each edition and each independent review have separate visibility cutoffs.
export class InterestReview {
  private discovered=false
  private readonly offeredIds:Offered={known:new Map(),fresh:new Set(),linked:new Map()}
  private readonly originalTopics=new Map<string,string>()
  private readonly leads=new Set<string>()
  private suggested=false
  private initial?:{signals:Set<string>;items:Set<string>;saved:Set<string>;presented:Set<string>}
  private revision:number
  get version(){return this.revision}
  readonly independent:boolean
  readonly attemptId:string
  constructor(attemptId:string,version:number,independent=false) {
    this.independent=independent
    this.attemptId=attemptId
    this.revision=version
  }
  // Use identities rather than timestamps. An answer can finish in the same
  // millisecond as the edition starts. Never keep an old copy of private text.
  capture(data:Learning,saved:string[]) {
    this.initial={signals:new Set(data.signals.map(s=>s.id)),items:new Set(data.items.map(i=>key(i.id,i.version))),
      saved:new Set(saved),presented:new Set(data.exposures?.flatMap(e=>e.presented ?? []))}
    if(this.independent) {
      const owners=assignedTo(data)
      for(const item of data.items) this.originalTopics.set(item.id,digest(item.topic))
      for(const row of data.signals) if(!owners.has(row.id)) this.originalTopics.set(row.id,digest(row.topic))
    }
  }
  includesBookmark(id:string){return this.initial?.saved.has(id) ?? true}
  visible(data:Learning):Learning {
    const initial=this.initial
    if(!initial) return data
    const items=data.items.filter(i=>initial.items.has(key(i.id,i.version)))
    const owned=assignedTo(data)
    const allowed=new Set(items.map(i=>i.id))
    return {items,signals:data.signals.filter(s=>initial.signals.has(s.id) &&
      (!owned.has(s.id) || allowed.has(owned.get(s.id)!)))}
  }
  observe(o:SourceObservation) {
    if(o.attemptId===this.attemptId && o.tool==='web_search' && o.outcome==='success' && o.hits?.length) this.discovered=true
  }
  // The independent reviewer has no discovery role. Refreshing after an
  // explicit correction never moves the original evidence cutoff forward.
  refresh(version:number) {
    if(!this.independent) throw new Error('Only the memory session may refresh a review.')
    this.offeredIds.known.clear()
    this.offeredIds.fresh.clear()
    this.offeredIds.linked.clear()
    this.revision=version
  }
  get ready() {return this.independent || this.discovered}
  get pending() {return this.suggested}
  offered(leads:{eventId:string}[]) {
    this.suggested=true
    for(const lead of leads) this.leads.add(lead.eventId)
  }
  recordExposure(data:Learning,issue:Published) {
    if(!this.suggested) return
    const savedStories=issue.stories.filter(s=>s.eventId && this.leads.has(s.eventId)).map(s=>s.id)
    data.exposures=[...(data.exposures ?? []).filter(e=>e.issueId!==issue.id),
      {issueId:issue.id,at:issue.publishedAt,savedStories}].slice(-300)
  }
  private candidates({data,stories,blocked,now}:ReviewContext) {
    data=this.visible(data)
    const used=assignedTo(data)
    const visible=(s:Evidence)=>{
      const {story}=stories.get(s.storyId)!
      return !s.corrected && focus.safeParse(s.topic).success && !excluded(blocked,s.topic+' '+(s.observation ?? '')) &&
        !excluded(blocked,story.topic+' '+story.title)
    }
    const allowed=new Set(data.signals.filter(visible).map(s=>s.id))
    const interests=data.items.filter(i=>!i.corrected && !excluded(blocked,i.topic) &&
      !suppressedArchive(i,blocked) && focus.safeParse(i.topic).success &&
      (!i.archive || angle.safeParse(i.archive.angle).success) &&
      [...i.refs,...i.against].every(ref=>allowed.has(ref)))
    const index=new Set(interests.map(i=>i.id))
    const rows=data.signals.filter(s=>allowed.has(s.id) && (!s.related || index.has(s.related)) &&
      (!used.has(s.id) || index.has(used.get(s.id)!)))
      .reverse().sort((a,b)=>Number(a.reviewedAt!==undefined)-Number(b.reviewedAt!==undefined))
    const due=interests.filter(i=>i.reviewedAt===undefined ||
      (i.stage!=='observation' && now-i.reviewedAt>=(i.stage==='long'?30*day:day)))
    const pending={observations:rows.filter(s=>s.reviewedAt===undefined).length,interests:due.length}
    return {interests,rows,used,pending,due}
  }
  notice(context:ReviewContext){
    return this.candidates(context).pending
  }
  read(context:ReviewContext,offset:number,tracked:string[]) {
    const {stories,now,blocked}=context
    const {interests,rows,used,pending,due}=this.candidates(context)
    const page=rows.slice(offset,offset+32)
    const presented=this.initial?.presented ?? new Set(context.data.exposures?.flatMap(e=>e.presented ?? []))
    // Compare coverage within this page without sharing or persisting URLs,
    // titles, publisher names or stable source fingerprints.
    const articles=new Map<string,string>()
    const labels=new Map<string,string>()
    const group=(keys:Map<string,string>,value:string)=>{
      if(!keys.has(value)) keys.set(value,String(keys.size+1))
      return keys.get(value)!
    }
    const all=new Map(context.data.signals.map(s=>[s.id,s]))
    const rowsOnPage=page.map(s=>{
      const {eventId,changeId,changeIds,title,sources}=stories.get(s.storyId)!.story
      const links=sources.flatMap(v=>!v.restricted && v.href?[v.href.split('#')[0]]:[])
      const linked=used.get(s.id)
      const fresh=s.reviewedAt===undefined
      if(fresh){
        if(linked) this.offeredIds.linked.set(s.id,linked)
        else this.offeredIds.fresh.add(s.id)
      }
      return {id:s.id,issue:s.issueId,kind:s.kind,topic:s.topic,at:s.at,
        headlineGroup:group(labels,canonical(title)),articleGroups:[...new Set(links)].map(url=>group(articles,url)),
        presentation:presented.has(s.storyId)?'chat_cursor':'unknown',
        ...(eventId && {event:eventId}),...(linked && {interest:linked}),
        ...(s.origin && {origin:s.origin}),...(s.observation && {angle:s.observation}),
        ...(linked && interests.find(i=>i.id===linked)?.against.includes(s.id) && {counter:true}),
        ...(s.resolved && {resolved:true}),
        ...(s.historyOnly && {historyOnly:true}),
        ...(s.kind==='skip' && fresh && {sameStoryInterests:interests.filter(i=>
          i.refs.some(id=>all.get(id)?.storyId===s.storyId)).map(i=>i.id)}),
        ...(fresh && {pending:true}),
        ...(eventId && tracked.includes(eventId) && {eventHasFollows:true}),
        context:changeId || changeIds?.length?'tracked':s.context ?? 'unknown'}
    })
    const evidence=rowsOnPage.filter(s=>!s.interest && s.pending)
    const history=rowsOnPage.filter(s=>s.interest || !s.pending)
    const related=new Set(rowsOnPage.flatMap(s=>s.event ? [s.event] : []))
    const earlierStories=new Set(page.map(s=>s.storyId))
    const coverage=[]
    if(related.size) for(const {issueId,story} of stories.values()){
      if(!story.eventId || !related.has(story.eventId) || earlierStories.has(story.id) ||
        excluded(blocked,story.topic+' '+story.title)) continue
      coverage.push({issue:issueId,event:story.eventId,presentation:presented.has(story.id)?'chat_cursor':'unknown'})
      if(coverage.length===8) break
    }
    return {status:'ok',now,evidence,history,pending,coverage,
      guidance:'Use fresh evidence once. Linked pending history may inform its own interest once. Other history is read-only. Skip reporting when nothing needs attention. Use reviewed for explicit no-change decisions.',
      interests:interests.map(i=>{
        this.offeredIds.known.set(i.id,i.version)
        const at=lastSupport(i,all)
        return {id:i.id,topic:i.topic,version:i.version,stage:i.stage,contested:openCounters(i,all).length>0,
          ...(Number.isFinite(at) && {lastSupportedAt:at}),...(i.reviewedAt!==undefined && {lastReviewedAt:i.reviewedAt}),
          due:due.includes(i),
          ...(i.archive && {earlierAngle:i.archive.angle})}
      }),...(rows.length>offset+page.length && {nextOffset:offset+page.length})}
  }
  applyOnce(context:ReviewContext,report:Report) {
    if(!this.independent) throw new Error('Only the memory session may save an independent review.')
    const batch=reportSchema.parse(report)
    // A refresh must not recreate a corrected or forgotten label using
    // unrelated evidence. This guard lives only for the current request.
    const proposed=new Set(batch.changes.flatMap(c=>c.topic ? [digest(c.topic)] : []))
    if(proposed.size) {
      const current=new Map([...context.data.items,...context.data.signals].map(row=>[row.id,row]))
      for(const [id,topic] of this.originalTopics) {
        const row=current.get(id)
        if(proposed.has(topic) && (!row || row.corrected)) throw new Error('Respect corrected or forgotten interests.')
      }
    }
    // Keep the candidate references from before the write. Acknowledging an
    // interest changes its version but need not process its linked evidence.
    const {rows,due}=this.candidates(context)
    return {rows,due,...applyChanges(context,this.offeredIds,batch)}
  }
}
