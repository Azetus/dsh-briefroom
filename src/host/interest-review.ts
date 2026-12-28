import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { SettingsFields } from '../settings.ts'
import type { Published } from '../shared.ts'
import { containsScope,sameTopic } from '../topics.ts'
import { assignedTo,canonical,excluded,plain,supportsInterest,type Catalog,type Evidence,type Learning } from './interests.ts'
import type { SourceObservation } from './source-observations.ts'

const id=z.string().min(1).max(200)
const version=z.number().int().positive()
export const changeSchema=z.strictObject({
  action:z.enum(['create','confirm','revise','weaken']),
  topic:plain(64).optional().describe('Plain reading angle. Required for create or revise only.'),
  id:id.optional(),version:version.optional(),
  evidence:z.array(id).min(1).max(16).describe('New evidence IDs from review purpose learn.'),
  mergeId:id.optional().describe('On revise only: another reviewed interest to fold into this one.'),
  mergeVersion:version.optional(),
})
export type Change=z.infer<typeof changeSchema>
export type ReviewContext={data:Learning;stories:Catalog;blocked:string[]}
const key=(id:string,version:number)=>JSON.stringify([id,version])

export function fits(fields:SettingsFields,blocked:string[],label:string,title='') {
  const text=canonical(label+' '+title)
  return !excluded(blocked,text) && (fields.scope!=='only' ||
    ((!fields.topics.length || fields.topics.some(t=>sameTopic(canonical(label),canonical(t)))) &&
     (!fields.regions.length || fields.regions.some(r=>containsScope(text,canonical(r),'regions')))))
}

// Lifetime: one attempted edition. Keep only references actually shown to
// this lead. The editor may skip learning altogether, including on retries.
export class InterestReview {
  private discovered=false
  private readonly seen=new Set<string>()
  private readonly known=new Set<string>()
  private batch?:Change[]
  private readonly leads=new Set<string>()
  private suggested=false
  private initial?:{signals:Set<string>;items:Set<string>;saved:Set<string>}
  readonly version:number
  readonly attemptId:string
  constructor(attemptId:string,version:number) {
    this.attemptId=attemptId
    this.version=version
  }
  // Use identities rather than timestamps. An answer can finish in the same
  // millisecond as the edition starts. Never keep an old copy of private text.
  capture(data:Learning,saved:string[]) {
    this.initial={signals:new Set(data.signals.map(s=>s.id)),items:new Set(data.items.map(i=>key(i.id,i.version))),
      saved:new Set(saved)}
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
  get ready() {return this.discovered}
  get pending() {return !!this.batch || this.suggested}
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
  read({data,stories,blocked}:ReviewContext,offset:number,fields:SettingsFields,tracked:string[]) {
    data=this.visible(data)
    const used=assignedTo(data)
    const visible=(s:Evidence)=>{
      const entry=stories.get(s.storyId)!
      return !s.corrected && !excluded(blocked,s.topic+' '+(s.observation ?? '')) &&
        fits(fields,blocked,entry.story.topic,entry.story.title)
    }
    const allowed=new Set(data.signals.filter(visible).map(s=>s.id))
    const interests=data.items.filter(i=>!i.corrected && !excluded(blocked,i.topic) &&
      !i.archive?.topics.some(t=>excluded(blocked,t)) && !excluded(blocked,i.archive?.angle ?? '') &&
      [...i.refs,...i.against].every(ref=>allowed.has(ref)))
    const index=new Set(interests.map(i=>i.id))
    const rows=data.signals.filter(s=>allowed.has(s.id) && (!used.has(s.id) || index.has(used.get(s.id)!)))
      .reverse().sort((a,b)=>Number(used.has(a.id))-Number(used.has(b.id)))
    const page=rows.slice(offset,offset+32)
    const rowsOnPage=page.map(s=>{
      const {eventId,changeId,changeIds}=stories.get(s.storyId)!.story
      const linked=used.get(s.id)
      if(!linked) this.seen.add(s.id)
      return {id:s.id,issue:s.issueId,kind:s.kind,topic:s.topic,at:s.at,
        ...(eventId && {event:eventId}),...(linked && {interest:linked}),
        ...(s.origin && {origin:s.origin}),...(s.observation && {angle:s.observation}),
        context:changeId || changeIds?.length || (eventId && tracked.includes(eventId))?'tracked':s.context ?? 'unknown'}
    })
    const evidence=rowsOnPage.filter(s=>!s.interest)
    const history=rowsOnPage.filter(s=>s.interest)
    return {status:'ok',evidence,history,
      guidance:evidence.length?'Only new evidence IDs may be reported. History is read-only. Skip reporting if evidence is weak or irrelevant.'
        :'No new evidence. Skip reporting. History cannot reconfirm an interest.',
      interests:interests.map(({id,topic,version,against})=>{
      this.known.add(key(id,version))
      return {id,topic,version,contested:!!against.length}
    }),...(rows.length>offset+page.length && {nextOffset:offset+page.length})}
  }
  queue(context:ReviewContext,changes:Change[]) {
    if(this.batch && !isDeepStrictEqual(changes,this.batch)) throw new Error('Submit one batch per edition.')
    this.apply(context,changes)
    this.batch=structuredClone(changes)
    return {status:'queued',count:changes.length}
  }
  // Repeat the checks against fresh state after successful publication.
  // All mutations are confined to the projected copy until the whole batch passes.
  apply({data,blocked,stories}:ReviewContext,changes=this.batch) {
    if(!changes?.length) return
    const evidence=new Map(data.signals.map(s=>[s.id,s]))
    const touched=new Set<string>()
    const matches=(id:string|undefined,version:number|undefined)=>{
      const item=data.items.find(i=>i.id===id)
      if(!item || item.corrected || !version || version!==item.version || !this.known.has(key(item.id,version)) ||
        touched.has(item.id) || [...item.refs,...item.against].some(ref=>evidence.get(ref)?.corrected)) {
        throw new Error('Review the current interest first. Corrected or stale entries cannot be edited.')
      }
      touched.add(item.id)
      return item
    }
    for(const c of changes) {
      const creating=c.action==='create',renaming=c.action==='revise'
      if((creating && (c.id || c.version)) || !!c.topic!==(creating || renaming) ||
        (!!c.mergeId!==!!c.mergeVersion) || (c.mergeId && !renaming)) throw new Error('Check topic, action, ID and version.')
      const item=creating ? undefined : matches(c.id,c.version)
      const merge=c.mergeId ? matches(c.mergeId,c.mergeVersion) : undefined
      if(c.topic && (excluded(blocked,c.topic) ||
        data.items.some(i=>i!==item && i!==merge && canonical(i.topic)===canonical(c.topic!)) ||
        data.signals.some(s=>s.corrected && canonical(s.topic)===canonical(c.topic!)))) {
        throw new Error('Duplicate or unavailable interest. Compare the existing catalog.')
      }
      const refs=[...new Set(c.evidence)]
      const fresh=refs.map(ref=>{
        const s=evidence.get(ref)
        if(!s || !this.seen.has(ref) || s.corrected || data.items.some(i=>i.refs.includes(ref)||i.against.includes(ref))) {
          throw new Error('Use unassigned IDs from evidence once only. Never report history. Skip reporting without new evidence.')
        }
        return s
      })
      if(c.action!=='weaken' && fresh.some(s=>s.kind==='skip')) throw new Error('Skips cannot support an interest.')
      if(!item) {
        if(data.items.length>=60) throw new Error('Interest capacity reached.')
        data.items.push({id:randomUUID(),topic:c.topic!,version:1,refs,against:[],
          stage:supportsInterest(fresh,stories)?'short':'observation'})
      } else {
        if(merge) {
          item.refs.push(...merge.refs)
          item.against.push(...merge.against)
          data.items=data.items.filter(i=>i!==merge)
        }
        if(c.topic) item.topic=c.topic
        if(c.action==='weaken') item.against.push(...refs)
        else item.refs.push(...refs)
        item.version++
      }
    }
    return data
  }
}
