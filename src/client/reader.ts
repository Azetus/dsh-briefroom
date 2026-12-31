import { defaultT, type Translate } from './dictionaries.ts'
import type { Issue, Story } from './issues.ts'
import type { AskInput, Exchange, Job } from '../shared.ts'
import type { EvidenceClaim, EvidenceNote } from '../sources.ts'

export type View = 'story' | 'overview' | 'finish' | 'saved'
export type Place = { issueId: string; index: number; view: View }
// Only explicit replies get a reader bubble. Opening an item from the
// overview can bring in earlier headlines without inventing user messages.
export type Turn = { kind: 'story' | 'next' | 'more' | 'finish'; index: number }
type ReadingLine = string | { kind: 'note' | 'correction'; text: string }

export function editionProgress(edition:Pick<Job,'configuration'|'memberCount'|'memberCountUncertain'|'pageCount'>,t:Translate=defaultT) {
  const {memberCount:count,memberCountUncertain,pageCount}=edition
  const limit=edition.configuration.fields.maxSubagents
  const details=[]
  if(count && !memberCountUncertain) {
    details.push(limit==null ? t('reader.team',{count}) : t('reader.teamLimit',{count,limit}))
  }
  if(pageCount) details.push(t('reader.pages',{count:pageCount}))
  return details.length ? ' · '+details.join(' · ') : ''
}

// Animation and rendering use the same sequence. Omitted copy consumes no turn or delay.
export function readingLines(issue: Issue, turn: Turn, t: Translate = defaultT): ReadingLine[] {
  if (turn.kind === 'finish') return [t('reader.finishText')]
  const story = issue.stories[turn.index]
  if (turn.kind === 'more') {
    const lines: ReadingLine[] = [...story.details]
    if (story.note?.trim()) lines.push({ kind:'note', text:story.note })
    return lines
  }

  const lines: ReadingLine[] = []
  if (turn.index === 0 && issue.greeting?.trim()) {
    lines.push(issue.greeting)
  }
  if (story.linkIn?.trim()) lines.push(story.linkIn)
  lines.push(story.intro)
  if (story.correction) lines.push({ kind:'correction', text:story.correction })
  return lines
}

export interface Reader {
  place: Place
  last: Record<string, number>
  threads: Record<string, Turn[]>
  context: Record<string, { finished: boolean; replyTo?: number }>
  saved: string[]
  selected: string[]
  draft: string
}

export const publishedKey = 'briefroom.published.reader.v1'
export const selectionLimit = 12
export const questionLimit = 4000

// Keep only the inserted suggestions for the current draft in memory. A draft
// restored from browser storage has no reliable provenance.
export function questionMemory(memoryVersion:number|undefined, question:string,
  suggestions:readonly string[]|undefined, retry?:Exchange):Pick<AskInput,'origin'|'memoryVersion'> {
  if(memoryVersion===undefined) return {}
  if(retry) return retry.memoryVersion===memoryVersion ? {memoryVersion, origin:retry.origin ?? 'unknown'} : {}
  if(!suggestions) return {memoryVersion,origin:'unknown'}
  if(!suggestions.length) return {memoryVersion,origin:'manual'}
  const normalize=(value:string)=>value.trim().replace(/\s+/g,' ')
  const text=normalize(question)
  const unchanged=suggestions.some(q=>normalize(q)===text) || normalize(suggestions.join(' '))===text
  return {memoryVersion,origin:unchanged?'suggestion':'edited'}
}

export const listStories = (catalog: Issue[]) =>
  catalog.flatMap(issue => issue.stories.map((story,index) => ({story, issue, index})))
export type Entries = ReturnType<typeof listStories>
export const lookup = (id: string, entries: Entries) => entries.find(item => item.story.id === id)

// Once typing starts, even an empty selection is deliberate (the whole issue).
export function draftReferences({draft, selected}: Pick<Reader, 'draft' | 'selected'>, current?: Story) {
  return selected.length || draft || !current ? selected : [current.id]
}

export function focusForTurn(issue: Issue, item: Turn | Exchange): number | null {
  if ('kind' in item) return item.kind === 'finish' ? null : item.index
  if (item.issueId !== issue.id || item.storyIds.length !== 1) return null
  const index = issue.stories.findIndex(story => story.id === item.storyIds[0])
  return index < 0 ? null : index
}

type FocusBlock = { top: number; bottom: number; focus: number | null }

// Share the transcript's sticky edge with focus tracking. On a barely
// overflowing page both the first and last message must remain reachable.
export function edgeThreshold(maxScroll: number) {
  return Math.min(8, maxScroll / 2)
}

// Block bounds are relative to the transcript viewport. Give short messages
// at each end a chance to take focus even if they cannot reach the guide.
export function focusAt(view: { top: number; height: number; total: number }, blocks: FocusBlock[],
  previous?: number | null): number | null {
  if (!blocks.length) return null
  const max = view.total - view.height
  if (max - view.top <= edgeThreshold(max)) return blocks[blocks.length - 1].focus
  if (view.top <= edgeThreshold(max)) return blocks[0].focus
  const guide = view.height * 0.4
  let nearest = blocks[0]
  let distance = Infinity
  for (const block of blocks) {
    const gap = Math.max(block.top - guide, guide - block.bottom)
    if (gap < distance) {
      nearest = block
      distance = gap
    }
  }
  // Hold the previous side through the gap and 8 px past the boundary.
  if (distance > -8 && previous !== undefined &&
    blocks.some(block => block.focus === previous && block.bottom > 0 && block.top < view.height)) return previous
  return nearest.focus
}

export function hasStory(thread: Turn[], index: number) {
  return thread.some(t => t.index === index && (t.kind === 'story' || t.kind === 'next'))
}

export function hasDetails(thread: Turn[], index: number) {
  return thread.some(t => t.kind === 'more' && t.index === index)
}

// Keep valid turns in order and reconstruct missing headlines up to the cursor.
function readThread(issue: Issue, raw: unknown, index: number, finished: boolean): Turn[] {
  const result: Turn[] = []
  let next = 0
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!Number.isInteger(item?.index) || !issue.stories[item.index]) continue
      const { kind, index: i } = item
      if (kind === 'story' || kind === 'next') {
        if (i !== next || (kind === 'next' && !i)) continue
        next++
      } else if (kind === 'more') {
        if (i >= next || hasDetails(result, i)) continue
      } else if (kind === 'finish') {
        if (i !== issue.stories.length - 1 || i >= next || result.some(t => t.kind === 'finish')) continue
      } else continue
      result.push({kind, index: i})
    }
  }
  for (let i = next; i <= index; i++) result.push({kind:'story', index:i})
  if (finished && !result.some(t => t.kind === 'finish')) result.push({kind:'finish', index})
  return result
}

export function restore(value: string | null, catalog: Issue[]): Reader {
  const first = catalog[0].id
  const fresh: Reader = {
    place: { issueId: first, index: 0, view: 'story' },
    last: {}, threads: { [first]: [{ kind: 'story', index: 0 }] }, context: {},
    saved: [], selected: [], draft: ''
  }
  if (!value) return fresh
  try {
    const raw = JSON.parse(value)
    const ids = new Set(listStories(catalog).map(item => item.story.id))
    const validIds = (list: unknown) => Array.isArray(list)
      ? [...new Set(list.filter(id => ids.has(id)))] : []
    const last: Record<string, number> = {}
    for (const issue of catalog) {
      const position = raw.last?.[issue.id]
      if (Number.isInteger(position) && issue.stories[position]) last[issue.id] = position
    }
    const issue = catalog.find(i => i.id === raw.place?.issueId)
    if (issue && Number.isInteger(raw.place.index) && issue.stories[raw.place.index]) {
      const view = ['story','overview','finish','saved'].includes(raw.place.view) ? raw.place.view : 'story'
      const index = view === 'finish' ? issue.stories.length - 1 : raw.place.index
      fresh.place = { issueId: issue.id, index, view }
    }
    for (const it of catalog) {
      const active = fresh.place.issueId === it.id
      const index = Math.max(active ? fresh.place.index : -1, last[it.id] ?? -1)
      const thread = readThread(it, raw.threads?.[it.id], index, active && fresh.place.view === 'finish')
      if (thread.length) fresh.threads[it.id] = thread
      const context = raw.context?.[it.id]
      const finished = active && fresh.place.view === 'finish' ||
        (context?.finished === true && index === it.stories.length-1 && thread.some(t => t.kind === 'finish'))
      if (finished || hasDetails(thread,context?.replyTo)) {
        fresh.context[it.id] = { finished }
        if (hasDetails(thread,context?.replyTo)) fresh.context[it.id].replyTo = context.replyTo
      }
    }
    return { ...fresh, last, saved: validIds(raw.saved), selected: validIds(raw.selected).slice(0, selectionLimit),
      draft: typeof raw.draft === 'string' ? raw.draft : '' }
  } catch {
    return fresh
  }
}

export function move(reader: Reader, place: Place, action: 'jump' | 'next' | 'resume' = 'jump', catalog: Issue[]): Reader {
  const issue = catalog.find(i => i.id === place.issueId)
  if (!issue?.stories[place.index]) return reader
  const thread = [...(reader.threads[issue.id] ?? [])]
  for (let i = 0; i <= place.index; i++) {
    if (!hasStory(thread,i)) thread.push({kind: action === 'next' && i === place.index ? 'next' : 'story', index:i})
  }
  if (place.view === 'finish' && !thread.some(t => t.kind === 'finish')) {
    thread.push({kind:'finish', index:place.index})
  }
  const context = { ...reader.context }
  if (action !== 'resume') {
    if (place.view === 'finish') context[issue.id] = { finished:true }
    if (place.view === 'story') delete context[issue.id]
  }
  return { ...reader, place, context, last: { ...reader.last, [issue.id]: place.index },
    threads: { ...reader.threads, [issue.id]: thread } }
}

export function expand(reader: Reader, index: number): Reader {
  const id = reader.place.issueId
  const thread = reader.threads[id]
  if (!hasStory(thread,index) || hasDetails(thread,index)) return reader
  const context = { finished:reader.place.view === 'finish', replyTo:index }
  return { ...reader, context: { ...reader.context, [id]:context },
    threads: { ...reader.threads, [id]: [...thread, { kind:'more', index }] } }
}

export function resume(reader: Reader, issue: Issue): Place {
  const index = reader.last[issue.id] ?? 0
  const finished = reader.context[issue.id]?.finished
  return { issueId: issue.id, index, view: finished ? 'finish' : 'story' }
}

export function latestPlace(issue: Issue, thread: Turn[]): Place {
  const index = thread.findLast(t => t.kind === 'story' || t.kind === 'next')?.index ?? 0
  return { issueId: issue.id, index, view: thread.some(t => t.kind === 'finish') ? 'finish' : 'story' }
}

export function step(reader: Reader, delta: 1 | -1, catalog: Issue[]): Reader {
  const { place } = reader
  const issue = catalog.find(i => i.id === place.issueId)!
  if (place.view === 'finish') return delta === 1 ? reader : move(reader, {...place, view: 'story'}, 'jump', catalog)
  const next = place.index + delta
  if (next < 0) return reader
  if (next === issue.stories.length) return move(reader, { ...place, view: 'finish' }, 'jump', catalog)
  return move(reader, { ...place, view: 'story', index: next }, delta === 1 ? 'next' : 'jump', catalog)
}

export function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter(other => id !== other) : [...ids, id]
}

// One set of formatters serves the whole catalog and updates on locale change.
function dateFormats(locale:string) {
  let tag: string
  try { tag=Intl.getCanonicalLocales(locale)[0] ?? 'en' } catch { tag='en' }
  return {
    locale,
    date:new Intl.DateTimeFormat(tag,{month:'short',day:'numeric'}),
    day:new Intl.DateTimeFormat(tag,{weekday:'short'}),
    time:new Intl.DateTimeFormat(tag,{hour:'2-digit',minute:'2-digit'}),
  }
}
let formats:ReturnType<typeof dateFormats> | undefined

// Scheduled titles belong to the reader. Only built-in edition names
// follow the interface language, including older published issues.
export function issueLabels(issue: Issue, t: Translate, locale: string) {
  const name = issue.edition
  const edition = issue.slotId ? name : name === '晨报' ? t('reader.morning')
    : name === '午报' ? t('reader.noon') : name === '晚报' ? t('reader.evening') : name
  if (!('publishedAt' in issue) || typeof issue.publishedAt !== 'number') {
    return { date:issue.date, day:issue.day, time:'', edition }
  }
  if (formats?.locale!==locale) formats=dateFormats(locale)
  const at=issue.publishedAt
  return {date:formats.date.format(at),day:formats.day.format(at),time:formats.time.format(at),edition}
}

// Keep article-wide notes distinct from each claim's attribution and upstream.
export function citationRows(source:EvidenceNote) {
  const rows:Partial<EvidenceClaim>[]=[]
  const upstream=webLink(source.upstream)
  if(source.supports || upstream) rows.push({supports:source.supports,upstream})
  for(const claim of source.claims ?? []) rows.push({...claim,upstream:webLink(claim.upstream)})
  return rows
}

export function hasUpstream(sources:EvidenceNote[]) {
  return sources.some(source=>citationRows(source).some(row=>row.upstream))
}

function sourceLines(source:Story['sources'][number],t:Translate) {
  return [
    [source.publisher,source.title,source.restricted && t('reader.restricted'),
      source.reading && t('reader.reading.'+source.reading),webLink(source.href)].filter(Boolean).join(' · '),
    ...citationRows(source).map(row=>[
      row.supports,
      row.upstream && t('reader.upstream',{host:new URL(row.upstream).host})+' '+row.upstream,
    ].filter(Boolean).join(' · ')),
  ]
}

export function compose(ids: string[], question: string, catalog: Issue[], current?: Issue, t: Translate = defaultT, locale = 'zh') {
  const entries = listStories(catalog)
  const referenced = ids.length ? ids : current?.stories.map(story => story.id) ?? []
  const references = [...new Set(referenced)].map(id => lookup(id, entries)).map(item => {
    if (!item) return ''
    const { issue, index, story } = item
    const { date, time, edition } = issueLabels(issue,t,locale)
    const title = [date,edition].join(locale.startsWith('zh') ? '' : ' ') + (time ? ' '+time : '')
    return [
      t('reader.reference',{issue:title,n:index+1,title:story.title}),
      t('reader.referenceId',{issue:issue.id,story:story.id}),
      story.intro, ...story.details,
      story.correction && t('reader.correction')+' · '+story.correction,
      story.sources.some(s => s.restricted) && t('reader.partial'),
      ...story.sources.flatMap(source=>sourceLines(source,t)),
      hasUpstream(story.sources) && t('reader.upstreamHint'),
    ].filter(Boolean).join('\n')
  }).filter(Boolean)
  return [
    t('reader.referenceIntro'),
    ...references, question.trim(),
  ].join('\n\n')
}

// A question owns one position, including while its answer is streaming.
// Opening an older edition on another device can yield a shorter reading log.
export function timeline(turns: Turn[], exchanges: Exchange[]): (Turn | Exchange)[] {
  const result: (Turn | Exchange)[] = []
  const unique = new Map(exchanges.map(item => [item.id, item]))
  let cursor = 0
  for (const item of [...unique.values()].sort((a,b) => a.startedAt - b.startedAt)) {
    const after = Math.max(1, Math.min(item.after, turns.length))
    while (cursor < after) result.push(turns[cursor++])
    result.push(item)
  }
  result.push(...turns.slice(cursor))
  return result
}

export function webLink(value?: string) {
  if (!value || !/^https?:\/\//i.test(value) || /[\s\\]/.test(value) || !URL.canParse(value)) return undefined
  const url = new URL(value)
  return url.username || url.password ? undefined : url.href
}

// A short conversational reply can use several bubbles. Never split Markdown
// blocks or long answers into separately parsed fragments.
export function replyBlocks(text: string): string[] {
  if (text.length > 420 || /^\s*(?:#{1,6}\s|[*+>-]\s|\d+[.)]\s|`{3}|~{3}|[-=_]{3}|\[.+?\]:)|\||^ {4}\S/m.test(text)) return [text]
  return text.split(/\r?\n\s*\r?\n/).filter(Boolean)
}
