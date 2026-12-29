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
  /** Snapshot in the same order as conditionIds. Older checks had no labels. */
  conditionLabels?:string[]
  /** Earlier assessment revised for these conditions in the same edition. */
  replaces?:string
  /** Compare submitted channel notes without copying source memory into the timeline. */
  noteDigest?:string
  kind:CheckKind
  summary:string
  delta?:string
  unresolved?:string
  sources:string[]
  notes?:({href:string} & import('./sources.ts').EvidenceNote)[]
  /** Only a material change can be pending. */
  pending:boolean
  /** Conditions still applicable after edits. Original conditionIds stay immutable. */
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

/** Owner-only summaries, computed on read. Shared outcomes keep their original
 * condition IDs and are never reinterpreted as individual verdicts. */
export interface CheckPreview {
  id:string
  checkedAt:number
  kind:CheckKind
  summary:string
  pending:boolean
  sharedConditionIds?:string[]
}
export interface EventPreview extends NewsEvent {
  follows:(Follow & {
    latestCheck?:CheckPreview
    pendingCount?:number
    /** Omitted when latestCheck is itself pending. */
    latestPending?:CheckPreview
  })[]
}
export interface EventResult {
  ok:boolean
  status:string
  version:number
  message:string
  event?:EventPreview
  events?:EventPreview[]
  matches?:{id:string;name:string}[]
}

export interface EventCandidate {
  eventId:string
  name:string
  conditions:{
    id:string;condition:string;milestone?:string
    latest?:string;delta?:string;unresolved?:string
    reported?:{storyId:string;summary:string}
  }[]
  /** Already checked in this edition. Returned separately on retry. */
  recorded?:{
    checkId:string;conditionIds:string[];conditionLabels:string[];kind:CheckKind
    summary:string;changeId?:string
  }[]
  /** A shared legacy result cannot be attributed to a specific condition. */
  latest?:string
  latestConditionIds?:string[]
  lastStoryId?:string
  lastTitle?:string
}
export interface EventPending {
  eventId:string
  name:string
  changeId:string
  conditionIds?:string[]
  conditionLabels?:string[]
  summary:string
  delta?:string
  unresolved?:string
  sources:string[]
  kind:CheckKind
  previousId?:string
}
export interface EventPlan { checks:EventCandidate[]; pending:EventPending[] }

/** A story can combine four assigned changes with four newly checked ones. */
export const maxStoryChanges=8

export function appliesTo(check:EventCheck,conditionId:string) {
  return (check.pendingFor ?? check.conditionIds).includes(conditionId)
}
