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
})
const inference=z.strictObject({
  id,version:z.number().int().positive(),topic,refs:z.array(id),against:z.array(id),
})
// A single record keeps references and evidence consistent across crashes.
// V1 arrays are projected on read, then upgraded on the first actual write.
const current=z.strictObject({signals:z.array(evidence).max(300),items:z.array(inference).max(60)})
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
  data.items=data.items.flatMap(item=>{
    const refs=item.refs.filter(id=>ids.has(id))
    const against=item.against.filter(id=>ids.has(id))
    const changed=refs.length!==item.refs.length || against.length!==item.against.length
    return refs.length ? [{...item,refs,against,version:item.version+Number(changed)}] : []
  })
  return data
}

export function readLearning(raw:MemoryRecord|undefined,stories:Catalog,now:number):Learning {
  const data:Learning={signals:[],items:[]}
  if(!raw) return data
  if(!Array.isArray(raw)) {
    data.items=raw.items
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
  data.signals.push({id:randomUUID(),issueId,storyId:story.id,kind,topic:label,at,corrected:false,...note})
  return true
}

// Only corroborated, agent-reviewed observations can mature automatically.
// A repeated question, an identical headline or the same event in another
// edition is not independent support. Unknown event identities stay weak.
function strength(signals:Evidence[],stories:Catalog) {
  const candidates=signals.flatMap(s=>{
    const story=stories.get(s.storyId)?.story
    if(!story?.eventId || s.kind==='skip' || (s.kind==='question' &&
      (!s.observation || (s.origin!=='manual' && s.origin!=='edited')))) return []
    return [{issue:s.issueId,event:story.eventId,title:canonical(story.title),asked:s.kind==='question'}]
  })
  const anchor=candidates.find(s=>s.asked && candidates.some(t=>
    t.issue!==s.issue && t.event!==s.event && t.title!==s.title))
  if(!anchor) return 0
  return Math.min(...(['issue','event','title'] as const).map(key=>new Set(candidates.map(s=>s[key])).size))
}

export function describeInterests(data:Learning,stories:Catalog,blocked:string[]) {
  const signals=new Map(data.signals.map(s=>[s.id,s]))
  const assigned=new Set<string>()
  const groups=new Map<string,Evidence[]>()
  const items:Interest[]=[]
  function show(label:string,group:Evidence[],reviewed:boolean,opposed=false) {
    group.sort((a,b)=>a.at-b.at)
    const corrected=group.some(s=>s.corrected)
    const support=group.filter(s=>s.kind!=='skip')
    const count=reviewed ? strength(support,stories) : 0
    const eligible=!opposed && (corrected || count>=2) && !excluded(blocked,label)
    const last=support.at(-1) ?? group.at(-1)!
    items.push({topic:label,eligible,corrected,expiresAt:last.at+lifetime,
      confidence:!eligible?'观察中':count>=4?'较高':'较弱',
      reasons:group.slice(-4).reverse().map(({id:_,topic:__,corrected:___,...s})=>({
        ...s,title:stories.get(s.storyId)!.story.title.slice(0,100),
      }))})
  }
  for(const item of data.items) {
    const refs=[...item.refs,...item.against]
    const group=refs.map(id=>signals.get(id)!)
    const skipped=data.signals.filter(s=>s.kind==='skip' && group.some(r=>r.storyId===s.storyId) && !refs.includes(s.id))
    for(const id of refs) assigned.add(id)
    for(const s of skipped) assigned.add(s.id)
    show(item.topic,[...group,...skipped],true,!!(item.against.length || skipped.length))
  }
  for(const s of data.signals) if(!assigned.has(s.id)) {
    const key=canonical(s.topic)
    if(data.items.some(i=>canonical(i.topic)===key)) continue
    const group=groups.get(key) ?? []
    group.push(s)
    groups.set(key,group)
  }
  for(const group of groups.values()) show(group.at(-1)!.topic,group,false)
  return items.sort((a,b)=>b.expiresAt-a.expiresAt)
}
