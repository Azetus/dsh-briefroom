import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Button, UserMessageBubble, IconLinkOutlineRegular as Link2, IconCheckOutlineMedium as Check,
  IconChevronRightOutlineRegular as ChevronRight, IconClockOutlineRegular as History,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ArrowDown, ArrowRight, MessageCirclePlus, RotateCcw } from 'lucide-react'
import { Cover } from './Cover.tsx'
import type { Story, Issue } from './issues.ts'
import type { Exchange } from '../shared.ts'
import { Formatted, Question } from './Question.tsx'
import type { QuestionActions } from './Question.tsx'
import { hasDetails, publishedKey, readingLines, sampleKey, timeline } from './reader.ts'
import type { Turn } from './reader.ts'
import './thread.css'

export type Target = { at: number | 'reply' | 'restore' | 'bottom' }

type Props = {
  issue: Issue; thread: Turn[]; index: number; done: boolean; target: Target
  sample: boolean; exchanges: Exchange[]; actions: QuestionActions
  jump: (id: string) => void; source: (story: Story) => void
  bookmark: (story: Story) => ReactNode; select: (story: Story) => void; selected: string[]
  more: (index: number) => void; next: () => void; review: () => void; reread: () => void; latest: () => void
  children: ReactNode
}

function TranscriptItem({ props, turn, previous, visible, skip }: {
  props: Props; turn: Turn; previous?: Turn; visible: number; skip: () => void
}) {
  const { issue, thread, index, done, more, source, selected, select, bookmark, jump } = props
  const story = issue.stories[turn.index]
  const lines = readingLines(issue, turn, props.sample)
  const typing = visible < lines.length
  const overview = turn.kind === 'next' || turn.kind === 'story'
  const historical = done || index !== turn.index
  const quoted = turn.kind === 'more' && (previous?.index !== turn.index || previous.kind === 'finish')
  const picked = selected.includes(story.id)
  return <section className="br-turn" data-story={overview ? turn.index : undefined}
    aria-label={turn.kind === 'finish' ? '本期读完了' : story.title}>
    {turn.kind !== 'story' && <UserMessageBubble className="br-reply" aria-label="我的回复">
      {quoted && <small>第 {turn.index + 1} 条 · {story.label}</small>}
      {turn.kind === 'more' ? '展开讲讲' : turn.kind === 'next' ? '下一条' : '读完本期'}
    </UserMessageBubble>}
    <div className="br-incoming">
      {turn.kind !== 'finish' && <div className="br-byline">
        {String(turn.index+1).padStart(2,'0')} · {turn.kind === 'more' ? story.label : story.topic}
        {turn.kind !== 'more' && (story.correction ? ' · 已更正' : story.update ? ' · 后续' : '')}
      </div>}
      {lines.slice(0,visible).map((line,i) => typeof line === 'string'
        ? <div key={i} className="br-bubble">{props.sample ? line : <Formatted text={line}/>}</div>
        : <div key={i} className="br-attachment">
          {line.kind === 'art' ? <div className="br-inline-art" role="img" aria-label={story.label + ' · 插画示意'}>
            <Cover scene={story.cover}/><span className="br-caption">插画示意</span>
          </div> : <span className="br-aside"><strong>{line.kind === 'note' ? '编辑手记' : '更正'}</strong>{line.text}</span>}
        </div>)}
      {typing && <button className="br-typing" onClick={skip} aria-label="立即显示全部回复" title="立即显示全部回复">
        <i/><i/><i/>
      </button>}
      {!typing && overview && <>
        {story.link && <button className="br-connection" onClick={() => jump(story.link!.id)}>
          <History size={15}/>{story.link.label}<ChevronRight size={15}/></button>}
        <div className="br-story-tools">
          <button onClick={() => source(story)}><Link2 size={15}/>{story.sources.length} 个来源</button>
          {bookmark(story)}
          <button aria-pressed={picked} onClick={() => select(story)}>
            {picked ? <Check size={15}/> : <MessageCirclePlus size={15}/>}{picked ? '已选中' : '加入追问'}
          </button>
          {historical && !hasDetails(thread,turn.index) &&
            <button className="br-catch-up" onClick={() => more(turn.index)}>展开这条</button>}
        </div>
      </>}
    </div>
  </section>
}

// Keep the position independent from the publication cursor. Reading back
// through old replies should never rewind the next-story button.
function useTranscript(key: string, target: Target, visible: number, exchanges: Exchange[]) {
  const ref = useRef<HTMLDivElement>(null)
  const bottom = useRef(true)
  const [away, setAway] = useState(false)
  const track = (node: HTMLDivElement) => {
    bottom.current = node.scrollHeight - node.clientHeight - node.scrollTop < 24
    setAway(!bottom.current)
  }
  const latest = () => {
    const node = ref.current!
    node.scrollTop = node.scrollHeight
    track(node)
  }
  useLayoutEffect(() => {
    const node = ref.current!
    const { at } = target
    let y = node.scrollHeight
    if (at === 'restore') {
      try {
        const saved = sessionStorage.getItem(key)
        if (saved !== null) y = Number(saved)
        else if (node.querySelectorAll('.br-turn').length === 1) y = 0
      } catch { /* Storage may be disabled. */ }
    } else if (typeof at === 'number') {
      const item = node.querySelector<HTMLElement>(`[data-story="${at}"] .br-incoming`)
      if (item) y = item.getBoundingClientRect().top - node.getBoundingClientRect().top + node.scrollTop - 12
    }
    node.scrollTop = y
    track(node)
  }, [target, key])
  useLayoutEffect(() => {
    if (bottom.current) latest()
  }, [visible, exchanges])
  useLayoutEffect(() => {
    const node = ref.current!
    const save = () => {
      try {
        if (bottom.current) sessionStorage.removeItem(key)
        else sessionStorage.setItem(key, String(node.scrollTop))
      } catch { /* Keep the conversation usable without storage. */ }
    }
    const size = new ResizeObserver(() => {
      if (!node.clientHeight) return
      // A resize should not hide the opening greeting on small screens.
      if (bottom.current && node.querySelectorAll('.br-turn').length > 1) node.scrollTop = node.scrollHeight
      track(node)
    })
    size.observe(node)
    window.addEventListener('pagehide', save)
    return () => {
      save()
      size.disconnect()
      window.removeEventListener('pagehide', save)
    }
  }, [key])
  return { ref, away, track }
}

export function Thread(props: Props) {
  const { issue, thread, index, done, target, more, next, reread, review, children, sample, exchanges, actions } = props
  const last = thread.length-1
  const count = readingLines(issue,thread[last],sample).length
  const rows = timeline(thread, exchanges)
  const [visible, setVisible] = useState(Infinity)
  const { ref, away, track } = useTranscript((sample ? sampleKey : publishedKey) + '.scroll.' + issue.id, target, visible, exchanges)
  const atEnd = index === issue.stories.length-1
  // Persist the complete turn immediately. Only the presentation is timed.
  useLayoutEffect(() => {
    setVisible(target.at === 'reply' && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : Infinity)
  }, [target])
  useEffect(() => {
    if (visible >= count) return
    const timer = setTimeout(() => setVisible(v => v+1), visible === 0 ? 200 : 310)
    return () => clearTimeout(timer)
  }, [visible, count, target])
  return <>
    <div className="br-history">
      <div className="br-transcript" ref={ref} role="log" aria-label="简报对话" tabIndex={0}
        onScroll={event => track(event.currentTarget)}>
        {rows.map((turn,i) => {
          if ('question' in turn) return <Question key={turn.id} item={turn} actions={actions}/>
          const previous = rows[i-1]
          return <TranscriptItem key={turn.kind + turn.index} turn={turn} previous={previous && 'kind' in previous ? previous : undefined}
            props={props} visible={turn === thread[last] ? visible : Infinity} skip={() => setVisible(Infinity)}/>
        })}
      </div>
    </div>
    <footer className="br-dock">
      <div className="br-responses">
        {away && rows.length > 1 && <button onClick={props.latest} className="br-latest" aria-label="回到最新" title="回到最新">
          <ArrowDown size={15}/><span>回到最新</span>
        </button>}
        {!away && !done && thread[last].kind === 'more' && thread[last].index !== index &&
          <small>继续第 {index + 1} 条</small>}
        {done ? <>
          <Button variant="outline" className="br-native" onClick={reread}><RotateCcw size={15}/>再读一遍</Button>
          <Button variant="primary" className="br-native" onClick={review}>回顾本期<ArrowRight size={16}/></Button>
        </> : <>
          {!hasDetails(thread,index) && <Button variant="outline" className="br-native" onClick={() => more(index)}>展开讲讲</Button>}
          <Button variant="primary" className="br-native" onClick={next}>{atEnd ? '读完本期' : '下一条'}<ArrowRight size={17}/></Button>
        </>}
      </div>
      {children}
    </footer>
  </>
}
