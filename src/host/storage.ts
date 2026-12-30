import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import type { Exchange, Job, Published } from '../shared.ts'
import { settingsFieldsSchema } from './settings.ts'
import { citation, citationUrl } from './source-notes.ts'
import { maxStoryChanges } from '../events.ts'

const str = z.string()
const environment = z.object({
  provider:str, model:str, effort:str.optional(),
  board:z.boolean(), delegate:z.boolean(), notice:str.optional(),
})
const version = z.number().int().nonnegative()
const coverage=z.array(z.object({
  slotId:str,taskId:str,scheduledAt:str,timeZone:str,scope:str,from:str,through:str,
})).optional()
const taskState = z.object({
  id: str, sessionId: str.optional(),
  startedAt: z.number(), endedAt: z.number().optional(), error: str.optional(),
  status: z.enum(['starting','running','searching','waiting','approval','completed','cancelled','failed']),
})
const job = taskState.extend({
  attemptId: str.min(1),
  instructions: str.optional(),
  configuration:z.object({
    version,slotId:str.optional(),slotName:str.optional(),
    // A pre-limit job had no additional restriction. New settings resolve to 4.
    fields:settingsFieldsSchema.required().extend({
      maxSubagents:settingsFieldsSchema.shape.maxSubagents.unwrap().default(null),
    }),coverage,
    manualWindow:z.object({through:z.iso.datetime(),timeZone:str.min(1)}).optional(),
  }),
  environment:environment.optional(),
  memberIds:z.array(str.min(1)).optional(),memberCountUncertain:z.boolean().optional(),
  memberCount:z.number().int().nonnegative().optional(),pageCount:z.number().int().nonnegative().optional(),
})
const strings = z.array(str)
const story = z.object({
  id: str, eventId: str.optional(), title: str, intro: str, label: str.optional(), topic: str,
  changeIds:strings.min(1).max(maxStoryChanges).refine(ids=>new Set(ids).size===ids.length).optional(),
  linkIn: str.optional(), details: strings.min(1).max(3), note: str.optional(),
  questions: z.tuple([str,str]),
  sources: z.array(z.object({
    title: str, publisher: str, href: citationUrl.optional(), restricted: z.boolean().optional(),
    ...citation.shape,
  })),
  previousId: str.optional(), correction: str.optional(),
})
export const publicationSchema = z.object({
  language:str.optional(),
  coverage,readAt:z.number().optional(),
  settingsVersion:version.optional(), slotId:str.optional(), environment:environment.optional(),
  id:str, runId:str, sessionId:str, publishedAt:z.number(), date:str, day:str, greeting:str.optional(),
  edition:str, minutes:z.number(), stories:z.array(story).min(1),
})
export const questionMemoryFields = {
  origin: z.enum(['manual','edited','suggestion','unknown']).optional(),
  memoryVersion: version.optional(),
}
const exchange = taskState.extend({
  ...questionMemoryFields,
  focusId: str.optional(),
  issueId: str, storyIds: strings, question: str, answer: str, after: z.number().int().nonnegative(),
})

// A publication is a single durable record. Its run ID also serves as the
// idempotency key if the Host exits before it can mark the job complete.
const spec = {
  name: 'briefroom',
  version: 1,
  layout: 'per-record',
  tables: {
    issues: { valueSchema: publicationSchema },
    jobs: { valueSchema: job },
    exchanges: { valueSchema: exchange },
  },
}

export interface Table<T> {
  get(id: string): T | undefined
  put(id: string, record: T): Promise<void>
  entries(): IterableIterator<[string,T]>
}
export interface Storage {
  issues: Table<Published>
  jobs: Table<Job>
  exchanges: Table<Exchange>
}
interface Domain {
  table<K extends keyof Storage>(name: K): Storage[K]
  close(): Promise<void>
}

export async function openStorage(ctx: Context): Promise<Storage & {close(): Promise<void>}> {
  const host = ctx as Context & {storageDomain: {open(specification: typeof spec): Promise<Domain>}}
  const domain = await host.storageDomain.open(spec)
  return {
    issues: domain.table('issues'), jobs: domain.table('jobs'), exchanges: domain.table('exchanges'),
    close: () => domain.close(),
  }
}
