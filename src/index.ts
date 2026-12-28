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
  description: 'Briefroom 简报室。查询或修改默认设置、晨晚报时段、选题、编辑要求、写作风格、模型和团队协作。也可生成单期、查询旧刊、追问或执行采编。',
  resourceBase: { kind: 'directory', path: fileURLToPath(directory) },
}

async function mountNewsroom(ctx: Context, settings?: SettingsService): Promise<void> {
  const storage = await openStorage(ctx)
  const room = new Newsroom(storage, new BriefroomSessions(ctx), editorPrompt, () => {
    if (!settings) throw new Error('无法读取简报设置，请检查存储后再生成。')
    return settings.read()
  })
  ctx.effect(() => async () => {
    await room.close()
    await storage.close()
  })
  await room.load()
  registerEditor(ctx,room)
  if (settings) registerSettingsTool(ctx,settings,room)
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
