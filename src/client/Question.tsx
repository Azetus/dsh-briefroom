import { useLocale, type Translate } from './i18n.tsx'
import { memo } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { UserMessageBubble } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ArrowUpRight, LoaderCircle, RotateCcw } from 'lucide-react'
import { active } from '../shared.ts'
import type { Exchange, TaskState } from '../shared.ts'
import { lookup, issueLabels, replyBlocks, webLink } from './reader.ts'
import type { Entries } from './reader.ts'

// Updates to a streaming answer or draft shouldn't reparse earlier articles.
export const Formatted = memo(function Formatted({ text }: { text: string }) {
  return <div className="br-md">
    <Markdown skipHtml remarkPlugins={[remarkGfm]}
      urlTransform={(url, key) => key === 'href' ? webLink(url) : undefined}
      components={{
        a: ({href, children}) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>,
        img: ({alt}) => <>{alt}</>,
        table: ({children}) => <div className="br-table"><table>{children}</table></div>,
      }}>{text}</Markdown>
  </div>
})

export function statusLabel(t: Translate, job: TaskState, edition = false) {
  switch (job.status) {
    case 'starting': return edition ? t('reader.preparing') : t('reader.sending')
    case 'running': return edition ? t('reader.compiling') : t('reader.answering')
    case 'searching': return t('reader.verifying')
    case 'waiting': return t('reader.waiting')
    case 'approval': return t('reader.approval')
    case 'failed': return edition ? t('reader.editionFailed') : t('reader.answerFailed')
    case 'cancelled': return t('reader.stopped')
    case 'completed': return edition ? t('reader.published') : t('reader.answered')
  }
}

export type QuestionActions = {
  entries: Entries
  onOpen: (id: string) => void
  retry: (item: Exchange) => void
  transfer: (item: Exchange) => void
  busy: boolean
}

export function Question({ item, actions, focus }: { item: Exchange; actions: QuestionActions; focus: number | null }) {
  const {t,locale,message}=useLocale()
  const { entries, onOpen, retry, transfer, busy } = actions
  const { sessionId, status, question, answer, storyIds } = item
  const retryable = status === 'failed' || status === 'cancelled'
  const names = storyIds.map(id => {
    const entry = lookup(id, entries)
    if (!entry) return t('reader.unavailable')
    const { story, issue, index } = entry
    const labels=issueLabels(issue,t,locale)
    const edition = item.issueId === issue.id ? '' : [labels.date, labels.edition, labels.time].filter(Boolean).join(' ') + ' · '
    return edition+t('reader.story',{n:index+1})+' · '+(story.label ?? story.title)
  })
  return <section className="br-turn br-question" data-focus={focus ?? 'issue'} aria-label={t('reader.followUp')}>
    <UserMessageBubble className="br-reply" aria-label={t('reader.myQuestion')}>
      <small>{names.length ? names.join('　/　') : t('reader.thisIssue')}</small>
      <span>{question}</span>
    </UserMessageBubble>
    <div className="br-incoming" aria-busy={active(item) && status !== 'approval'}>
      {answer && replyBlocks(answer).map((text, i) =>
        <div className="br-bubble" key={i}><Formatted text={text}/></div>)}
      {status !== 'completed' && <div role="status" className="br-status">
        {active(item) && status !== 'approval' && <LoaderCircle size={14} className="br-spinner"/>}
        {statusLabel(t,item)}{item.error && <span>{message(item.error)}</span>}
      </div>}
      <div className="br-story-tools">
        {retryable && <button disabled={busy} onClick={() => retry(item)}><RotateCcw size={14}/>{t('reader.retry')}</button>}
        {sessionId && <button onClick={() => onOpen(sessionId)}>
          {status === 'approval' ? t('reader.approve') : t('reader.continueDSH')}<ArrowUpRight size={14}/>
        </button>}
        {answer && !active(item) && <button onClick={() => transfer(item)}>{t('reader.transferQA')}</button>}
      </div>
    </div>
  </section>
}
