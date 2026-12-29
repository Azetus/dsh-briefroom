import { watch } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename,dirname } from 'node:path'
import type { BUNDLED_SKILL_RANK, SkillProvider, SkillProviderControl, SkillSummary } from '@deepseek-ai/dsh-skill'
import { directoryStatus,workDirectory } from './host/work-directory.ts'

const descriptions={
  briefroom:'Handle reader requests to start a Briefroom (简报室) news briefing, read or find published stories, explicitly track an event, or manage schedules, editorial preferences, models and memory. Request one edition and leave production to its editor.',
  'briefroom-editorial':'Produce and publish an assigned Briefroom edition as lead editor with a current runId. Plan coverage, delegate research, review evidence, write and submit the issue. Reader requests to start a new edition use briefroom.',
  'briefroom-investigation':'Investigate public information, discover news, verify claims or rumors, trace original statements and compare evidence. Use for independent research, company history, reader questions and delegated investigations. No edition required.',
  'briefroom-event-review':'Reconstruct an event timeline, compare earlier reporting with new evidence and distinguish updates, reposts, reversals or corrections. Assigned editors can record or revise checks and link pending changes.',
  'briefroom-source-learning':'Identify publishers and reusable research lessons. After discovery, compare, confirm or revise investigation methods and channel identities. Only a current lead can consult or contribute Briefroom source memory during research.',
}
const rank:typeof BUNDLED_SKILL_RANK=600
const provider='dsh-briefroom'
// These guides are self-contained. They require no local resource directory
// in the agent's filesystem, including when it uses the global entry remotely.
const skills:SkillSummary[]=Object.entries(descriptions).map(([name,description])=>({
  name,provider,description,source:'bundled',
  invocation:{modelInvocable:true,userInvocable:name==='briefroom'},
}))

export function briefroomSkills(control:SkillProviderControl,base=new URL('../skills/',import.meta.url)):SkillProvider {
  // DSH caches successful catalogs by cwd. The directory may be replaced
  // without its spelling changing, including while a session is closed.
  const dir=workDirectory()
  try {
    const watcher=watch(dirname(dir),{persistent:false,signal:control.signal},(event,file)=>{
      if (event==='rename' && (!file || file.toLowerCase()===basename(dir).toLowerCase())) control.invalidate()
    })
    watcher.on('error',()=>{watcher.close();control.invalidate()})
  } catch { /* A missing or unreadable directory is retried during discovery. */ }
  return {
    name:provider,
    async list({cwd,host,signal}) {
      signal?.throwIfAborted()
      const status=cwd && host===undefined ? await directoryStatus(cwd) : 'changed'
      signal?.throwIfAborted()
      return {
        candidates:skills.filter(s=>s.name==='briefroom' || status==='ready').map(s=>({...s,rank,locator:s.name})),
        complete:status==='ready' || status==='changed',
      }
    },
    async get(candidate,{cwd,host,signal}) {
      signal?.throwIfAborted()
      const skill=skills.find(s=>s.name===candidate.name && s.name===candidate.locator)
      if (!skill) return
      if (skill.name!=='briefroom' && (host!==undefined || !cwd || await directoryStatus(cwd)!=='ready')) {
        control.invalidate()
        return
      }
      try {
        const content=await readFile(new URL(skill.name+'/SKILL.md',base),{encoding:'utf8',signal})
        if (content.trim()) return {...skill,content}
      } catch { signal?.throwIfAborted() }
      return undefined
    },
  }
}
