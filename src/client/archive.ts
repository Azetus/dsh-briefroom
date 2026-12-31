import type { Published } from '../shared.ts'
import type { Translate } from './dictionaries.ts'
import type { Story } from './issues.ts'
import { issueLabels } from './reader.ts'

const fold = (text: string) => text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')

// The host already supplies newest first. Use the same local time as the reader.
export function archiveEntries(issues: Published[], t: Translate, locale: string) {
  const month = new Intl.DateTimeFormat(locale, {year:'numeric', month:'long'})
  return issues.map(issue => {
    const at = new Date(issue.publishedAt)
    const labels = issueLabels(issue,t,locale)
    const tags = [...new Set(issue.stories.map(s => s.label?.trim() || s.title))].join(' · ')
    return {
      issue, labels, tags, month:month.format(at),
      year:at.getFullYear(), m:at.getMonth()+1, d:at.getDate(),
    }
  })
}

type Entry = ReturnType<typeof archiveEntries>[number]
export interface ArchiveRow { entry: Entry; story?: Story; excerpt?: string }

export function recentEntries(entries: Entry[], now: Date) {
  // Five local calendar dates, including today, even across a daylight-saving change.
  const start = new Date(now.getFullYear(),now.getMonth(),now.getDate()-4).getTime()
  const end = new Date(now.getFullYear(),now.getMonth(),now.getDate()+1).getTime()
  return entries.filter(({issue}) => issue.publishedAt>=start && issue.publishedAt<end)
}

export function archiveYears(entries: Entry[]) {
  const years = new Map<number,Entry[][]>()
  for (const entry of entries) {
    let months = years.get(entry.year)
    if (!months) {
      months = Array.from({length:12},()=>[])
      years.set(entry.year,months)
    }
    months[entry.m-1].push(entry)
  }
  return Array.from(years, ([year,months]) => ({year,months})).sort((a,b)=>b.year-a.year)
}

// Use one scale for the whole archive so the same count keeps its shade across years.
export function heatLevel(count: number, peak: number) {
  return count ? Math.ceil(4*count/peak) : 0
}

// Compare calendar components so that 1/2 never selects 11/20 or 1/21.
function calendarMatch(query: string) {
  const day = /^(?:(\d{4})[-/年])?(\d{1,2})[-/月](\d{1,2})[日号]?$/.exec(query)
  if (day) return (e: Entry) => (!day[1] || +day[1]===e.year) && +day[2]===e.m && +day[3]===e.d
  const month = /^(?:(\d{4})[-/年](\d{1,2})月?|(\d{1,2})月)$/.exec(query)
  if (month) return (e: Entry) => (!month[1] || +month[1]===e.year) && +(month[2] ?? month[3])===e.m
}

function matchingText(story: Story, query: string) {
  return [story.title, story.label, story.topic, story.intro, story.correction, ...story.details, story.note]
    .find(text => text && fold(text).includes(query))
}

export function searchArchive(entries: Entry[], input: string) {
  const query = fold(input)
  const calendar = calendarMatch(query)
  const groups: {month:string; rows:ArchiveRow[]}[] = []
  let issues = 0, stories = 0
  for (const entry of entries) {
    const {month,labels,issue} = entry
    const rows: ArchiveRow[] = []
    const byDate = calendar ? calendar(entry) : fold(labels.date)===query || fold(month)===query
    const edition = fold(labels.edition)
    if (!query || byDate || (!calendar && edition.includes(query))) {
      rows.push({entry})
      issues++
    }
    // A keyword can occur both in a custom edition name and in individual stories.
    if (query && !calendar && !byDate && edition!==query) {
      for (const story of issue.stories) {
        const text = matchingText(story,query)
        if (!text) continue
        const offset = Math.max(0,fold(text).indexOf(query)-12)
        const excerpt = text===story.title ? undefined : (offset ? '…' : '') + text.slice(offset,offset+100)
        rows.push({entry,story,excerpt})
        stories++
      }
    }
    if (!rows.length) continue
    const group = groups.at(-1)
    if (group?.month===month) group.rows.push(...rows)
    else groups.push({month,rows})
  }
  return {groups,issues,stories}
}
