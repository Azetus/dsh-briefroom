import { LibraryService } from '../src/host/library.ts'
import { memoryRecord,type MemoryRecord } from '../src/host/interests.ts'
import type { Published } from '../src/shared.ts'

export function readerLibrary(issues:()=>Published[]=()=>[],clock:()=>number=Date.now) {
  type Domain=ConstructorParameters<typeof LibraryService>[0]
  let prefs:ReturnType<Domain['global']['get']>={
    enabled:true,version:0,imported:[],excluded:[],saved:[],later:[],clearedAt:0,followSaved:true,
  }
  let raw:MemoryRecord|undefined
  const table=(name:string)=>{
    if(name!=='interests') return {get:()=>undefined,put:async()=>{}}
    return {get:()=>raw,async put(_:string,data:unknown){raw=memoryRecord.parse(data)}}
  }
  const library=new LibraryService({
    global:{get:()=>prefs,async set(next){prefs=structuredClone(next)}},
    table:table as Domain['table'],async close(){},
  },issues,clock)
  return {library,stored:()=>structuredClone(raw)}
}
