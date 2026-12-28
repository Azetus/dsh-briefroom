import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Interest,QuestionOrigin } from '../library.ts'
import type { Published } from '../shared.ts'
import { containsScope } from '../topics.ts'

export const day=86400000
const lifetime=30*day
// Safety limits for unattended records. Review never renews an interest.
const retention={observation:lifetime,short:7*day,long:180*day}
export const canonical=(value:string)=>value.normalize('NFKC').toLowerCase().trim()
export const topic=z.string().trim().min(1).max(64)
const id=z.string().min(1).max(200)
export const plain=(max:number)=>z.string().trim().min(1).max(max)
  .refine(s=>!/(?:https?:|www\.|@|[\p{Cc}]|\b[\w-]+\.(?:com|org|net|io|cn)\b)/iu.test(s),
    'Use a short, plain focus without URLs, accounts or control characters.')
const legacy=z.strictObject({
  kind:z.enum(['more','question','skip']),storyId:id,topic,at:z.number(),corrected:z.boolean(),
})
const evidence=legacy.extend({
  id,issueId:id,exchangeId:id.optional(),observation:plain(120).optional(),
  origin:z.enum(['manual','edited','suggestion','unknown']).optional(),
  reviewedAt:z.number().optional(),
  context:z.enum(['tracked','saved_lead','suggestions_seen']).optional(),
})
const inference=z.strictObject({
  id,version:z.number().int().positive(),topic,refs:z.array(id),against:z.array(id),
  stage:z.enum(['observation','short','long']).optional(),
  corrected:z.boolean().optional(),reviewedAt:z.number().optional(),migratedUntil:z.number().optional(),
  // A bounded explanation survives the raw window. No article, exchange or source IDs.
  archive:z.strictObject({at:z.number(),angle:z.string().max(120),topics:z.array(topic).max(16)}).optional(),
})
// A single record keeps references and evidence consistent across crashes.
// V1 arrays are projected on read, then upgraded on the first actual write.
// A suggestion was shown to the editor. This does not imply why a story
// was selected. No interest text, URL or search term belongs in this log.
const exposure=z.strictObject({issueId:id,at:z.number(),savedStories:z.array(id)})
const current=z.strictObject({
  signals:z.array(evidence).max(300),items:z.array(inference).max(60),
  exposures:z.array(exposure).max(300).optional(),
})
export const memoryRecord=z.union([current,z.array(legacy)])
export type MemoryRecord=z.infer<typeof memoryRecord>
export type Evidence=z.infer<typeof evidence>
export type Inference=z.infer<typeof inference>
export type Learning=z.infer<typeof current>
export type QuestionNote={exchangeId:string;origin:QuestionOrigin;observation?:string;shortInterest?:string}
export function indexStories(issues:Published[]) {
  return new Map(issues.flatMap(i=>i.stories.map(story=>[story.id,{story,issueId:i.id}] as const)))
}
export type Catalog=ReturnType<typeof indexStories>
export const excluded=(values:string[],label:string)=>values.some(t=>containsScope(canonical(label),canonical(t),'topics'))

function expiry(item:Inference,last:number) {
  return Math.max(item.migratedUntil ?? 0,last+retention[item.stage ?? 'observation'])
}

export function prune(data:Learning,now?:number) {
  const original=new Map(data.signals.map(s=>[s.id,s]))
  data.signals=data.signals.filter(s=>now===undefined || s.at>now-lifetime).slice(-300)
  const ids=new Set(data.signals.map(s=>s.id))
  const retired=new Set<string>()
  data.items=data.items.filter(item=>{
    const refs=item.refs.filter(id=>ids.has(id))
    const against=item.against.filter(id=>ids.has(id))
    const removed=item.refs.length+item.against.length-refs.length-against.length
    if(item.stage==='long' && removed){
      const lost=item.refs.flatMap(id=>!ids.has(id) && original.has(id)?[original.get(id)!]:[])
      const last=lost.sort((a,b)=>b.at-a.at)[0]
      if(last && (!item.archive || item.archive.at<=last.at)){
        item.archive={at:last.at,angle:last.observation ?? last.topic,
          topics:[...new Set([...lost.map(s=>s.topic),...item.archive?.topics ?? []])].slice(0,16)}
      }
    }
    const last=Math.max(item.archive?.at ?? -Infinity,...refs.map(id=>original.get(id)!.at))
    if(last===-Infinity || (now!==undefined && expiry(item,last)<=now)){
      for(const id of [...refs,...against]) retired.add(id)
      return false
    }
    item.version+=removed
    item.refs=refs
    item.against=against
    return true
  })
  // An expired hypothesis must not turn back into fresh positive evidence.
  if(retired.size) data.signals=data.signals.filter(s=>!retired.has(s.id))
  return data
}

export function readLearning(raw:MemoryRecord|undefined,stories:Catalog,now:number):Learning {
  const data:Learning={signals:[],items:[]}
  if(!raw) return data
  if(!Array.isArray(raw)) {
    data.items=structuredClone(raw.items)
    if(raw.exposures) data.exposures=raw.exposures.filter(e=>e.at>now-lifetime)
    data.signals=structuredClone(raw.signals.filter(s=>stories.get(s.storyId)?.issueId===s.issueId))
    const byId=new Map(data.signals.map(s=>[s.id,s]))
    for(const item of data.items) if(!item.stage) {
      const support=item.refs.flatMap(id=>{const s=byId.get(id);return s && s.at>now-lifetime?[s]:[]})
      for(const id of [...item.refs,...item.against]){
        const used=byId.get(id)
        if(used) used.reviewedAt=used.at // Never offer P2's spent evidence as new.
      }
      if(support.length) item.migratedUntil=Math.max(...support.map(s=>s.at))+lifetime
      item.corrected=support.some(s=>s.corrected)
      item.stage=item.corrected || previouslyEligible(support,stories)?'short':'observation'
    }
  } else for(const signal of raw) {
    const entry=stories.get(signal.storyId)
    if(!entry || signal.at<=now-lifetime) continue
    data.signals.push({...signal,issueId:entry.issueId,id:'legacy-'+signal.kind+'-'+signal.storyId,
      ...(signal.kind==='question' && {origin:'unknown' as const})})
  }
  return prune(data,now)
}

export function appendEvidence(data:Learning,entry:NonNullable<ReturnType<Catalog['get']>>,
  kind:Evidence['kind'],at:number,blocked:string[],note?:QuestionNote) {
  const {issueId,story}=entry
  const label=topic.safeParse(story.topic).data
  if(!label || excluded(blocked,label+' '+(note?.observation ?? ''))) return false
  if(data.signals.some(s=>note ? s.exchangeId===note.exchangeId : s.storyId===story.id && s.kind===kind)) return false
  const exposure=data.exposures?.find(e=>e.issueId===issueId)
  const context=story.changeId || story.changeIds?.length ? 'tracked' :
    exposure?.savedStories.includes(story.id) ? 'saved_lead' : exposure ? 'suggestions_seen' : undefined
  const {shortInterest,...detail}=note ?? {}
  const row:Evidence={id:randomUUID(),issueId,storyId:story.id,kind,topic:label,at,corrected:false,
    ...(context && {context}),...detail}
  data.signals.push(row)
  if(shortInterest && activeEvidence(row) && !excluded(blocked,shortInterest) &&
     !data.signals.some(s=>s.corrected && canonical(s.topic)===canonical(shortInterest))){
    const existing=data.items.find(i=>canonical(i.topic)===canonical(shortInterest))
    if(!existing && data.items.length<60) {
      data.items.push({id:randomUUID(),version:1,topic:shortInterest,stage:'short',refs:[row.id],against:[]})
    } else if(existing?.stage==='short' && !existing.corrected && !existing.against.length) {
      existing.refs.push(row.id)
      existing.version++
    }
    // Long-term or disputed matches are left unassigned for the next review.
  }
  return true
}

// Migration only. Preserve P2's restriction on previously unconfirmed items.
// No new or already migrated interest goes through the old maturity test.
function previouslyEligible(signals:Evidence[],stories:Catalog) {
  const candidates=signals.flatMap(s=>{
    const story=stories.get(s.storyId)?.story
    if(!story?.eventId || s.kind==='skip' || (s.kind==='more' && (s.context || s.id.startsWith('legacy-'))) || (s.kind==='question' &&
      (!s.observation || (s.origin!=='manual' && s.origin!=='edited')))) return []
    // The same fetched article can be reused under a new headline. Use it
    // for deduplication in memory only. Never persist outlet identifiers.
    const links=story.sources.flatMap(s=>!s.restricted && s.href ? [s.href.split('#')[0]] : [])
    return [{issue:s.issueId,event:story.eventId,title:canonical(story.title),asked:s.kind==='question',
      coverage:links.length ? JSON.stringify([...new Set(links)].sort()) : story.id}]
  })
  const anchor=candidates.find(s=>s.asked && candidates.some(t=>
    t.issue!==s.issue && t.event!==s.event && t.title!==s.title && s.coverage!==t.coverage))
  const count=Math.min(...(['issue','event','title','coverage'] as const).map(key=>new Set(candidates.map(s=>s[key])).size))
  // Without a reader-written question, require an additional independent
  // expansion. Merely publishing or suggesting stories never contributes.
  return !!anchor || count>=3
}

// An explicit question can establish current interest. Re-reading an
// editor-supplied follow-up or clicking a suggested question cannot.
export function activeEvidence(s:Evidence) {
  return s.kind==='question' && !!s.observation && (s.origin==='manual' || s.origin==='edited')
}

export function supportsInterest(rows:Evidence[],stories:Catalog) {
  if(rows.some(activeEvidence)) return true
  const expanded=rows.filter(s=>s.kind==='more' && !s.context && !s.id.startsWith('legacy-'))
  const first=expanded[0]
  if(!first) return false
  const event=stories.get(first.storyId)?.story.eventId
  return !!event && expanded.some(s=>{
    const other=stories.get(s.storyId)?.story.eventId
    return other && other!==event
  })
}

export function assignedTo(data:Learning) {
  return new Map(data.items.flatMap(i=>[...i.refs,...i.against].map(ref=>[ref,i.id] as const)))
}

export function describeInterests(data:Learning,stories:Catalog,blocked:string[]) {
  const signals=new Map(data.signals.map(s=>[s.id,s]))
  const assigned=assignedTo(data)
  const groups=new Map<string,Evidence[]>()
  const items:Interest[]=[]
  function show(label:string,group:Evidence[],item?:Inference) {
    group.sort((a,b)=>a.at-b.at)
    const corrected=!!item?.corrected || group.some(s=>s.corrected)
    const stage=item?.stage ?? (corrected?'short':'observation')
    const support=group.filter(s=>s.kind!=='skip' && !item?.against.includes(s.id))
    const opposed=item?.against.length || group.some(s=>s.kind==='skip')
    const suppressed=excluded(blocked,label) || item?.archive?.topics.some(s=>excluded(blocked,s)) ||
      excluded(blocked,item?.archive?.angle ?? '') || support.some(s=>{
        const {story}=stories.get(s.storyId)!
        return excluded(blocked,[story.topic,story.title,s.observation].join(' '))
      })
    const eligible=!suppressed && (corrected || (!opposed && stage!=='observation'))
    const last=Math.max(support.at(-1)?.at ?? -Infinity,item?.archive?.at ?? -Infinity)
    items.push({topic:label,eligible,corrected,stage,
      expiresAt:item?expiry(item,last):(Number.isFinite(last)?last:group.at(-1)!.at)+lifetime,
      ...(Number.isFinite(last) && {lastSupportedAt:last}),
      ...(item?.reviewedAt!==undefined && {lastReviewedAt:item.reviewedAt}),
      ...(item?.archive && {summary:item.archive.angle}),
      reasons:group.slice(-4).reverse().map(({id,issueId,storyId,kind,at,exchangeId,origin,observation})=>({
        issueId,storyId,kind,at,title:stories.get(storyId)!.story.title.slice(0,100),
        ...(item?.against.includes(id) && {against:true as const}),
        ...(exchangeId && {exchangeId}),...(origin && {origin}),...(observation && {observation}),
      }))})
  }
  for(const item of data.items) {
    const refs=[...item.refs,...item.against]
    const group=refs.map(id=>signals.get(id)!)
    const skipped=data.signals.filter(s=>s.kind==='skip' && group.some(r=>r.storyId===s.storyId) && !assigned.has(s.id))
    for(const s of skipped) assigned.set(s.id,item.id)
    show(item.topic,[...group,...skipped],item)
  }
  for(const s of data.signals) if(!assigned.has(s.id)) {
    const key=canonical(s.topic)
    if(data.items.some(i=>canonical(i.topic)===key)) continue
    const group=groups.get(key) ?? []
    group.push(s)
    groups.set(key,group)
  }
  for(const group of groups.values()) show(group.at(-1)!.topic,group)
  return items.sort((a,b)=>(b.lastSupportedAt ?? b.reasons[0]?.at ?? 0)-(a.lastSupportedAt ?? a.reasons[0]?.at ?? 0))
}
