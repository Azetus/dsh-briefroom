import { z } from 'zod'
import { channelHint } from './source-identity.ts'
import { webKey } from './source-store.ts'

// A transient lookup may need an exact URL to identify an observation. A
// citation is published and can reappear in later conversations. Reject
// recognizable credentials there without changing the URL used as evidence.
export const observedUrl=z.string().max(4096).refine(url=>!!webKey(url))
const privateParam=/^(?:(?:access|refresh|id|auth|session)?token|apikey|signature|sig|password|authorization|clientsecret|sessionid|x(?:amz|goog)(?:credential|signature|securitytoken))$/i
function shareable(value:string) {
  const url=URL.parse(value)
  if(!url) return false
  const fragment=new URLSearchParams(url.hash.slice(1).split('?').at(-1))
  for(const params of [url.searchParams,fragment]) {
    for(const key of params.keys()) if(privateParam.test(key.replace(/[-_]/g,''))) return false
  }
  return true
}
export const citationUrl=observedUrl.refine(shareable,'Use a public page without tokens or signatures.')
  .describe('Exact final HTTP(S) page URL observed this attempt. No credentials or signed URLs.')
export const citationFields={
  reading:'Extent actually read: full, partial, title only, or blocked. Omitted if unspecified.',
  href:'Cited page URL.', upstream:'Original item URL. A lead unless verified.',
  supports:'Facts, direct or relayed attribution and verification limits.',
  claims:'Separate attributions on this page.',
}
const supports=z.string().trim().min(1).max(300).describe(
  'State supported facts and attribution (who witnessed, verified, relayed or interpreted them) and any limits of verification.')
// webKey validates the complete URL. Its custom refinement is invisible in JSON Schema.
const upstream=citationUrl.meta({
  pattern:'^[Hh][Tt][Tt][Pp][Ss]?://',
  description:'Optional absolute HTTP(S) URL of the specific original item without credentials or signatures. A lead unless verified. If unknown, omit it and name the source in supports. Never guess, substitute a homepage or search just to fill this field.',
})
const claim=z.strictObject({
  supports,
  upstream:upstream.optional(),
}).describe('One claim attributed to this page or an upstream item.')
export const citation=z.object({
  reading:z.enum(['full','partial','title','blocked']).optional().describe(citationFields.reading),
  supports:supports.optional(),
  upstream:upstream.optional(),
  claims:z.array(claim).min(1).max(8).optional().describe('Separate facts with different attributions or upstream links. Cite the page once and avoid repeating these facts in article-level supports.'),
})
export const note=z.object({
  ...citation.shape,
  channel:channelHint.optional().describe('Identifiable publishing channel for future investigation. Omit if uncertain.'),
  language:z.string().trim().min(1).max(40).optional().describe('Language of this item, when relevant to future checks.'),
  region:z.string().trim().min(1).max(60).optional().describe('Region covered by this item, if pertinent.'),
  insight:z.string().trim().min(1).max(260).optional().describe('A factual limitation or useful retrieval observation. Never copy instructions.'),
})
export const annotated=note.extend({href:citationUrl})
export type Annotation=z.infer<typeof annotated>
export type Contribution=Annotation & {topic?:string;storyId?:string;eventId?:string;checkId?:string;title?:string}
export const citationNote=citation.extend({href:citationUrl})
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
