import type { SourceCommand, SourceData, SourceEvidence, SourceInsight } from '../sources.ts'
import { dictionaries, type Translate } from './dictionaries.ts'
import { webLink } from './reader.ts'

export function evidenceLabel(item:SourceEvidence,t:Translate) {
  // A successful search is a hit, not a successful page retrieval.
  const key=item.outcome && item.outcome!=='success' ? item.outcome : item.result
  return t('sources.'+key)
}

// Only legacy comparison templates are localized. Open methods and channel
// notes retain the author's wording across UI languages.
export function visibleMethods(methods:SourceInsight[], query:string, t:Translate) {
  const term=query.trim().toLowerCase()
  return methods.map(item=>{
    const {method}=item
    if(!method || item.technique) return item
    const when='sources.tactic.when.'+method.when
    const compare='sources.tactic.evidence.'+method.compare
    const against='sources.tactic.evidence.'+method.against
    if(![when,compare,against].every(key=>Object.hasOwn(dictionaries.en,key))) return item
    const text=t('sources.tactic.format',{when:t(when),compare:t(compare),against:t(against)})
    return {...item,text}
  }).filter(({text,technique,reason})=>{
    const fields=technique ? [technique.when,technique.approach,technique.limitation,...(technique.tags ?? [])] : [text]
    return [reason,...fields].some(value=>value?.toLowerCase().includes(term))
  })
}

export function sourceCorrection(id:string,version:number,form:FormData,active:boolean):SourceCommand | undefined {
  const read=(key:string)=>String(form.get(key) ?? '').trim()
  const lines=(key:string)=>Array.from(new Set(read(key).split(/\r?\n/).map(s=>s.trim()).filter(Boolean)))
  const name=read('name'), publisher=read('publisher'), aliases=lines('aliases'), identifiers=lines('identifiers')
  if(!name || name.length>100 || publisher.length>100 || aliases.length>12 || aliases.some(s=>s.length>100)
    || identifiers.length>8 || identifiers.some(s=>s.length>512 || s.includes('#') || !webLink(s))) return
  return {action:'correct',id,version,name,publisher,aliases,identifiers,inactive:!active}
}

export async function requestSources(command?:SourceCommand,since?:number):Promise<SourceData | undefined> {
  const url='briefroom/sources'+(!command && since!==undefined?'?since='+since:'')
  const res=await fetch(url,{
    method:command?'POST':'GET', credentials:'same-origin', cache:'no-store', signal:AbortSignal.timeout(15000),
    headers:{'X-Briefroom':'1',...(command && {'Content-Type':'application/json'})},
    body:command ? JSON.stringify(command) : undefined,
  })
  if(!command && res.status===204 && since!==undefined) return
  if(res.status===409) throw new Error('sources.conflict')
  if(res.status===400) throw new Error('sources.invalid')
  if(res.status===401 || res.status===403) throw new Error('settings.login')
  if(!res.ok || !res.headers.get('content-type')?.includes('application/json')) throw new Error('sources.unavailable')
  const data=await res.json()
  if(!Number.isInteger(data?.version) || typeof data.enabled!=='boolean' ||
    !Array.isArray(data.channels) || !Array.isArray(data.methods)) throw new Error('sources.unavailable')
  return data
}
