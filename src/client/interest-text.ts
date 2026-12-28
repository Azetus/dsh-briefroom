import type { Interest } from '../library.ts'
import type { Translate } from './dictionaries.ts'

export function interestStatus(item:Interest,t:Translate) {
  const signal=item.corrected ? 'corrected' :
    item.confidence==='较高' ? 'strong' : item.confidence==='较弱' ? 'weak' : 'observing'
  return [t(item.eligible?'settings.eligible':'settings.ineligible'),t('settings.'+signal)].join(' · ')
}

export function activityLabel(reason:Interest['reasons'][number],t:Translate) {
  if(reason.kind==='question' && reason.origin && reason.origin!=='unknown') {
    return t('settings.question.'+reason.origin)
  }
  return t('settings.'+reason.kind)
}
