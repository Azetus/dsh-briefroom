import { directory } from './workspace-fixture.ts'
export { directory }

export function registryFixture(id:string) {
  const spaces=[{id,defaultEnvironmentId:'env',sessionIds:['editor']}]
  return {
    spaces,
    archivedSessionIds:[] as string[],
    get:(id:string)=>spaces.find(s=>s.id===id),
    environments:{mainDirectory:(_id:string)=>directory},
  }
}
