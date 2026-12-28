/** All timestamps are epoch milliseconds except explicit ISO calendar constraints. */
export interface Follow {
  id:string
  condition:string
  status:'active'|'paused'|'stopped'
  priority:'normal'|'high'
  slotId?:string
  intervalDays?:number
  milestone?:string
  until?:string
  createdAt:number
  nextAt:number
  lastCheckedAt?:number
  unchangedCount:number
}

export type CheckKind='baseline'|'unchanged'|'repost'|'progress'|'met'|'correction'|'failed'
export interface EventCheck {
  id:string
  runId:string
  checkedAt:number
  conditionIds:string[]
  kind:CheckKind
  summary:string
  sources:string[]
  notes?:({href:string} & import('./sources.ts').EvidenceNote)[]
  /** Only a material change can be pending. */
  pending:boolean
  /** Original conditionIds stay immutable even if the reader changes a follow. */
  pendingFor?:string[]
  reportedStoryId?:string
}
export interface EventStory {
  storyId:string
  issueId:string
  title:string
  topic:string
  publishedAt:number
  previousId?:string
  correction?:string
}
export interface NewsEvent {
  id:string
  name:string
  aliases:string[]
  follows:Follow[]
  /** Both lists are newest first. */
  checks:EventCheck[]
  stories:EventStory[]
}

export interface EventSnapshot { version:number; events:NewsEvent[] }
export interface EventAction {
  action:'list'|'get'|'add'|'update'|'pause'|'resume'|'stop'|'split'
  version?:number
  offset?:number
  eventId?:string
  storyId?:string
  followId?:string
  name?:string
  aliases?:string[]
  condition?:string
  priority?:Follow['priority']
  slotId?:string|null
  intervalDays?:number|null
  milestone?:string|null
  until?:string|null
}
export interface EventResult {
  ok:boolean
  status:string
  version:number
  message:string
  event?:NewsEvent
  events?:NewsEvent[]
  matches?:{id:string;name:string}[]
}

export interface EventCandidate {
  eventId:string
  name:string
  conditions:{id:string;condition:string;milestone?:string}[]
  latest?:string
  lastStoryId?:string
  lastTitle?:string
}
export interface EventPending {
  eventId:string
  name:string
  changeId:string
  summary:string
  sources:string[]
  kind:CheckKind
  previousId?:string
}
export interface EventPlan { checks:EventCandidate[]; pending:EventPending[] }
