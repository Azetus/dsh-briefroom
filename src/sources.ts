// Owner-facing projection. Raw tool events and visit identifiers stay on the host.
export type EvidenceRole='primary'|'independent'|'relay'|'commentary'
export interface EvidenceClaim {
  supports:string
  roles?:EvidenceRole[]
  upstream?:string
}
export interface EvidenceNote {
  reading?:'full'|'partial'|'title'|'blocked'
  role?:EvidenceRole
  supports?:string
  upstream?:string
  claims?:EvidenceClaim[]
}
export interface SourceEvidence {
  at:number
  host:string
  title?:string
  tool:'web_search'|'web_fetch'
  outcome:'success'|'empty'|'http_error'|'tool_error'
}
interface SourceLesson {
  id:string
  revision:number
  reason?:string
  at:number
  groups:SourceEvidence[][]
}
export interface SourceInsight extends SourceLesson {
  text:string
}
export interface SourceMethod extends SourceLesson {
  technique:{when:string;approach:string}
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
  methods:SourceMethod[]
  unassigned:number
}
export type SourceCommand = {version:number} & (
  | {action:'update';enabled:boolean}
  | {action:'correct';id:string;name:string;publisher?:string;inactive:boolean;identifiers:string[];aliases:string[]}
  | {action:'forget';id:string}
  | {action:'merge';id:string;duplicateId:string}
  | {action:'clear'}
)
