import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

// Each test file runs in its own Node process. Never prepare the reader's home.
export const home=mkdtempSync(join(tmpdir(),'briefroom-test-'))
const prior=process.env.DSH_HOME
process.env.DSH_HOME=home
export const directory=join(home,'Briefroom')
mkdirSync(directory)
after(()=>{
  if (prior===undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME=prior
  rmSync(home,{recursive:true,force:true})
})

export function workspace(members:string[],archive:string[]=[]) {
  const space={id:'desk',sessionIds:members,defaultEnvironmentId:'local'}
  const location={cwd:directory,remote:false,main:directory}
  const workingDirectory={get:()=>location.cwd,host:()=>location.remote ? {id:'remote',cwd:location.cwd} : undefined}
  const workspaceRegistry={
    archivedSessionIds:archive,resolveBySession:(id:string)=>members.includes(id)?space:undefined,
    get:(id:string)=>id===space.id?space:undefined,
    environments:{mainDirectory:()=>location.main},create:async()=>space,
  }
  return {location,workingDirectory,workspaceRegistry}
}
