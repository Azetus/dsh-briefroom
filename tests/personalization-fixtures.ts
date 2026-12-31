import { LibraryService } from '../src/host/library.ts'
import { memoryRecord, type MemoryRecord } from '../src/host/interests.ts'
import type { ReadingProgress } from '../src/library.ts'
import type { Published } from '../src/shared.ts'

export function readerLibrary(issues:()=>Published[]=()=>[]) {
  type Domain = ConstructorParameters<typeof LibraryService>[0]
  let prefs:ReturnType<Domain['global']['get']> = {
    enabled:true,version:0,excluded:[],saved:[],later:[],clearedAt:0,followSaved:true,
  }
  let raw:MemoryRecord|undefined
  const interests = {
    get:()=>raw,
    async put(_:string,data:MemoryRecord){raw=memoryRecord.parse(data)},
  }
  const positions = new Map<string,ReadingProgress>()
  const progress = {
    get:(key:string)=>positions.get(key),
    async put(key:string,value:ReadingProgress){positions.set(key,structuredClone(value))},
  }
  const open = () => new LibraryService({
    global:{get:()=>prefs,async set(next){prefs=structuredClone(next)}},
    table:((name:string)=>name==='interests' ? interests : progress) as Domain['table'],
    async close(){},
  },issues)
  return {library:open(),open,interests,stored:()=>structuredClone(raw)}
}
