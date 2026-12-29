import { restore } from './client/reader.ts'
import type { Place, Reader, Turn } from './client/reader.ts'
import type { Issue } from './client/issues.ts'

export interface ReadingProgress {
  place:Place
  thread:Turn[]
  context?:{finished:boolean; replyTo?:number}
}
export type SignalKind = 'more'|'question'|'skip'
export type QuestionOrigin = 'manual'|'edited'|'suggestion'|'unknown'
export interface Interest {
  topic:string
  eligible:boolean
  stage:'observation'|'short'|'long'
  lastSupportedAt?:number
  lastReviewedAt?:number
  summary?:string
  expiresAt:number
  reasons:{
    storyId:string;title:string;kind:SignalKind;at:number;issueId?:string
    exchangeId?:string;observation?:string;origin?:QuestionOrigin;against?:true;resolved?:true
  }[]
  corrected:boolean
}
export interface ReviewerState {
  sessionId?:string
  status:'idle'|'waiting'|'running'|'stopped'|'failed'
  lastReviewedAt?:number
  replaceNext?:boolean
}

export interface MemoryData {
  reviewer?:ReviewerState
  version:number
  enabled:boolean
  followSaved:boolean
  excluded:string[]
  interests:Interest[]
}
export interface LibraryData extends MemoryData {
  current?:string
  progress:ReadingProgress[]
  saved:string[]
  later:string[]
}
export type MemoryCommand = {
  action:'get'|'update'|'exclude'|'restore'|'correct'|'forget'|'clear'|'replaceSession'
  version?:number
  enabled?:boolean
  followSaved?:boolean
  topic?:string
  replacement?:string
}

export function progressOf(reader:Reader, issueId=reader.place.issueId):ReadingProgress {
  const context=reader.context[issueId]
  const place=issueId===reader.place.issueId ? reader.place :
    {issueId,index:reader.last[issueId] ?? 0,view:context?.finished ? 'finish' as const : 'story' as const}
  return {place,thread:reader.threads[issueId] ?? [],...(context && {context})}
}

// Never upload drafts, selected references or the old demonstration shelf.
export function legacyReader(reader:Reader) {
  return {current:reader.place.issueId,saved:reader.saved,
    progress:Object.keys(reader.threads).map(id=>progressOf(reader,id))}
}

// Restore only the initial cursor. An intentional navigation, selection or
// unsubmitted question in this tab takes precedence over the remote cursor.
export function resumeLibrary(reader:Reader,data:LibraryData,catalog:Issue[],resume:boolean):Reader {
  const active=reader.place.issueId
  const target=resume && !reader.draft && !reader.selected.length ? data.current : undefined
  const last={...reader.last}, threads={...reader.threads}, context={...reader.context}
  let place=reader.place
  for(const entry of data.progress) {
    const id=entry.place.issueId
    if(!target && id===active) continue
    last[id]=entry.place.index
    threads[id]=entry.thread
    if(entry.context) context[id]=entry.context
    else delete context[id]
    if(id===target) place=entry.place
  }
  const restored=restore(JSON.stringify({place,last,threads,context,saved:data.saved}),catalog)
  return {...restored,draft:reader.draft,selected:reader.selected}
}
