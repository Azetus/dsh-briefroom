import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { BUNDLED_SKILL_RANK, SkillSummary } from '@deepseek-ai/dsh-skill'
import { BriefroomSessions } from './host/sessions.ts'
import { Newsroom } from './host/newsroom.ts'
import { registerEditor, editorPrompt } from './host/editor.ts'
import { openStorage } from './host/storage.ts'
import { registerHttp, registerSettingsHttp } from './host/http.ts'
import { openSettings } from './host/settings.ts'
import type { SettingsService } from './host/settings.ts'
import { registerSettingsTool } from './host/settings-tool.ts'
import { ScheduleBridge } from './host/schedule-bridge.ts'
import { Deliveries,openReceipts } from './host/deliveries.ts'
import { registerScheduleGate } from './host/schedule-gate.ts'
import { openEvents } from './host/events.ts'
import { registerTracking } from './host/tracking.ts'
import { openLibrary } from './host/library.ts'
import { registerMemory } from './host/memory.ts'
import { registerPersonalization } from './host/personalization.ts'
import { MemoryManager } from './host/memory-manager.ts'
import { MemorySession } from './host/memory-session.ts'
import { hostLocale } from './host/locale.ts'
import { openSourceStore } from './host/source-store.ts'
import { registerResearch } from './host/source-query.ts'
import { registerSourceManagement } from './host/source-management.ts'
import { sourceView } from './host/source-learning.ts'

export const name = 'briefroom'
export const inject = ['skills']

const directory = new URL('../skills/briefroom/', import.meta.url)
const instructions = new URL('SKILL.md', directory)
// Check the bundled rank against DSH's types without shipping a second copy of its registry.
const rank: typeof BUNDLED_SKILL_RANK = 600
const skill: SkillSummary = {
  name,
  provider: 'dsh-briefroom',
  source: 'bundled',
  invocation: { modelInvocable: true, userInvocable: true },
  description: 'Briefroom (简报室) personal news editor. Track events, manage memory, briefing schedules, topics, editorial preferences, language, style, models and teams. Generate a briefing, find published stories or ask follow-up questions.',
  resourceBase: { kind: 'directory', path: fileURLToPath(directory) },
}

async function mountNewsroom(ctx: Context, settings?: SettingsService): Promise<void> {
  // Schedule can drive overdue tasks as soon as the controller starts. Hold
  // the first turn even while the issue and receipt tables are still loading.
  let ready!:(value:Deliveries|undefined)=>void
  let queue:Deliveries|undefined
  const startup=new Promise<Deliveries|undefined>(resolve=>{ready=resolve})
  if (settings) ctx.effect(()=>{
    const off=registerScheduleGate(ctx,{
      identify:id=>settings.read().slots.find(s=>s.schedule?.id===id)?.id,
      workspaceId:id=>settings.read().slots.find(s=>s.schedule?.id===id)?.schedule?.workspaceId,
      async accept(d,signal) { return (await startup)?.accept(d,signal) },
      isCurrent:d=>!!queue?.isCurrent(d),
      fail(d,reason) { void startup.then(queue=>queue?.fail(d,reason)) },
    })
    return ()=>{ready(undefined);off()}
  })
  const storage = await openStorage(ctx)
  const events=await openEvents(ctx).catch(()=>undefined)
  const sources=await openSourceStore(ctx).catch(()=>undefined)
  const sessions=new BriefroomSessions(ctx)
  const room = new Newsroom(storage, sessions, editorPrompt, () => {
    if (!settings) throw new Error('无法读取简报设置，请检查存储后再生成。')
    return settings.read()
  },()=>hostLocale(ctx))
  let stopSchedule:(()=>Promise<void>)|undefined
  const library=await openLibrary(ctx,()=>room.getIssues().map(issue=>({...issue,
    stories:issue.stories.map(story=>({...story,eventId:room.eventFor(story.id) ?? story.eventId})),
  }))).catch(()=>undefined)
  ctx.effect(() => async () => {
    await room.close()
    await stopSchedule?.()
    await library?.close()
    await sources?.close()
    await events?.close()
    await storage.close()
  })
  await room.load()
  if(sources) {
    room.attachSources(sources.store)
    registerSourceManagement(ctx,sources.store,room,()=>sourceView(sources.store,room.hasEvidence))
  }
  if (events) {
    await events.reconcile(room.getIssues())
    room.attachEvents(events)
    registerTracking(ctx,events,room,settings)
  }
  registerEditor(ctx,room)
  registerResearch(ctx,room)
  if (library) {
    room.attachLibrary(library)
    const manager=new MemoryManager(library,new MemorySession(ctx,sessions),()=>hostLocale(ctx),()=>room.followedIds())
    await manager.restore().catch(()=>{})
    room.attachManager(manager)
    registerMemory(ctx,library,room)
    registerPersonalization(ctx,room)
  }
  if (settings) {
    registerSettingsTool(ctx,settings,room)
    const receipts=await openReceipts(ctx).catch(()=>undefined)
    if (receipts) {
      const deliveries=new Deliveries(room,settings,receipts.table)
      const disconnect=settings.connect(new ScheduleBridge(ctx,()=>sessions.workspaceId()),deliveries.summary)
      queue=deliveries
      ready(deliveries)
      stopSchedule=async()=>{
        disconnect()
        await deliveries.close()
        await receipts.close()
      }
    }
  }
  ready(undefined)
  ctx.inject(['webServer'], scope => registerHttp(scope,room))
}

async function mountSettings(ctx: Context): Promise<void> {
  // An incompatible settings file must not disable reading published issues.
  const settings = await openSettings(ctx).catch(() => undefined)
  if (settings) ctx.effect(() => () => settings.close())
  ctx.inject(['webServer'], scope => registerSettingsHttp(scope, settings))
  ctx.inject(['tools','sessionController','workspaceRegistry','sessionQuery','agents'], scope => mountNewsroom(scope,settings))
}

export function apply(ctx: Context): void {
  ctx.skills.registerProvider(() => ({
    name: skill.provider,
    list: async () => [{ ...skill, rank, locator: instructions }],
    get: async () => ({ ...skill, content: await readFile(instructions, 'utf8') }),
  }))
  // Profiles without a Session Controller can still load the bundled Skill.
  ctx.inject(['storageDomain'], mountSettings)
}
