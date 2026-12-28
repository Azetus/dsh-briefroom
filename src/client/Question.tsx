import { memo } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { UserMessageBubble } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ArrowUpRight, LoaderCircle, RotateCcw } from 'lucide-react'
import { active } from '../shared.ts'
import type { Exchange, Job } from '../shared.ts'
import { lookup, releaseTime, replyBlocks, webLink } from './reader.ts'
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

export function statusLabel(job: Job, edition = false) {
  switch (job.status) {
    case 'starting': return edition ? '正在准备采编' : '正在发送问题'
    case 'running': return edition ? '正在采编本期' : '正在回答'
    case 'searching': return '正在查证资料'
    case 'waiting': return '等待采编成员回报'
    case 'approval': return '等待你在 DSH 中确认'
    case 'failed': return edition ? '本次采编未完成' : '未能完成回答'
    case 'cancelled': return '已停止'
    case 'completed': return edition ? '已发布' : '已回答'
  }
}

export type QuestionActions = {
  entries: Entries
  onOpen: (id: string) => void
  retry: (item: Exchange) => void
  transfer: (item: Exchange) => void
  busy: boolean
}

export function Question({ item, actions }: { item: Exchange; actions: QuestionActions }) {
  const { entries, onOpen, retry, transfer, busy } = actions
  const { sessionId, status, question, answer, storyIds } = item
  const retryable = status === 'failed' || status === 'cancelled'
  const names = storyIds.map(id => {
    const entry = lookup(id, entries)
    if (!entry) return '原报道不可用'
    const { story, issue, index } = entry
    const edition = item.issueId === issue.id ? '' : [issue.date, issue.edition, releaseTime(issue)].filter(Boolean).join(' ') + ' · '
    return `${edition}第 ${index + 1} 条 · ${story.label}`
  })
  return <section className="br-turn br-question" aria-label="简报追问">
    <UserMessageBubble className="br-reply" aria-label="我的问题">
      <small>{names.length ? names.join('　/　') : '本期简报'}</small>
      <span>{question}</span>
    </UserMessageBubble>
    <div className="br-incoming" aria-busy={active(item) && status !== 'approval'}>
      {answer && replyBlocks(answer).map((text, i) =>
        <div className="br-bubble" key={i}><Formatted text={text}/></div>)}
      {status !== 'completed' && <div role="status" className="br-status">
        {active(item) && status !== 'approval' && <LoaderCircle size={14} className="br-spinner"/>}
        {statusLabel(item)}{item.error && <span>{item.error}</span>}
      </div>}
      <div className="br-story-tools">
        {retryable && <button disabled={busy} onClick={() => retry(item)}><RotateCcw size={14}/>重试</button>}
        {sessionId && <button onClick={() => onOpen(sessionId)}>
          {status === 'approval' ? '前往 DSH 确认' : '在 DSH 中继续'}<ArrowUpRight size={14}/>
        </button>}
        {answer && !active(item) && <button onClick={() => transfer(item)}>转为工作草稿</button>}
      </div>
    </div>
  </section>
}
