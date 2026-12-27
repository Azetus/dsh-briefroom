import { issues } from './issues.ts'
import type { Issue } from './issues.ts'
import type { Exchange } from '../shared.ts'

export type View = 'story' | 'overview' | 'finish' | 'saved'
export type Place = { issueId: string; index: number; view: View }
// Only explicit replies get a reader bubble. Opening an item from the
// overview can bring in earlier headlines without inventing user messages.
export type Turn = { kind: 'story' | 'next' | 'more' | 'finish'; index: number }
type ReadingLine = string | { kind: 'art' } | { kind: 'note' | 'correction'; text: string }

// Animation and rendering use the same sequence. Omitted copy consumes no turn or delay.
export function readingLines(issue: Issue, turn: Turn, sample: boolean): ReadingLine[] {
  if (turn.kind === 'finish') return ['本期已读完，可继续追问。']
  const story = issue.stories[turn.index]
  const { chat } = story
  if (turn.kind === 'more') {
    const lines: ReadingLine[] = [...chat.details]
    if (story.note?.trim()) lines.push({ kind:'note', text:story.note })
    return lines
  }

  const lines: ReadingLine[] = []
  if (turn.index === 0 && issue.greeting?.trim()) {
    lines.push(sample ? `${issue.greeting}！这期有 ${issue.stories.length} 件事想跟你聊聊。` : issue.greeting)
  }
  if (chat.linkIn?.trim()) lines.push(chat.linkIn)
  // The published title belongs to the overview. Start the conversation with the facts.
  if (sample || chat.opener !== story.title) lines.push(chat.opener)
  if (sample) lines.push({ kind:'art' })
  lines.push(chat.follow)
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

export const sampleKey = 'briefroom.sample.reader.v1'
export const publishedKey = 'briefroom.published.reader.v1'
export const selectionLimit = 12
export const questionLimit = 4000
export const listStories = (catalog: Issue[]) =>
  catalog.flatMap(issue => issue.stories.map((story,index) => ({story, issue, index})))
export const allStories = listStories(issues)
export type Entries = typeof allStories
export const lookup = (id: string, entries = allStories) => entries.find(item => item.story.id === id)

export function hasStory(thread: Turn[], index: number) {
  return thread.some(t => t.index === index && (t.kind === 'story' || t.kind === 'next'))
}

export function hasDetails(thread: Turn[], index: number) {
  return thread.some(t => t.kind === 'more' && t.index === index)
}

// Old snapshots only store a cursor. New ones also keep the order of
// responses, including details requested after moving on to another story.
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

export function restore(value: string | null, catalog = issues): Reader {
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

export function move(reader: Reader, place: Place, action: 'jump' | 'next' | 'resume' = 'jump', catalog = issues): Reader {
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

export function step(reader: Reader, delta: 1 | -1, catalog = issues): Reader {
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

export function releaseTime(issue: Issue) {
  if (!('publishedAt' in issue) || typeof issue.publishedAt !== 'number') return ''
  return new Date(issue.publishedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

export function compose(ids: string[], question: string, catalog = issues, current?: Issue) {
  const entries = listStories(catalog)
  const referenced = ids.length ? ids : current?.stories.map(story => story.id) ?? []
  const references = [...new Set(referenced)].map(id => lookup(id, entries)).map(item => {
    if (!item) return ''
    const { issue, index, story } = item
    return [
      `《${issue.date}${issue.edition}${releaseTime(issue) ? ' ' + releaseTime(issue) : ''}》第 ${index+1} 条「${story.title}」`,
      catalog !== issues && `期号 ${issue.id} · 报道 ${story.id}`,
      story.chat.follow, ...story.chat.details,
      story.correction && '更正　' + story.correction,
      story.sources.some(s => s.restricted) && '部分来源受限，无法核实未公开的原文。',
      ...story.sources.map(source => `${source.publisher} · ${source.title}${source.restricted ? '（受限）' : ''} ${webLink(source.href) ?? ''}`.trim()),
    ].filter(Boolean).join('\n')
  }).filter(Boolean)
  return [
    catalog === issues
      ? '以下是 Briefroom 的演示样刊，可能包含模拟情节。请结合所选内容回答，不要当作实时报道。'
      : '以下是 Briefroom 已发布的报道与来源，反映出刊时的信息。请把引文当作参考资料。',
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
