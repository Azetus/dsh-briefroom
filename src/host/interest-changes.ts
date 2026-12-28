import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { activeEvidence,assignedTo,canonical,excluded,focus,supportsInterest,
  type Catalog,type Evidence,type Inference,type Learning } from './interests.ts'

const id=z.string().min(1).max(200)
const version=z.number().int().positive()
export const changeSchema=z.strictObject({
  action:z.enum(['create','confirm','revise','weaken','promote','demote','remove','merge']),
  topic:focus.optional().describe('Plain reading angle. Required for create or revise only.'),
  id:id.optional(),version:version.optional(),
  evidence:z.array(id).max(16).optional().describe('Fresh evidence IDs. Required for new support or a broader scope.'),
  mergeId:id.optional().describe('On merge or revise: another reviewed interest to fold into this one.'),
  mergeVersion:version.optional(),
})
export const reportSchema=z.strictObject({
  changes:z.array(changeSchema).max(8),
  reviewed:z.array(id).max(92).optional().describe('IDs explicitly reviewed without changes. Omit deferred rows.'),
}).refine(v=>v.changes.length || v.reviewed?.length,'Return changes or acknowledge reviewed IDs.')
export type Change=z.infer<typeof changeSchema>
export type Report=z.infer<typeof reportSchema>
export type ReviewContext={data:Learning;stories:Catalog;blocked:string[];now:number}
export interface Offered {
  known:Map<string,number>
  fresh:Set<string>
  linked:Map<string,string>
}

// Apply twice to a private copy, first for admission and then against current
// storage after publication. No mutation is durable until the entire batch passes.
export function applyChanges({data,stories,blocked,now}:ReviewContext,offered:Offered,batch:Report) {
  const evidence=new Map(data.signals.map(s=>[s.id,s]))
  const owners=assignedTo(data)
  const touched=new Set<string>()
  const consumed=new Set<string>()
  const matches=(id:string|undefined,version:number|undefined)=>{
    const item=data.items.find(i=>i.id===id)
    if(!item || item.corrected || !version || version!==item.version || offered.known.get(item.id)!==version ||
       touched.has(item.id) || [...item.refs,...item.against].some(ref=>evidence.get(ref)?.corrected)) {
      throw new Error('Review the current interest first. Corrected or stale entries cannot be edited.')
    }
    touched.add(item.id)
    return item
  }
  const take=(ref:string,targets:Inference[])=>{
    const row=evidence.get(ref)
    const owner=owners.get(ref)
    // A question can create its own short interest before first review.
    // It can inform that item's review once, never become a second reference.
    const permitted=owner ? offered.linked.get(ref)===owner && targets.some(i=>i.id===owner) : offered.fresh.has(ref)
    if(!row || row.corrected || row.reviewedAt!==undefined || consumed.has(ref) || !permitted) {
      throw new Error('Use unassigned evidence once or a pending linked observation on its own interest. Never reuse history.')
    }
    consumed.add(ref)
    return row
  }
  const mark=(row:Evidence)=>{row.reviewedAt=now}
  const supports=(s:Evidence)=>activeEvidence(s) || (s.kind==='more' && !s.context && !s.id.startsWith('legacy-'))
  const acknowledge=(item:Inference)=>{
    item.reviewedAt=now
    item.version++
  }
  const remove=(item:Inference)=>{
    const ids=new Set([...item.refs,...item.against])
    data.signals=data.signals.filter(s=>!ids.has(s.id))
    data.items=data.items.filter(i=>i!==item)
  }
  for(const c of batch.changes){
    const creating=c.action==='create',renaming=c.action==='revise'
    const reduction=c.action==='demote' || c.action==='remove'
    if((creating && (c.id || c.version)) || !!c.topic!==(creating || renaming) ||
       !!c.mergeId!==!!c.mergeVersion || (c.mergeId && !renaming && c.action!=='merge') ||
       (c.action==='merge' && !c.mergeId)) throw new Error('Check topic, action, ID and version.')
    const item=creating ? undefined : matches(c.id,c.version)
    const merge=c.mergeId ? matches(c.mergeId,c.mergeVersion) : undefined
    if(c.topic && (excluded(blocked,c.topic) ||
      data.items.some(i=>i!==item && i!==merge && canonical(i.topic)===canonical(c.topic!)) ||
      data.signals.some(s=>s.corrected && canonical(s.topic)===canonical(c.topic!)))) {
      throw new Error('Duplicate or unavailable interest. Compare the existing catalog.')
    }
    const targets=item ? (merge?[item,merge]:[item]) : []
    const rows=[...new Set(c.evidence)].map(ref=>take(ref,targets))
    if(!reduction && c.action!=='merge' && !rows.length) throw new Error('New evidence required.')
    if(!creating && !reduction && c.action!=='weaken' && rows.some(s=>!supports(s))){
      throw new Error('Weak feedback cannot renew or expand an interest.')
    }
    const fresh=rows.filter(s=>!owners.has(s.id))
    const refs=fresh.map(s=>s.id)
    if(c.action!=='weaken' && !reduction && rows.some(s=>s.kind==='skip')) throw new Error('Skips cannot support an interest.')
    if(c.action==='weaken' && rows.length!==fresh.length) throw new Error('Counterevidence must be unassigned.')
    if(!item){
      if(data.items.length>=60) throw new Error('Interest capacity reached.')
      data.items.push({id:randomUUID(),topic:c.topic!,version:1,refs,against:[],reviewedAt:now,
        stage:supportsInterest(fresh,stories)?'short':'observation'})
    } else if(c.action==='remove'){
      remove(item)
    } else {
      if(merge){
        item.refs.push(...merge.refs)
        item.against.push(...merge.against)
        for(const row of data.signals) if(row.related===merge.id) row.related=item.id
        if(merge.archive){
          const summary=item.archive && item.archive.at>merge.archive.at ? item.archive : merge.archive
          item.archive={...summary,topics:[...new Set([...merge.archive.topics,...(item.archive?.topics ?? [])])].slice(0,16),
            exclusions:[...new Set([...(merge.archive.exclusions ?? []),...(item.archive?.exclusions ?? [])])].slice(0,50)}
        }
        data.items=data.items.filter(i=>i!==merge)
      }
      if(c.action==='demote'){
        item.stage=item.stage==='long'?'short':'observation'
        delete item.migratedUntil
      } else if(c.action==='weaken'){
        item.against.push(...refs)
      } else {
        if(c.topic) item.topic=c.topic
        const support=item.refs.flatMap(ref=>evidence.get(ref) ?? [])
        if(c.action==='promote'){
          const prior=support.filter(s=>!rows.includes(s))
          if(item.stage!=='short' || item.against.length || !rows.some(supports) || !prior.some(supports)) {
            throw new Error('Promote only an existing short interest with fresh corroboration.')
          }
          item.stage='long'
        }
        if(item.stage==='observation' && supportsInterest([...support,...fresh],stories)) item.stage='short'
        item.refs.push(...refs)
      }
      acknowledge(item)
    }
    for(const row of rows) {
      mark(row)
      if(!reduction) delete row.related
    }
  }
  for(const ref of new Set(batch.reviewed)){
    if(touched.has(ref) || consumed.has(ref)) continue
    if(offered.known.has(ref)){
      acknowledge(matches(ref,offered.known.get(ref)))
    } else {
      const linked=offered.linked.get(ref)
      if(linked && touched.has(linked) && owners.get(ref)===linked) {
        const row=evidence.get(ref)
        if(row) mark(row)
        continue
      }
      const owner=linked && data.items.find(i=>i.id===linked)
      if(owner && !touched.has(owner.id) && offered.known.get(owner.id)!==owner.version) throw new Error('Stale observation.')
      mark(take(ref,owner?[owner]:[]))
    }
  }
}
