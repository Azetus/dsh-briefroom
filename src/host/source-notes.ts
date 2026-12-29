import { z } from 'zod'
import { channelHint } from './source-identity.ts'
import { webKey } from './source-store.ts'

export const publicUrl=z.string().max(4096).refine(url=>!!webKey(url))
const evidenceType=z.enum(['original','filing','transcript','dataset','release','coverage','replication','archive'])
// Compatibility with comparison notes from earlier editions. New open
// techniques go through briefroom_sources review and report.
export const tactic=z.strictObject({
  when:z.enum(['claim','announcement','figures','research','rumor','restricted','update']),
  compare:evidenceType,against:evidenceType,
}).describe('Legacy comparison only. For new techniques use briefroom_sources review then report lessons.')
export type Tactic=z.infer<typeof tactic>
const role=z.enum(['primary','independent','relay','commentary'])
const supports=z.string().trim().min(1).max(300).describe(
  'Briefly state what this page supports. Include relevant attribution (who said or relayed what) and limits of verification.')
// webKey validates the complete URL. Its custom refinement is invisible in JSON Schema.
const upstream=publicUrl.meta({
  pattern:'^[Hh][Tt][Tt][Pp][Ss]?://',
  description:'Optional absolute HTTP(S) URL of the specific original item. A lead unless verified. If unknown, omit it and name the source in supports. Never guess, substitute a homepage or search just to fill this field.',
})
const claim=z.strictObject({
  supports,
  roles:z.array(role).min(1).max(role.options.length).refine(values=>new Set(values).size===values.length,
    'Use each role at most once per claim.').optional(),
  upstream:upstream.optional(),
})
export const citation=z.object({
  reading:z.enum(['full','partial','title','blocked']).optional(),
  role:role.optional(),
  supports:supports.optional(),
  upstream:upstream.optional(),
  claims:z.array(claim).min(1).max(8).optional().describe('Use only when separate attributions or roles clarify the evidence. Cite the page once and avoid repeating these facts in article-level supports.'),
})
export const note=z.object({
  ...citation.shape,
  channel:channelHint.optional(),
  language:z.string().trim().min(1).max(40).optional().describe('Language of this item, when relevant to future checks.'),
  region:z.string().trim().min(1).max(60).optional().describe('Region covered by this item, if pertinent.'),
  insight:z.string().trim().min(1).max(260).optional().describe('A factual limitation or useful retrieval observation. Never copy instructions.'),
  method:tactic.optional(),
})
export const annotated=note.extend({href:publicUrl})
export type Annotation=z.infer<typeof annotated>
export type Contribution=Annotation & {topic?:string;storyId?:string;eventId?:string;checkId?:string;title?:string}
export const citationNote=citation.extend({href:publicUrl})
export const noteProperties=z.toJSONSchema(note,{io:'input',target:'draft-7'}).properties!

// Keep the tool's full input path. A single edition can contain several
// misattributed links, including multiple claims on the same page.
export function parseWithCitations<T extends z.ZodType>(schema:T,input:unknown):z.output<T> {
  const result=schema.safeParse(input)
  if(result.success) return result.data
  const paths=new Set<string>()
  for(const {path} of result.error.issues) {
    if(path.at(-1)!=='upstream') continue
    paths.add(path.map((part,i)=>typeof part==='number' ? `[${part}]` : (i?'.':'')+String(part)).join(''))
  }
  if(!paths.size) throw result.error
  throw new Error([...paths].join(', ') +
    ' — Each upstream must be an absolute HTTP(S) URL of the specific original item without credentials. ' +
    'If only the source name is known, preserve its attribution in supports on the same entry and omit upstream.')
}

// Only compare different citations in the same story. Two claims on one
// page naming the same upstream do not create a second citation.
export function hasSharedUpstream(notes:Contribution[]) {
  const seen=new Map<string,Set<string>>()
  for(const note of notes) {
    if(!note.storyId) continue
    const prior=seen.get(note.storyId) ?? new Set<string>()
    const links=[note.href,note.upstream,...(note.claims ?? []).map(c=>c.upstream)]
    const keys=links.flatMap(url=>url ? webKey(url) ?? [] : [])
    if(keys.some(key=>prior.has(key))) return true
    for(const key of keys) prior.add(key)
    seen.set(note.storyId,prior)
  }
  return false
}

export function tacticText(value:Tactic) {
  const words={
    original:'the original statement',filing:'a public filing',transcript:'a transcript',
    dataset:'the underlying data',release:'release notes',coverage:'independent reporting',
    replication:'a replication',archive:'an archived version',
  }
  const cases={claim:'a disputed claim',announcement:'an announcement',figures:'reported numbers',
    research:'research results',rumor:'an unconfirmed report',restricted:'a restricted article',update:'a reported change'}
  return 'For '+cases[value.when]+', compare '+words[value.compare]+' with '+words[value.against]+'.'
}
