import type { Issue } from './client/issues.ts'
import type { QuestionOrigin } from './library.ts'
import type { ModelRef, SettingsFields } from './settings.ts'

export type Progress = 'starting' | 'running' | 'searching' | 'waiting' | 'approval' | 'completed' | 'failed' | 'cancelled'
export interface EditionEnvironment extends ModelRef {
  effort?: string
  delegate: boolean
  board: boolean
  notice?: string
}
export interface EditionConfiguration {
  version: number
  slotId?: string
  slotName?: string
  fields: SettingsFields
  coverage?:Coverage[]
  manualWindow?:Pick<Coverage,'through'|'timeZone'>
}
export interface Coverage {
  slotId:string
  taskId:string
  scheduledAt:string
  timeZone:string
  scope:string
  from:string
  through:string
}
export interface TaskState {
  id: string
  sessionId?: string
  status: Progress
  error?: string
  startedAt: number
  endedAt?: number
}
export interface Job extends TaskState {
  /** DSH prompt ID for this attempt. Editorial retries keep the publication ID. */
  attemptId: string
  /** Editorial request for this issue and its retries only. */
  instructions?: string
  configuration: EditionConfiguration
  environment?: EditionEnvironment
  approvalSessionId?: string
  memberCount?: number
  /** Distinct children created in this issue, across retries. Never grants tool access. */
  memberIds?: string[]
  memberCountUncertain?: boolean
  pageCount?: number
}
export interface Exchange extends TaskState, AskInput {
  answer: string
}
export interface Published extends Issue {
  language?:string
  coverage?:Coverage[]
  readAt?:number
  publishedAt: number
  runId: string
  sessionId: string
  settingsVersion?: number
  slotId?: string
  environment?: EditionEnvironment
}
export interface Snapshot {
  issues: Published[]
  exchanges: Exchange[]
  edition?: Job
}
export interface AskInput {
  issueId: string
  storyIds: string[]
  focusId?: string
  question: string
  /** Number of reading turns before this question. */
  after: number
  /** Omitted when the question is not eligible for personalization. */
  origin?: QuestionOrigin
  memoryVersion?: number
}
export interface BriefroomProps {
  snapshot: Snapshot
  error?: string
  onGenerate: (retryAttempt?: string, selection?: {version:number; slotId?:string}) => Promise<void>
  onQuestion: (input: AskInput) => Promise<void>
  onCancel: (jobId: string) => Promise<void>
  onRead?: (id:string) => Promise<void>
  onOpen: (sessionId: string) => void
  onAsk: (prompt: string) => void
}
export function active(job?: TaskState) {
  return !!job && !['completed','failed','cancelled'].includes(job.status)
}

export const supersededEdition='同一时段已有更新的自动投递，本次已让位。'
export function canRetryEdition(job?: Job) {
  return job?.status==='failed' || (job?.status==='cancelled' && job.error!==supersededEdition)
}

export function manualWindowAt(startedAt: number) {
  return {through:new Date(startedAt).toISOString(),timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone}
}

export function editionAt(now: Date) {
  const hour = now.getHours()
  return {
    edition: hour < 12 ? '晨报' : hour < 18 ? '午报' : '晚报',
    date: `${now.getMonth() + 1} 月 ${now.getDate()} 日`,
  }
}
