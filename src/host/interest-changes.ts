import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { supports,assignedTo,canonical,combineArchive,excluded,focus,openCounters,supportsInterest,
  type Catalog,type Evidence,type Inference,type Learning } from './interests.ts'

const id=z.string().min(1).max(200)
const version=z.number().int().positive()
export const changeSchema=z.strictObject({
  action:z.enum(['create','update','merge','weaken','resolve','remove'])
    .describe('Create, update label/support/stage, merge into the retained interest, add counterevidence, resolve a pause or remove.'),
  topic:focus.optional().describe('Required for create. Optional final angle on update/merge. Editing text alone never renews support.'),
  interestId:id.optional().describe('Existing interestId from this review. Required except for create. Retained on merge.'),
  version:version.optional().describe('Current version of interestId from the same review. Required with interestId.'),
  evidenceIds:z.array(id.describe('An evidenceId from this review.')).min(1).max(16).optional()
    .describe('Fresh evidence. Required for create, promotion, weaken and resolve. Optional new support for update or merge. Omit on removal or demotion.'),
  stage:z.enum(['observation','short','long']).optional()
    .describe('Update only. Target stage, at most one step up with support or down without it. Omit to preserve the current stage.'),
  mergeId:id.optional().describe('Merge only. Other interestId to absorb. Keep the higher stage as interestId.'),
  mergeVersion:version.optional().describe('Merge only. Current version of mergeId from the same review.'),
}).superRefine((change,ctx)=>{
  const {action,topic,interestId,version,evidenceIds,stage,mergeId,mergeVersion}=change
  const invalid=(message:string)=>ctx.addIssue({code:'custom',message})
  if(action==='create' ? !!(interestId || version) : !interestId || !version)
    invalid('Supply interestId and version together except when creating.')
  if(action==='merge' ? !mergeId || !mergeVersion : !!(mergeId || mergeVersion))
    invalid('Only merge needs mergeId and mergeVersion.')
  if(action==='create' && !topic) invalid('Create needs a topic.')
  if(topic && !['create','update','merge'].includes(action)) invalid('Only create, update and merge accept topic.')
  if(stage && action!=='update') invalid('Only update accepts a target stage.')
  if(action==='update' && !topic && !stage && !evidenceIds) invalid('Specify a topic, stage or new support, or use reviewed.')
  if(['create','weaken','resolve'].includes(action) && !evidenceIds) invalid('Supply fresh evidenceIds.')
  if(action==='remove' && evidenceIds) invalid('Omit evidenceIds on removal. Acknowledge assessed rows separately.')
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
  if(stageRank[item.stage]<stageRank[other.stage]) {
    throw new Error('Keep the higher stage as interestId and use the lower stage as mergeId.')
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
    let item=c.action==='create' ? undefined : matches(c.interestId,c.version)
    const original=item?.topic
    const merge=c.mergeId ? matches(c.mergeId,c.mergeVersion) : undefined
    if(c.topic && (excluded(blocked,c.topic) ||
      data.items.some(i=>i!==item && i!==merge && canonical(i.topic)===canonical(c.topic!)) ||
      data.signals.some(s=>s.corrected && canonical(s.topic)===canonical(c.topic!)))) {
      throw new Error('Duplicate or unavailable interest. Compare the existing catalog.')
    }
    const targets=item ? (merge?[item,merge]:[item]) : []
    const rows=[...new Set(c.evidenceIds)].map(ref=>take(ref,targets))
    if(item && merge && item.stage!==merge.stage && rows.some(s=>owners.get(s.id)===merge.id)){
      throw new Error('Lower-stage history cannot renew the retained interest.')
    }
    const fresh=rows.filter(s=>!owners.has(s.id))
    const refs=fresh.map(s=>s.id)
    if(c.action==='weaken'){
      if(rows.length!==fresh.length) throw new Error('Counterevidence must be unassigned.')
    } else {
      if(rows.some(s=>s.kind==='skip')) throw new Error('Skips cannot support an interest.')
      if(item && rows.some(s=>!supports(s))) throw new Error('Weak feedback cannot renew or expand an interest.')
    }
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
      if(c.action==='weaken') {
        item.against.push(...refs)
      } else {
        const counters=openCounters(item,evidence)
        if(c.action==='resolve'){
          const latest=Math.max(...counters.map(s=>s.at))
          if(!counters.length || !fresh.some(s=>s.at>latest)) {
            throw new Error('Resolving active counterevidence requires later, unassigned support.')
          }
          for(const row of counters) row.resolved=true
        }
        if(c.stage && c.stage!==item.stage){
          const step=stageRank[c.stage]-stageRank[item.stage]
          if(Math.abs(step)>1) throw new Error('Move only one stage at a time.')
          if(step<0 && rows.length) throw new Error('Omit evidenceIds when lowering the stage.')
          if(step>0){
            const prior=item.refs.flatMap(ref=>evidence.get(ref) ?? []).filter(s=>!rows.includes(s))
            if(counters.length || !rows.length || (c.stage==='long'
                ? !prior.some(supports) : !supportsInterest([...prior,...rows],stories))) {
              throw new Error('Promote only with sufficient new support and no open counterevidence.')
            }
          }
          item.stage=c.stage
        } else if(c.stage && !c.topic && !rows.length) {
          throw new Error('Use reviewed when the stage and other fields are unchanged.')
        }
        item.refs.push(...refs)
      }
      acknowledge(item)
    }
    for(const row of rows) {
      mark(row)
      delete row.related
    }
    changes.push({action:c.action,item,...(original && original!==item.topic && {original}),...(merge && {merged:merge.topic})})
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
