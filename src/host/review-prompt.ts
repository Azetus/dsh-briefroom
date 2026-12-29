import { guidance } from '../guidance.ts'
import { messageDictionaries,messageLanguage } from '../messages.ts'

// Also a deny-only marker for replayed native inputs. A matching prefix
// never grants access to observations or authority to write a report.
export const reviewPrefix='briefroom-review-'

export function reviewTitle(locale:string) {
  return 'Briefroom · '+messageDictionaries[messageLanguage(locale)]['messages.reviewerTitle']
}

export function reviewPromptText(runId:string,locale:string) {
  return [
    messageDictionaries[messageLanguage(locale)]['messages.reviewerTask'],
    'briefroom_personalization · action=review · purpose=learn · runId='+runId,
  ].join('\n')
}

export const reviewGuidance=guidance('interest-review') ||
  'Private review guidance unavailable. Keep records private. Skip this review without searching, delegating or reporting changes.'
