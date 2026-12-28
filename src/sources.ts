// Owner-facing projection. Raw tool events and visit identifiers stay on the host.
export interface EvidenceNote {
  reading?:'full'|'partial'|'title'|'blocked'
  role?:'primary'|'independent'|'relay'|'commentary'
  supports?:string
  upstream?:string
}
export interface SourceEvidence {
  at:number
  host:string
  title?:string
  tool:'web_search'|'web_fetch'
  result:'hit'|'success'|'failure'
}
export interface SourceInsight {
  id:string
  text:string
  method?:{when:string;compare:string;against:string}
  at:number
  evidence:SourceEvidence[]
}
export interface SourceChannel {
  id:string
  name:string
  publisher?:string
  identifiers:string[]
  aliases:string[]
  inactive:boolean
  at:number
  observations:SourceEvidence[]
  insights:SourceInsight[]
}
export interface SourceData {
  version:number
  enabled:boolean
  channels:SourceChannel[]
  methods:SourceInsight[]
  unassigned:number
}
export type SourceCommand = {version:number} & (
  | {action:'update';enabled:boolean}
  | {action:'correct';id:string;name:string;publisher?:string;inactive:boolean;identifiers:string[];aliases:string[]}
  | {action:'forget';id:string}
  | {action:'merge';id:string;duplicateId:string}
  | {action:'clear'}
)
