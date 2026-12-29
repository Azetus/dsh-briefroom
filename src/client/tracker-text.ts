import { appliesTo, type EventCheck } from '../events.ts'
import type { Translate } from './dictionaries.ts'

function labels(check:EventCheck,ids:string[],prefix?:string) {
  if (!ids.length) return ''
  const names=check.conditionLabels?.filter((_,i)=>ids.includes(check.conditionIds[i])) ?? []
  return [prefix,...names].filter(Boolean).join(' · ')
}

function applicable(check:EventCheck,t:Translate) {
  const ids=check.pendingFor ?? check.conditionIds
  return labels(check,ids,ids.length<check.conditionIds.length?t('reader.checkApplies'):undefined)
}

export function checkSummary(check:EventCheck,multiple:boolean,t:Translate) {
  // A shared summary can still mention a finding that no longer applies.
  if (check.pendingFor && check.pendingFor.length<check.conditionIds.length) return applicable(check,t)
  return multiple && check.conditionLabels?.length===1 ? check.conditionLabels[0]+' · '+check.summary : check.summary
}

export function checkHistory(checks:EventCheck[],t:Translate) {
  // Reader edits also narrow pendingFor. Only an explicit successor means a revision.
  const revised=new Map<string,Set<string>>()
  for (const {replaces,conditionIds} of checks) {
    if (!replaces) continue
    const ids=revised.get(replaces) ?? new Set<string>()
    for (const id of conditionIds) ids.add(id)
    revised.set(replaces,ids)
  }
  return (check:EventCheck)=>{
    const superseded:string[]=[],retired:string[]=[]
    for (const id of check.conditionIds) {
      if (appliesTo(check,id)) continue
      if (revised.get(check.id)?.has(id)) superseded.push(id)
      else retired.push(id)
    }
    return {
      status:[t('reader.check.'+check.kind),check.replaces && t('reader.checkRevision'),
        check.pending?t('reader.pending'):check.reportedStoryId && t('reader.published')].filter(Boolean).join(' · '),
      conditions:applicable(check,t),
      superseded:labels(check,superseded,t('reader.checkSuperseded')),
      retired:labels(check,retired,t('reader.conditionRetired')),
    }
  }
}
