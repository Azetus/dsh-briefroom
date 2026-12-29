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
import { lookup, hasDetails, publishedKey, readingLines, timeline } from './reader.ts'
import type { Turn } from './reader.ts'
import './thread.css'

export type Target = { at: number | 'reply' | 'restore' | 'bottom' }

type Props = {
  issue: Issue; thread: Turn[]; index: number; done: boolean; target: Target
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
  return <section className="br-turn" data-story={overview ? turn.index : undefined}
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
  const { issue, thread, index, done, target, more, next, reread, review, children, exchanges, actions } = props
  const {t}=useLocale()
  const last = thread.length-1
  const count = readingLines(issue,thread[last],t).length
  const rows = timeline(thread, exchanges)
  const [visible, setVisible] = useState(Infinity)
  const { ref, away, track } = useTranscript(publishedKey + '.scroll.' + issue.id, target, visible, exchanges)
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
      <div className="br-transcript" ref={ref} role="log" aria-label={t('reader.chatLog')} tabIndex={0}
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
        {away && rows.length > 1 && <button onClick={props.latest} className="br-latest" aria-label={t('reader.latest')} title={t('reader.latest')}>
          <ArrowDown size={15}/><span>{t('reader.latest')}</span>
        </button>}
        {!away && !done && thread[last].kind === 'more' && thread[last].index !== index &&
          <small>{t('reader.resumeAt',{n:index+1})}</small>}
        {done ? <>
          <Button variant="outline" className="br-native" onClick={reread}><RotateCcw size={15}/>{t('reader.reread')}</Button>
          <Button variant="primary" className="br-native" onClick={review}>{t('reader.reviewIssue')}<ArrowRight size={16}/></Button>
        </> : <>
          {props.skip && !hasDetails(thread,index) && <button className="br-icon" aria-label={t('reader.skip')}
            title={t('reader.skipHint')} onClick={props.skip}><SkipForward size={16}/></button>}
          {!hasDetails(thread,index) && <Button variant="outline" className="br-native" onClick={() => more(index)}>{t('reader.more')}</Button>}
          <Button variant="primary" className="br-native" onClick={next}>{atEnd ? t('reader.finish') : t('reader.next')}<ArrowRight size={17}/></Button>
        </>}
      </div>
      {children}
    </footer>
  </>
}
