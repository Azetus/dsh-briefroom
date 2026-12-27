import type { Issue } from './client/issues.ts'

export type Progress = 'starting' | 'running' | 'searching' | 'approval' | 'completed' | 'failed' | 'cancelled'
export interface Job {
  id: string
  /** DSH prompt ID for this attempt. Editorial retries keep the publication ID. */
  attemptId?: string
  /** Editorial request for this issue and its retries only. */
  instructions?: string
  sessionId?: string
  status: Progress
  error?: string
  startedAt: number
  endedAt?: number
  tools: string[]
}
export interface Exchange extends Job {
  issueId: string
  storyIds: string[]
  question: string
  answer: string
  /** Number of reading turns before this question. */
  after: number
}
export interface Published extends Issue {
  publishedAt: number
  runId: string
  sessionId: string
}
export interface Snapshot {
  issues: Published[]
  exchanges: Exchange[]
  edition?: Job
}
export interface AskInput {
  issueId: string
  storyIds: string[]
  question: string
  after: number
}
export interface BriefroomProps {
  snapshot: Snapshot
  error?: string
  onGenerate: (retryAttempt?: string) => Promise<void>
  onQuestion: (input: AskInput) => Promise<void>
  onCancel: (jobId: string) => Promise<void>
  onOpen: (sessionId: string) => void
  onAsk: (prompt: string) => void
}
export function active(job?: Job) {
  return !!job && !['completed','failed','cancelled'].includes(job.status)
}

export function editionAt(now: Date) {
  const hour = now.getHours()
  return {
    edition: hour < 12 ? '晨报' : hour < 18 ? '午报' : '晚报',
    date: `${now.getMonth() + 1} 月 ${now.getDate()} 日`,
  }
}
