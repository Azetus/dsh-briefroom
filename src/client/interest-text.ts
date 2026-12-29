import type { Interest, MemoryData } from '../library.ts'
import type { Translate } from './dictionaries.ts'

export function reviewerState({enabled,reviewer}:Pick<MemoryData,'enabled'|'reviewer'>,t:Translate) {
  const sessionId=reviewer?.sessionId
  const state=!enabled ? 'paused' : !reviewer || (!sessionId && reviewer.status==='idle') ? 'empty' : reviewer.status
  const labels=[t('settings.reviewer.'+state)]
  if(reviewer?.replaceNext) labels.push(t('settings.reviewer.requested'))
  return {sessionId,canReplace:!!sessionId && !reviewer?.replaceNext,status:labels.join(' · ')}
}

export function interestStatus(item:Interest,t:Translate) {
  const labels=[t('settings.stage.'+item.stage),t(item.eligible?'settings.eligible':'settings.ineligible')]
  if(item.corrected) labels.push(t('settings.corrected'))
  return labels.join(' · ')
}

export function activityLabel(reason:Interest['reasons'][number],t:Translate) {
  const key=reason.kind==='question' && reason.origin && reason.origin!=='unknown'
    ? 'settings.question.'+reason.origin : 'settings.'+reason.kind
  return reason.against ? t(key)+' · '+t(reason.resolved?'settings.resolvedCounter':'settings.counterexample') : t(key)
}
