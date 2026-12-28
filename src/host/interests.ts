import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Interest,QuestionOrigin } from '../library.ts'
import type { Published } from '../shared.ts'
import { containsScope } from '../topics.ts'

export const day=86400000
const lifetime=30*day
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
  context:z.enum(['tracked','saved_lead','suggestions_seen']).optional(),
})
const inference=z.strictObject({
  id,version:z.number().int().positive(),topic,refs:z.array(id),against:z.array(id),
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
export type QuestionNote={exchangeId:string;origin:QuestionOrigin;observation?:string}
export function indexStories(issues:Published[]) {
  return new Map(issues.flatMap(i=>i.stories.map(story=>[story.id,{story,issueId:i.id}] as const)))
}
export type Catalog=ReturnType<typeof indexStories>
export const excluded=(values:string[],label:string)=>values.some(t=>containsScope(canonical(label),canonical(t),'topics'))

export function prune(data:Learning) {
  data.signals=data.signals.slice(-300)
  const ids=new Set(data.signals.map(s=>s.id))
  const orphaned=new Set<string>()
  data.items=data.items.flatMap(item=>{
    const refs=item.refs.filter(id=>ids.has(id))
    const against=item.against.filter(id=>ids.has(id))
    if(!refs.length) {
      for(const id of against) orphaned.add(id)
      return []
    }
    const removed=item.refs.length+item.against.length-refs.length-against.length
    return [{...item,refs,against,version:item.version+removed}]
  })
  if(orphaned.size) data.signals=data.signals.filter(s=>!orphaned.has(s.id))
  return data
}

export function readLearning(raw:MemoryRecord|undefined,stories:Catalog,now:number):Learning {
  const data:Learning={signals:[],items:[]}
  if(!raw) return data
  if(!Array.isArray(raw)) {
    data.items=structuredClone(raw.items)
    if(raw.exposures) data.exposures=raw.exposures.filter(e=>e.at>now-lifetime)
    data.signals=raw.signals.filter(s=>s.at>now-lifetime && stories.get(s.storyId)?.issueId===s.issueId)
  } else for(const signal of raw) {
    const entry=stories.get(signal.storyId)
    if(!entry || signal.at<=now-lifetime) continue
    data.signals.push({...signal,issueId:entry.issueId,id:'legacy-'+signal.kind+'-'+signal.storyId,
      ...(signal.kind==='question' && {origin:'unknown' as const})})
  }
  return prune(data)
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
  data.signals.push({id:randomUUID(),issueId,storyId:story.id,kind,topic:label,at,corrected:false,
    ...(context && {context}),...note})
  return true
}

// Only corroborated, agent-reviewed observations can mature automatically.
// A repeated question, an identical headline or the same event in another
// edition is not independent support. Unknown event identities stay weak.
function strength(signals:Evidence[],stories:Catalog) {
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
  return anchor || count>=3 ? count : 0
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
    const corrected=group.some(s=>s.corrected)
    const support=group.filter(s=>s.kind!=='skip' && !item?.against.includes(s.id))
    const count=item ? strength(support,stories) : 0
    const opposed=item?.against.length || group.some(s=>s.kind==='skip')
    const suppressed=excluded(blocked,label) || support.some(s=>{
      const {story}=stories.get(s.storyId)!
      return excluded(blocked,[story.topic,story.title,s.observation].join(' '))
    })
    const eligible=!suppressed && (corrected || (!opposed && count>=2))
    const last=support.at(-1) ?? group.at(-1)!
    items.push({topic:label,eligible,corrected,expiresAt:last.at+lifetime,
      confidence:!eligible?'观察中':count>=4?'较高':'较弱',
      reasons:group.slice(-4).reverse().map(({issueId,storyId,kind,at,exchangeId,origin,observation})=>({
        issueId,storyId,kind,at,title:stories.get(storyId)!.story.title.slice(0,100),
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
  return items.sort((a,b)=>b.expiresAt-a.expiresAt)
}
