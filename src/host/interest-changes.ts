import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { supports,assignedTo,canonical,combineArchive,excluded,focus,openCounters,supportsInterest,
  type Catalog,type Evidence,type Inference,type Learning } from './interests.ts'

const id=z.string().min(1).max(200)
const version=z.number().int().positive()
export const changeSchema=z.strictObject({
  action:z.enum(['create','confirm','revise','reword','weaken','resolve','promote','demote','remove','merge']),
  topic:focus.optional().describe('Reading angle for create, revise or reword. Optional on merge for a shared description supported by both interests.'),
  id:id.optional(),version:version.optional(),
  evidence:z.array(id).max(16).optional().describe('Fresh evidence IDs. Required for new support or a broader scope.'),
  mergeId:id.optional().describe('On merge, reword or revise: another reviewed interest to fold into this one. Keep the higher stage as id.'),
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

const stageRank={observation:0,short:1,long:2}

function mergeInterests(data:Learning,item:Inference,other:Inference,evidence:Map<string,Evidence>) {
  if(stageRank[item.stage ?? 'observation']<stageRank[other.stage ?? 'observation']) {
    throw new Error('Keep the higher stage as id and use the lower stage as mergeId.')
  }
  // Transferred observations explain the common angle. Only evidence of
  // the same stage can carry its existing support date into the merged item.
  const lower=item.stage!==other.stage
  if(lower) for(const id of other.refs) evidence.get(id)!.historyOnly=true
  item.refs=[...new Set([...item.refs,...other.refs])]
  item.against=[...new Set([...item.against,...other.against])]
  for(const row of data.signals) if(row.related===other.id) row.related=item.id
  if(other.archive){
    item.archive=combineArchive(item.archive,{...other.archive,...(lower && {historyOnly:true})})
  }
  data.items=data.items.filter(i=>i!==other)
}

// The library supplies an isolated copy inside its serialized write. Retain
// object identities so the receipt can account for pruning in that same write.
export function applyChanges({data,stories,blocked,now}:ReviewContext,offered:Offered,batch:Report) {
  const evidence=new Map(data.signals.map(s=>[s.id,s]))
  const owners=assignedTo(data)
  const touched=new Set<string>()
  const consumed=new Set<string>()
  const changes:{action:Change['action'];item:Inference;original?:string;merged?:string}[]=[]
  const reviewed:(Inference|Evidence)[]=[]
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
    const creating=c.action==='create',renaming=c.action==='revise' || c.action==='reword'
    const organizing=c.action==='merge' || c.action==='reword'
    const reduction=c.action==='demote' || c.action==='remove'
    if(c.action==='merge' && !c.mergeId) throw new Error('Supply mergeId and mergeVersion for the second interest.')
    if(!!c.mergeId!==!!c.mergeVersion || (c.mergeId && !renaming && c.action!=='merge')) {
      throw new Error('Use mergeId and mergeVersion together on merge, reword or revise.')
    }
    if(creating && (c.id || c.version)) throw new Error('Create does not take an existing ID or version.')
    if(c.action!=='merge' && !!c.topic!==(creating || renaming)) {
      throw new Error('Supply topic for create, revise or reword. Only merge allows an optional topic.')
    }
    let item=creating ? undefined : matches(c.id,c.version)
    const original=item?.topic
    const merge=c.mergeId ? matches(c.mergeId,c.mergeVersion) : undefined
    if(c.topic && (excluded(blocked,c.topic) ||
      data.items.some(i=>i!==item && i!==merge && canonical(i.topic)===canonical(c.topic!)) ||
      data.signals.some(s=>s.corrected && canonical(s.topic)===canonical(c.topic!)))) {
      throw new Error('Duplicate or unavailable interest. Compare the existing catalog.')
    }
    const targets=item ? (merge?[item,merge]:[item]) : []
    if(organizing && c.evidence?.length) throw new Error('Omit evidence when organizing interests. Use revise for new support.')
    const rows=[...new Set(c.evidence)].map(ref=>take(ref,targets))
    if(!reduction && !organizing && !rows.length) throw new Error('New evidence required.')
    if(item && merge && item.stage!==merge.stage && rows.some(s=>owners.get(s.id)===merge.id)){
      throw new Error('Lower-stage history cannot renew the retained interest.')
    }
    if(!creating && !reduction && c.action!=='weaken' && rows.some(s=>!supports(s))){
      throw new Error('Weak feedback cannot renew or expand an interest.')
    }
    const fresh=rows.filter(s=>!owners.has(s.id))
    const refs=fresh.map(s=>s.id)
    if(c.action!=='weaken' && !reduction && rows.some(s=>s.kind==='skip')) throw new Error('Skips cannot support an interest.')
    if(c.action==='weaken' && rows.length!==fresh.length) throw new Error('Counterevidence must be unassigned.')
    if(!item){
      if(data.items.length>=60) throw new Error('Interest capacity reached.')
      item={id:randomUUID(),topic:c.topic!,version:1,refs,against:[],reviewedAt:now,
        stage:supportsInterest(fresh,stories)?'short':'observation'}
      data.items.push(item)
    } else if(c.action==='remove'){
      remove(item)
    } else {
      if(merge) mergeInterests(data,item,merge,evidence)
      if(c.topic) item.topic=c.topic
      if(c.action==='demote'){
        item.stage=item.stage==='long'?'short':'observation'
        delete item.migratedUntil
      } else if(c.action==='weaken'){
        item.against.push(...refs)
      } else if(!organizing) {
        const support=item.refs.flatMap(ref=>evidence.get(ref) ?? [])
        const counters=openCounters(item,evidence)
        if(c.action==='resolve'){
          const latest=Math.max(...counters.map(s=>s.at))
          if(!counters.length || !fresh.some(s=>s.at>latest)) {
            throw new Error('Resolving active counterevidence requires later, unassigned support.')
          }
          for(const row of counters) row.resolved=true
        }
        if(c.action==='promote'){
          const prior=support.filter(s=>!rows.includes(s))
          if(item.stage!=='short' || counters.length || !rows.some(supports) || !prior.some(supports)) {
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
      if(row.kind==='more' && row.context==='suggestions_seen' && item.refs.includes(row.id)) row.acceptedExpansion=true
      mark(row)
      if(!reduction) delete row.related
    }
    changes.push({action:c.action,item,...(original && {original}),...(merge && {merged:merge.topic})})
  }
  for(const ref of new Set(batch.reviewed)){
    if(touched.has(ref) || consumed.has(ref)) continue
    if(offered.known.has(ref)){
      const item=matches(ref,offered.known.get(ref))
      acknowledge(item)
      reviewed.push(item)
    } else {
      const linked=offered.linked.get(ref)
      if(linked && touched.has(linked) && owners.get(ref)===linked) {
        const row=evidence.get(ref)
        if(!row || row.corrected || row.reviewedAt!==undefined) throw new Error('Stale observation.')
        mark(row)
        reviewed.push(row)
        continue
      }
      const owner=linked && data.items.find(i=>i.id===linked)
      if(owner && !touched.has(owner.id) && offered.known.get(owner.id)!==owner.version) throw new Error('Stale observation.')
      const row=take(ref,owner?[owner]:[])
      mark(row)
      reviewed.push(row)
    }
  }
  return {changes,reviewed}
}
