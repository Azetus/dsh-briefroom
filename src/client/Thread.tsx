import { useLocale } from './i18n.tsx'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Button, UserMessageBubble, IconLinkOutlineRegular as Link2, IconCheckOutlineMedium as Check,
  IconChevronRightOutlineRegular as ChevronRight, IconClockOutlineRegular as History,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ArrowDown, ArrowRight, MessageCirclePlus, RotateCcw, SkipForward } from 'lucide-react'
import type { Story, Issue } from './issues.ts'
import type { Exchange } from '../shared.ts'
import { Formatted, Question } from './Question.tsx'
import type { QuestionActions } from './Question.tsx'
import { edgeThreshold, focusAt, focusForTurn, lookup, hasDetails, hasStory, publishedKey, readingLines, timeline } from './reader.ts'
import type { Turn } from './reader.ts'
import './thread.css'

export type Target = { at: number | 'reply' | 'restore' | 'bottom' }

type Props = {
  issue: Issue; thread: Turn[]; index: number; done: boolean; target: Target
  focus: number | null; onFocus: (index: number | null) => void
  exchanges: Exchange[]; actions: QuestionActions
  skip?: () => void
  jump: (id: string) => void; source: (story: Story) => void
  bookmark: (story: Story) => ReactNode; select: (story: Story) => void; selected: string[]
  more: (index: number) => void; next: () => void; review: () => void; reread: () => void; latest: () => void
  children: ReactNode
}

function TranscriptItem({ props, turn, previous, visible, skip }: {
  props: Props; turn: Turn; previous?: Turn; visible: number; skip: () => void
}) {
  const { issue, thread, index, done, more, source, selected, select, bookmark, jump } = props
  const {t}=useLocale()
  const story = issue.stories[turn.index]
  const prior = story.previousId && lookup(story.previousId,props.actions.entries)?.story
  const lines = readingLines(issue, turn,t)
  const typing = visible < lines.length
  const overview = turn.kind === 'next' || turn.kind === 'story'
  const historical = done || index !== turn.index
  const quoted = turn.kind === 'more' && (previous?.index !== turn.index || previous.kind === 'finish')
  const picked = selected.includes(story.id)
  return <section className="br-turn" data-story={overview ? turn.index : undefined} data-focus={focusForTurn(issue,turn) ?? 'issue'}
    aria-label={turn.kind === 'finish' ? t('reader.end') : story.title}>
    {turn.kind !== 'story' && <UserMessageBubble className="br-reply" aria-label={t('reader.myReply')}>
      {quoted && <small>{t('reader.story',{n:turn.index+1})} · {story.label ?? story.title}</small>}
      {turn.kind === 'more' ? t('reader.more') : turn.kind === 'next' ? t('reader.next') : t('reader.finish')}
    </UserMessageBubble>}
    <div className="br-incoming">
      {turn.kind !== 'finish' && <div className="br-byline">
        {String(turn.index+1).padStart(2,'0')} · {turn.kind === 'more' ? story.label ?? story.title : story.topic}
        {turn.kind !== 'more' && (story.correction ? ' · '+t('reader.corrected') : story.previousId ? ' · '+t('reader.update') : '')}
      </div>}
      {lines.slice(0,visible).map((line,i) => typeof line === 'string'
        ? <div key={i} className="br-bubble"><Formatted text={line}/></div>
        : <div key={i} className="br-attachment">
          <span className="br-aside"><strong>{line.kind === 'note' ? t('reader.note') : t('reader.correction')}</strong>{line.text}</span>
        </div>)}
      {typing && <button className="br-typing" onClick={skip} aria-label={t('reader.showAll')} title={t('reader.showAll')}>
        <i/><i/><i/>
      </button>}
      {!typing && overview && <>
        {prior && <button className="br-connection" onClick={() => jump(prior.id)}>
          <History size={15}/>{t('reader.previous')} · {prior.label ?? prior.title}<ChevronRight size={15}/></button>}
        <div className="br-story-tools">
          <button onClick={() => source(story)}><Link2 size={15}/>{t('reader.sourceCount',{count:story.sources.length})}</button>
          {bookmark(story)}
          <button aria-pressed={picked} onClick={() => select(story)}>
            {picked ? <Check size={15}/> : <MessageCirclePlus size={15}/>}{picked ? t('reader.selected') : t('reader.addQuestion')}
          </button>
          {historical && !hasDetails(thread,turn.index) &&
            <button className="br-catch-up" onClick={() => more(turn.index)}>{t('reader.expandOld')}</button>}
        </div>
      </>}
    </div>
  </section>
}

// Keep the position independent from the publication cursor. Reading back
// through old replies should never rewind the next-story button.
function useTranscript(props: Props, visible: number) {
  const { issue, target, exchanges, thread, onFocus } = props
  const key = publishedKey + '.scroll.' + issue.id
  const ref = useRef<HTMLDivElement>(null)
  const bottom = useRef(true)
  const top = useRef(0)
  const frame = useRef<number | undefined>(undefined)
  const focused = useRef<number | null | undefined>(undefined)
  const tail = useRef<Element | null>(null)
  const [away, setAway] = useState(false)
  const remember = (node: HTMLDivElement) => {
    top.current = node.scrollTop
    tail.current = node.lastElementChild
    const max = node.scrollHeight - node.clientHeight
    bottom.current = max - node.scrollTop <= edgeThreshold(max)
    setAway(!bottom.current)
  }
  const measure = (node: HTMLDivElement, previous?: number | null) => {
    const origin = node.getBoundingClientRect().top
    const blocks = Array.from(node.querySelectorAll<HTMLElement>(':scope > [data-focus]'), item => {
      const rect = item.getBoundingClientRect()
      return { top: rect.top - origin, bottom: rect.bottom - origin,
        focus: item.dataset.focus === 'issue' ? null : Number(item.dataset.focus) }
    })
    return focusAt({top:node.scrollTop, height:node.clientHeight, total:node.scrollHeight}, blocks, previous)
  }
  const publish = (index: number | null) => {
    if (focused.current === index) return
    focused.current = index
    onFocus(index)
  }
  const track = () => {
    const node = ref.current!
    // An explicit jump wins even if the browser clamps its scroll position.
    if (top.current === node.scrollTop || frame.current !== undefined) return
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined
      if (top.current === node.scrollTop) return
      // A shorter dock can clamp scrollTop before ResizeObserver runs. That
      // layout change must not undo a jump to an explicitly selected story.
      const max = node.scrollHeight - node.clientHeight
      if (top.current > max && node.scrollTop >= max - 1) return
      remember(node)
      publish(measure(node, focused.current))
    })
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
    remember(node)
    publish(typeof at === 'number' ? at : measure(node))
    return () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
      frame.current = undefined
    }
  }, [target, key])
  useLayoutEffect(() => {
    if (!bottom.current || frame.current !== undefined) return
    const node = ref.current!
    const changed = tail.current !== node.lastElementChild
    node.scrollTop = node.scrollHeight
    remember(node)
    if (changed) publish(measure(node))
  }, [visible, exchanges, thread])
  useLayoutEffect(() => {
    const node = ref.current!
    const save = () => {
      try {
        if (bottom.current) sessionStorage.removeItem(key)
        else sessionStorage.setItem(key, String(node.scrollTop))
      } catch { /* Keep the conversation usable without storage. */ }
    }
    const size = new ResizeObserver(() => {
      if (!node.clientHeight || frame.current !== undefined) return
      const max = node.scrollHeight - node.clientHeight
      // Hiding suggestions can enlarge the viewport while reading back. Keep
      // enough room to scroll back to the latest message even after clamping.
      if (!bottom.current && max - node.scrollTop <= edgeThreshold(max)) {
        node.scrollTop = Math.max(0, max - edgeThreshold(max) - 1)
      } else if (bottom.current && node.childElementCount > 1) node.scrollTop = max
      remember(node)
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
  const { issue, thread, index, focus, done, target, more, next, reread, review, children, exchanges, actions } = props
  const {t}=useLocale()
  const last = thread.length-1
  const count = readingLines(issue,thread[last],t).length
  const rows = timeline(thread, exchanges)
  const [visible, setVisible] = useState(Infinity)
  const { ref, away, track } = useTranscript(props, visible)
  const atEnd = index === issue.stories.length-1
  const reviewing = focus !== index || (away && rows.length > 1)
  const expandable = focus !== null && hasStory(thread,focus) && !hasDetails(thread,focus)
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
      <div className="br-transcript" ref={ref} role="log" aria-label={t('reader.chatLog')} tabIndex={0}
        onScroll={track}>
        {rows.map((turn,i) => {
          if ('question' in turn) return <Question key={turn.id} item={turn} actions={actions} focus={focusForTurn(issue,turn)}/>
          const previous = rows[i-1]
          return <TranscriptItem key={turn.kind + turn.index} turn={turn} previous={previous && 'kind' in previous ? previous : undefined}
            props={props} visible={turn === thread[last] ? visible : Infinity} skip={() => setVisible(Infinity)}/>
        })}
      </div>
    </div>
    <footer className="br-dock">
      <div className="br-responses">
        {away && rows.length > 1 && <button onClick={props.latest} className="br-latest" aria-label={t('reader.latest')} title={t('reader.latest')}>
          <ArrowDown size={15}/><span>{t('reader.latest')}</span>
        </button>}
        {!done && !reviewing && props.skip && expandable && <button className="br-icon" aria-label={t('reader.skip')}
          title={t('reader.skipHint')} onClick={props.skip}><SkipForward size={16}/></button>}
        {expandable && <Button variant="outline" className="br-native" onClick={() => more(focus)}>{t('reader.more')}</Button>}
        {done ? <>
          <Button variant="outline" className="br-native" onClick={reread}><RotateCcw size={15}/>{t('reader.reread')}</Button>
          <Button variant="primary" className="br-native" onClick={review}>{t('reader.reviewIssue')}<ArrowRight size={16}/></Button>
        </> : <>
          <Button variant="primary" className="br-native" onClick={next}>
            {atEnd ? t('reader.finish') : reviewing ? t('reader.continueAt',{n:index+2}) : t('reader.next')}<ArrowRight size={17}/>
          </Button>
        </>}
      </div>
      {children}
    </footer>
  </>
}
