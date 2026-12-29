import { mkdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

export function workDirectory(): string {
  const home = process.env.DSH_HOME
  const path = home?.trim() ? home : join(homedir(), '.dsh')
  return resolve(/^~([/\\]|$)/.test(path) ? join(homedir(), path.slice(1)) : path, 'Briefroom')
}

export const unavailableDirectory='Briefroom 工作目录不可用，请检查路径和访问权限后重试。'
export const unknownTarget='无法确认 Briefroom 会话的当前目录或执行主机，请稍后重试。'
export const changedTarget='Briefroom 会话的工作目录或执行主机已改变，请检查原生会话。'

function key(path:string) {
  return process.platform==='win32' ? path.toLowerCase() : path
}

// A registry entry survives deletion of its directory. Resolve the nearest
// existing ancestor so a linked DSH_HOME still matches the canonical entry.
async function identity(path:string) {
  let current=resolve(path)
  const suffix:string[]=[]
  for (;;) {
    try {
      const canonical=await realpath(current)
      if (!(await stat(canonical)).isDirectory()) throw new Error(unavailableDirectory)
      return {path:key(join(canonical,...suffix)),missing:!!suffix.length}
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code!=='ENOENT' || dirname(current)===current) throw error
      suffix.unshift(basename(current))
      current=dirname(current)
    }
  }
}

export type DirectoryStatus='ready'|'missing'|'changed'|'unavailable'

export async function directoryStatus(path:string):Promise<DirectoryStatus> {
  if (!path || !isAbsolute(path)) return 'changed'
  try {
    const home=workDirectory()
    const expected=await identity(home)
    const actual=path===home ? expected : await identity(path)
    if (actual.path!==expected.path) return 'changed'
    if (actual.missing!==expected.missing) return 'unavailable'
    return actual.missing ? 'missing' : 'ready'
  } catch { return 'unavailable' }
}

export async function prepareDirectory() {
  const dir=workDirectory()
  try { await mkdir(dir,{recursive:true}) }
  catch { throw new Error(unavailableDirectory) }
  if (await directoryStatus(dir)!=='ready') throw new Error(unavailableDirectory)
  return dir
}

// Never repair a path supplied by a session. Only create our configured path,
// after every independent selector agrees, then re-read the target.
export async function checkDirectories(main:string,cwd:string,repair:boolean) {
  const status=await directoryStatus(main)
  const current=cwd===main ? status : await directoryStatus(cwd)
  if (status==='unavailable' || current==='unavailable') throw new Error(unavailableDirectory)
  if (status==='changed' || current==='changed') return 'changed'
  if (status==='ready' && current==='ready') return 'ready'
  if (!repair || status!==current) throw new Error(unavailableDirectory)
  await prepareDirectory()
  return 'repaired'
}

export interface Workspace {
  id:string
  defaultEnvironmentId:string
  sessionIds:readonly string[]
}
export interface WorkspaceRegistry {
  get(id:string):Workspace|undefined
  resolveBySession(id:string):Workspace|undefined
  environments:{mainDirectory(id:string):string}
  archivedSessionIds:readonly string[]
  create(path:string,title:string):Promise<Workspace>
}

interface DirectoryHost {
  workspaceRegistry:WorkspaceRegistry
  get(name:'workingDirectory'):{get(session:unknown):string;host(session:unknown):unknown}|undefined
}

export async function verifyLiveDirectory(ctx:unknown,agent:{session:unknown},workspaceId:string,repair:boolean) {
  const host=ctx as DirectoryHost
  const read=()=>{
    const registry=host.workspaceRegistry
    const space=registry.get(workspaceId)
    const working=host.get('workingDirectory')
    if (!working || !space) throw new Error(unknownTarget)
    if (working.host(agent.session)) throw new Error(changedTarget)
    return {main:registry.environments.mainDirectory(space.defaultEnvironmentId),cwd:working.get(agent.session)}
  }
  const before=read()
  const state=await checkDirectories(before.main,before.cwd,repair)
  if (state==='changed') throw new Error(changedTarget)
  const after=read()
  if (after.main!==before.main || after.cwd!==before.cwd) throw new Error(changedTarget)
  if (state==='repaired') await verifyLiveDirectory(ctx,agent,workspaceId,false)
}
