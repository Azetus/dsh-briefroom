import type { Interest } from '../library.ts'
import type { Translate } from './dictionaries.ts'

export function interestStatus(item:Interest,t:Translate) {
  const labels=[t('settings.stage.'+item.stage),t(item.eligible?'settings.eligible':'settings.ineligible')]
  if(item.corrected) labels.push(t('settings.corrected'))
  return labels.join(' · ')
}

export function activityLabel(reason:Interest['reasons'][number],t:Translate) {
  const key=reason.kind==='question' && reason.origin && reason.origin!=='unknown'
    ? 'settings.question.'+reason.origin : 'settings.'+reason.kind
  return reason.against ? t(key)+' · '+t('settings.counterexample') : t(key)
}
