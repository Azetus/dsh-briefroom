import { useLocale, type Translate } from './i18n.tsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  IconSendOutlineMedium, IconPlusOutlineMedium as Plus, IconCloseOutlineRegular as X,
  IconCheckOutlineMedium as Check, IconChevronDownOutlineRegular as ChevronDown,
  IconChevronLeftOutlineRegular as ChevronLeft, IconFlatListOutlineRegular as List,
  IconLayersOutlineRegular as Layers, IconClockOutlineRegular as History,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  ArrowRight, ArrowUpRight, Bookmark, BookmarkCheck, LoaderCircle, LockKeyhole, MessageCircle, MoonStar,
  Clock, ThumbsDown, Newspaper, Radar, RotateCcw, Settings as SettingsIcon, Square, Sun, Sunrise,
} from 'lucide-react'
import { useLibrary } from './use-library.ts'
import { active, canRetryEdition } from '../shared.ts'
import type { BriefroomProps, Exchange } from '../shared.ts'
import { statusLabel } from './Question.tsx'
import { Tracker } from './Tracker.tsx'
import { Citation } from './Citation.tsx'
import type { Issue, Story } from './issues.ts'
import {
  compose, editionProgress, expand, hasStory, hasUpstream, latestPlace, listStories, lookup, move, publishedKey, questionLimit, questionMemory,
  issueLabels, restore, resume, selectionLimit, step, toggle, webLink,
} from './reader.ts'
import type { Entries, Place, Reader } from './reader.ts'
import './app.css'
import { Thread } from './Thread.tsx'
import { Settings, settingsSection } from './Settings.tsx'
import type { Target } from './Thread.tsx'

type Overlay = 'issues' | 'choose' | {tracker:true;storyId?:string} | null
const number = (i: number) => String(i+1).padStart(2, '0')

function Wordmark() {
  return <div className="br-wordmark">
    <svg width="31" height="30" viewBox="0 0 32 30" aria-hidden="true">
      <path d="M3 7L23 1L28 22L8 28Z" fill="var(--br-mark)"/>
      <path d="M2 7Q2 5 4 5H26V23Q26 26 28 26H5Q2 26 2 23Z" fill="var(--br-ink)" stroke="var(--br-top)" strokeWidth="1.4"/>
      <path d="M27 10H30V23Q30 25 28.6 25T27 23Z" fill="var(--br-ink)"/>
      <path d="M7 11H21M7 15H21M7 19H15" stroke="var(--br-top)" strokeWidth="2"/>
    </svg>
    <span>Briefroom</span>
  </div>
}

function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const {t}=useLocale()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog ref={ref} className="br-dialog" aria-label={title}
    onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="br-sheet">
      <div className="br-row br-sheet-title">
        <strong>{title}</strong><button type="button" className="br-icon" aria-label={t('reader.close')} onClick={close}><X size={19}/></button>
      </div>
      {children}
    </div>
  </dialog>
}

function Sources({ story }: { story: Story }) {
  const {t}=useLocale()
  return <>
    {story.sources.map((s,i) => {
      const href = webLink(s.href)
      const info = <><span><small>{s.publisher}</small><strong>{s.title}</strong></span>
        {s.restricted && <em><LockKeyhole size={14}/> {t('reader.restricted')}</em>}</>
      return <Citation key={i} note={s}>
        {href ? <a className="br-line" href={href} target="_blank" rel="noopener noreferrer">{info}<ArrowUpRight size={18}/></a>
          : <div className="br-line">{info}</div>}
      </Citation>
    })}
    {hasUpstream(story.sources) && <p className="br-help">{t('reader.upstreamHint')}</p>}
    {story.sources.some(s => s.restricted) &&
      <p className="br-help">{t('reader.restrictedHint')}</p>}
  </>
}

function saveButton(t: Translate, story: Story, saved: string[], onSave: (id: string) => void) {
  const active = saved.includes(story.id)
  return <button className="br-icon br-bookmark" aria-pressed={active} aria-label={active ? t('reader.unbookmark') : t('reader.bookmark')}
    title={active ? t('reader.unbookmark') : t('reader.bookmark')} onClick={() => onSave(story.id)}>
    <Bookmark size={18} fill={active ? 'currentColor' : 'none'}/>
  </button>
}

function Draft({ reader, change, current, toggleId, choose, entries, submit, transfer, pending, waiting, cancel, onOpen }:{
  reader: Reader; change: (delta: Pick<Reader,'draft'|'selected'>, suggestion?:string) => void; current?: Story
  toggleId: (id: string) => void; choose: () => void
  entries: Entries; submit: () => void; transfer: () => void; pending?: Exchange
  waiting: boolean; cancel: () => void; onOpen: (id: string) => void
}) {
  const {t,locale}=useLocale()
  const { draft, selected } = reader
  const text = useRef<HTMLTextAreaElement>(null)
  const focus = selected.length === 1 ? lookup(selected[0], entries)?.story : current
  const suggestions = selected.length > 1 ? [t('reader.related'), t('reader.updates')] : focus?.questions
  const ids = selected.length || !current ? selected : [current.id]
  const ready = !!draft.trim() && draft.length <= questionLimit && !waiting && !pending
  return <section className="br-draft" aria-label={t('reader.draft')}>
    {suggestions && <div className="br-suggest">
      <span><MessageCircle size={15}/> {t('reader.ask')}</span>
      {suggestions.map((q,i) => <button key={i} onClick={() => {
        change({ draft: draft && !draft.includes(q) ? draft.trimEnd() + ' ' + q : draft || q,
          selected: ids }, q)
        text.current?.focus()
      }}>{q}</button>)}
    </div>}
    <div className="br-box">
      {selected.length > 0 && <div className="br-chips">
        {selected.map(id => {
          const item = lookup(id, entries)
          if (!item) return null
          const {story, index, issue} = item
          const labels=issueLabels(issue,t,locale)
          return <button key={id} onClick={() => toggleId(id)} aria-label={t('reader.remove',{title:story.label ?? story.title})}>
            {issue.id !== reader.place.issueId && <>{labels.date} {labels.time}</>} {labels.edition} {number(index)} · {story.label ?? story.title}<X size={13}/>
          </button>
        })}
      </div>}
      <div className="br-write">
        <button className="br-add br-icon" onClick={choose} title={t('reader.pick')} aria-label={t('reader.pick')}><Plus size={18}/></button>
        <textarea aria-label={t('reader.editQuestion')} rows={1} placeholder={selected.length ? t('reader.askSelected') :
          current ? t('reader.askAbout',{title:current.label ?? current.title}) : t('reader.askIssue')}
          value={draft} ref={text}
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey ||
              e.nativeEvent.isComposing || e.keyCode === 229) return
            e.preventDefault()
            if (!e.repeat && ready) submit()
          }}
          onChange={e => {
            const value = e.currentTarget.value
            change({draft: value, selected: value && !draft ? ids : selected})
          }}/>
        {draft && <button className="br-icon" aria-label={t('reader.clearDraft')} title={t('reader.clearDraft')} onClick={() => change({ draft: '', selected: [] })}><X size={15}/></button>}
        {pending ? <button className="br-send" disabled={waiting} onClick={event => { if (event.detail <= 1) cancel() }} title={t('reader.stopAnswer')} aria-label={t('reader.stopAnswer')}>
          <Square size={12} fill="currentColor"/>
        </button> : <button className="br-send" disabled={!ready} onClick={submit}
          title={t('reader.send')+' (Enter)'} aria-label={t('reader.send')}>
          <IconSendOutlineMedium size={17}/>
        </button>}
      </div>
    </div>
    <div className="br-fine" role="status">
      {draft.length > questionLimit ? t('reader.tooLong',{max:questionLimit}) : pending
        ? pending.status === 'approval' && pending.sessionId
          ? <button onClick={() => onOpen(pending.sessionId!)}>{t('reader.approve')} <ArrowUpRight size={13}/></button>
          : statusLabel(t,pending)
        : waiting ? t('reader.sending') : <span className="br-key-hint">{t('reader.keyHint')}</span>}
      {!pending && <button onClick={transfer}>{t('reader.transfer')} <ArrowUpRight size={13}/></button>}
    </div>
  </section>
}

function diagnostic(text:string, t:Translate, message:(text:string)=>string) {
  return text.startsWith('reader.') ? t(text) : message(text)
}

function useAction() {
  const lock = useRef(false)
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const run = async (task: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true
    setWaiting(true)
    setError('')
    try { await task() }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally {
      lock.current = false
      setWaiting(false)
    }
  }
  return { run, waiting, error, setError }
}

function stored(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}

interface RoomMode { hidden:boolean; configure:(button:HTMLButtonElement)=>void }

function FirstIssue({onGenerate,onCancel,onOpen,snapshot,error,hidden,configure}:BriefroomProps & RoomMode) {
  const {t,locale,message}=useLocale()
  const [tracking,setTracking]=useState(false)
  const {edition}=snapshot
  const editing=useAction()
  const running=active(edition)
  const attempt=edition?.attemptId
  return <div className="br-room" lang={locale} inert={hidden}>
    <header className="br-mast">
      <Wordmark/>
      <nav>
        <button aria-label={t('reader.tracking')} title={t('reader.tracking')} onClick={()=>setTracking(true)}><Radar size={17}/>{t('reader.tracking')}</button>
        <button className="br-icon" aria-label={t('reader.settings')} title={t('reader.settings')} onClick={e=>configure(e.currentTarget)}><SettingsIcon size={17}/></button>
      </nav>
    </header>
    <main className="br-welcome">
      <div className="br-welcome-icon">{running?<LoaderCircle className="br-spinner" size={29}/>:<Newspaper size={29}/>}</div>
      <h1>{running?t('reader.starting'):t('reader.welcome')}</h1>
      <p role="status">{running && edition ? statusLabel(t,edition,true) + editionProgress(edition,t)
        : t('reader.intro')}</p>
      {(editing.error || error || edition?.error) && <p role="alert">{diagnostic(editing.error || error || edition?.error || '',t,message)}</p>}
      <div>
        {running && attempt ? <button onClick={()=>editing.run(()=>onCancel(attempt))} disabled={editing.waiting}>{t('reader.stopEdition')}</button>
          : <button className="br-main" disabled={editing.waiting} onClick={()=>editing.run(()=>onGenerate())}>{t('reader.generate')}<ArrowRight size={16}/></button>}
        {canRetryEdition(edition) && attempt && <button disabled={editing.waiting} onClick={()=>editing.run(()=>onGenerate(attempt))}>{t('reader.retryEdition')}</button>}
        {edition?.sessionId && <button onClick={()=>onOpen(edition.approvalSessionId ?? edition.sessionId!)}>
          {edition.status==='approval'?t('reader.review'):t('reader.viewEditor')}<ArrowUpRight size={15}/></button>}
        {!edition && <button onClick={e=>configure(e.currentTarget)}>{t('reader.preferences')}</button>}
      </div>
    </main>
    {tracking && <Sheet title={t('reader.events')} close={()=>setTracking(false)}><Tracker/></Sheet>}
  </div>
}

export function BriefroomApp(props: BriefroomProps) {
  const [settings,setSettings] = useState(() => !!settingsSection(location.hash))
  const opener = useRef<HTMLButtonElement | null>(null)
  const back = () => {
    setSettings(false)
    if (location.hash.startsWith('#briefroom/settings')) history.replaceState(history.state,'','#briefroom')
    requestAnimationFrame(() => opener.current?.focus({preventScroll:true}))
  }
  const published = props.snapshot.issues
  const mode={hidden:settings,configure:(button:HTMLButtonElement)=>{opener.current=button;setSettings(true)}}
  return <div className="br-frame">
    {published.length ? <ReadingRoom {...props} {...mode} catalog={published}/> : <FirstIssue {...props} {...mode}/>}

    {settings && <Settings onBack={back} onOpen={props.onOpen} onGenerate={props.onGenerate} generating={active(props.snapshot.edition)}/>}
  </div>
}

function EditionIcon({ issue }: { issue: Issue }) {
  return issue.edition === '晨报' ? <Sunrise size={25}/> : issue.edition === '午报' ? <Sun size={24}/> : <MoonStar size={24}/>
}

function ReadingRoom({onAsk, onQuestion, onOpen, onGenerate, onCancel, onRead, error, snapshot, catalog, hidden, configure}:
  BriefroomProps & RoomMode & {catalog: Issue[]}) {
  const {t,locale,message}=useLocale()
  const key = publishedKey
  const [reader, setReader] = useState(() => restore(stored(key),catalog))
  const memory=useLibrary(reader,setReader,catalog)
  const inserted=useRef<string[]|undefined>(undefined)
  const hasDraft=!!reader.draft
  useEffect(()=>{
    if(!memory.enabled || !hasDraft) inserted.current=undefined
  },[memory.enabled,hasDraft])
  const [laterView,setLaterView]=useState(false)
  const editing = useAction()
  const asking = useAction()
  const [overlay, setOverlay] = useState<Overlay>(null)
  const [source, setSource] = useState<Story | null>(null)
  const [target, setTarget] = useState<Target>({ at:'restore' })
  const [back, setBack] = useState<{place: Place; y: number} | null>(null)
  const [storageError, setStorageError] = useState(false)
  const room = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const { place, saved, selected } = reader
  const { view, index } = place
  const issue = catalog.find(it => it.id === place.issueId)!
  const publication=snapshot.issues.find(i=>i.id===issue.id)
  const unread=!hidden && !overlay && !source && view!=='saved' && publication && !publication.readAt ? issue.id : undefined
  useEffect(()=>{
    if (!unread || !onRead) return
    let timer:ReturnType<typeof setTimeout>
    const visible=()=>{
      clearTimeout(timer)
      if (document.visibilityState==='visible') timer=setTimeout(()=>{void onRead(unread).catch(()=>{})},1000)
    }
    visible()
    document.addEventListener('visibilitychange',visible)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',visible)}
  },[unread,onRead])
  const allStories = useMemo(() => listStories(catalog), [catalog])
  const exchanges = useMemo(() => snapshot.exchanges.filter(it => it.issueId === issue.id), [snapshot.exchanges, issue.id])
  const pending = exchanges.find(active)
  const approval = snapshot.exchanges.find(it => it.issueId !== issue.id && it.status === 'approval' && it.sessionId)
  const { edition } = snapshot
  const generating = active(edition) || editing.waiting
  const newest = snapshot.issues[0]
  const labels=issueLabels(issue,t,locale)
  const latestLabel=newest && issueLabels(newest,t,locale)
  const finishing = active(edition) && !!newest && newest.id===edition?.id
  const pinned=laterView ? memory.later : saved
  const items = view === 'saved' ? allStories.filter(it => pinned.includes(it.story.id))
    : allStories.filter(it => it.issue.id === issue.id)
  const change = (patch: Partial<Reader>) => setReader(old => ({ ...old, ...patch }))
  const changeDraft = (patch: Pick<Reader,'draft'|'selected'>, suggestion?:string) => {
    if(memory.enabled && patch.draft.trim()) {
      if(!reader.draft.trim()) inserted.current=[]
      if(suggestion && inserted.current && !inserted.current.includes(suggestion)) inserted.current.push(suggestion)
    }
    change(patch)
  }
  const toggleId = (id: string) => {
    if (!selected.includes(id) && selected.length >= selectionLimit) {
      setOverlay('choose')
      return
    }
    change({selected: toggle(selected, id)})
  }
  const onSave = (id: string) => change({saved: toggle(saved, id)})
  const controls=(item:Story)=>{
    const later=memory.later.includes(item.id)
    const label=later?t('reader.removeLater'):t('reader.later')
    const excluded=memory.excluded.includes(item.topic)
    const less=excluded?t('reader.lessDone'):t('reader.less',{topic:item.topic})
    return <span className="br-story-options">
      {saveButton(t,item,saved,onSave)}
      <button className="br-icon" aria-label={label} title={label} aria-pressed={later}
        onClick={()=>memory.toggleLater(item.id)}><Clock size={17}/></button>
      <button className="br-icon" aria-label={t('reader.trackStory')} title={t('reader.trackStory')} onClick={()=>setOverlay({tracker:true,storyId:item.id})}><Radar size={17}/></button>
      {memory.enabled && <button className="br-icon" title={less} aria-label={less} aria-pressed={excluded}
        disabled={excluded} onClick={()=>memory.less(item.id)}><ThumbsDown size={16}/></button>}
    </span>
  }
  const thread = reader.threads[issue.id]
  const go = (next: Place, remember = false, at: Target['at'] = 'restore', y = 0) => {
    setBack(remember ? { place, y: list.current?.scrollTop ?? 0 } : null)
    setTarget({ at })
    setReader(move(reader, next, at === 'restore' ? 'resume' : 'jump', catalog))
    setOverlay(null)
    if (next.view === 'overview' || next.view === 'saved') {
      requestAnimationFrame(() => { if (list.current) list.current.scrollTop = y })
    }
  }
  const returnTo = () => {
    go(back?.place ?? resume(reader, issue), false, 'restore', back?.y)
  }
  const jump = (id: string) => {
    const target = lookup(id, allStories)
    if (!target) return
    go({ issueId: target.issue.id, index: target.index, view: 'story' }, true, target.index)
  }
  const navigate = (delta: 1 | -1) => {
    const next = step(reader,delta,catalog)
    if (next === reader) return
    const appended = next.threads[issue.id].length > thread.length
    setTarget({ at: appended ? 'reply' : next.place.view === 'finish' ? 'bottom' : next.place.index })
    setReader(next)
  }
  const more = (i: number) => {
    setTarget({at:'reply'})
    setReader(old => expand(old, i))
  }
  const latest = () => {
    setTarget({ at:'bottom' })
    setReader(move(reader, latestPlace(issue,thread), 'jump', catalog))
  }
  const switchIssue = (it: Issue) => {
    asking.setError('')
    go(resume(reader,it))
  }
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(reader)) }
    catch { setStorageError(true) }
  }, [key, reader])
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (hidden || !room.current?.getClientRects().length || overlay || source || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.repeat) return
      const node = e.target as HTMLElement | null
      if (node?.closest('input,textarea,select,[contenteditable="true"],[role="textbox"]')) return
      if (node && node !== document.body && !room.current.contains(node)) return
      if ((view === 'story' || (view === 'finish' && e.key === 'ArrowLeft')) && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault()
        navigate(e.key === 'ArrowRight' ? 1 : -1)
      }
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  })
  const close = () => { setOverlay(null); setSource(null) }
  const over = view === 'overview'
  const done = view === 'finish'
  const library = view === 'saved'
  const chat = !over && !library
  const replyTo = reader.context[issue.id]?.replyTo ?? (done ? undefined : index)
  const current = chat && replyTo !== undefined ? issue.stories[replyTo] : undefined
  const submit = (repeat?: Exchange) => {
    if (pending || asking.waiting) return
    const question = repeat?.question ?? reader.draft.trim()
    const storyIds = repeat?.storyIds ?? selected
    if (!question || question.length > questionLimit) return
    void asking.run(async () => {
      if (!chat) go(resume(reader, issue), true, 'bottom')
      else setTarget({ at:'bottom' })
      const focusId=repeat ? repeat.focusId : !storyIds.length ? current?.id : undefined
      await onQuestion({ issueId: issue.id, storyIds, question, ...(focusId && {focusId}), after: thread.length,
        ...questionMemory(memory.memoryVersion,question,inserted.current,repeat) })
      // A delayed acknowledgement must not discard a newer draft or selection.
      if (!repeat) setReader(old => old.draft === reader.draft && old.selected === selected
        ? { ...old, draft:'', selected:[] } : old)
    })
  }
  const transfer = (item?: Exchange) => {
    const ids = item?.storyIds ?? (selected.length || !current || reader.draft ? selected : [current.id])
    const text = item ? [t('reader.readerQuestion'),item.question,'',t('reader.editorAnswer'),item.answer].join('\n') : reader.draft
    onAsk(compose(ids, text, catalog, issue, t, locale))
  }
  const draft = <Draft reader={reader} change={changeDraft} current={current} entries={allStories} toggleId={toggleId}
    choose={() => setOverlay('choose')} transfer={() => transfer()} submit={() => submit()} pending={pending}
    waiting={asking.waiting} onOpen={onOpen} cancel={() => pending && asking.run(() => onCancel(pending.id))}/>
  const generate = () => { if (!generating) void editing.run(onGenerate) }
  const fault = error || editing.error || asking.error

  return <div className={chat ? 'br-room br-reader br-chat' : 'br-room br-reader'} lang={locale} ref={room} inert={hidden}>
    <header className="br-mast">
      <Wordmark/>
      <nav>
        <button className="br-generate" aria-label={t('reader.generate')} title={t('reader.generateDefault')} disabled={generating} onClick={generate}>
          {generating ? <LoaderCircle size={16} className="br-spinner"/> : <Newspaper size={16}/>}{generating ? t('reader.generating') : t('reader.generate')}
        </button>
        <button aria-label={t('reader.switch')} onClick={() => setOverlay('issues')}><History size={16}/>{t('reader.switch')}<ChevronDown size={14}/></button>
        <button aria-label={t('reader.tracking')} title={t('reader.tracking')} onClick={()=>setOverlay({tracker:true})}><Radar size={17}/>{t('reader.tracking')}</button>
        <button aria-label={t('reader.saved')} aria-pressed={library} onClick={() => library ? returnTo() : go({...place, view:'saved'},true)}>
          <Bookmark size={16} fill={library ? 'currentColor' : 'none'}/>{t('reader.saved')}
        </button>
        <button className="br-icon" aria-label={t('reader.settings')} title={t('reader.settings')} onClick={e=>configure(e.currentTarget)}><SettingsIcon size={17}/></button>
      </nav>
    </header>
    <main className="br-body">
      {edition && edition.status !== 'completed' ? <div className="br-notice" role="status">
        <span>{finishing && edition.status!=='approval' ? t('reader.finishing') : statusLabel(t,edition,true)}
          {edition.configuration.slotName && ' · '+edition.configuration.slotName}
          {active(edition) && edition.environment && <>
            {' · '+edition.environment.model+(edition.environment.effort ? ' / '+edition.environment.effort : '')}
            {editionProgress(edition,t)}
            {edition.environment.notice && <small>{message(edition.environment.notice)}</small>}
          </>}
          {edition.error && ' · ' + message(edition.error)}</span>
        {finishing && newest.id!==issue.id && <button onClick={()=>switchIssue(newest)}>{t('reader.open')}<ArrowRight size={14}/></button>}
        {edition.sessionId && <button onClick={() => onOpen(edition.approvalSessionId ?? edition.sessionId!)}>
          {edition.status === 'approval' ? t('reader.review') : t('reader.viewEditor')}<ArrowUpRight size={14}/></button>}
        {active(edition) ? <button disabled={editing.waiting} onClick={() => editing.run(() => onCancel(edition.attemptId))}>{finishing?t('reader.stopFinishing'):t('reader.stopEdition')}</button>
          : canRetryEdition(edition) && <button disabled={generating} title={t('reader.retryHint')} onClick={() => editing.run(() => onGenerate(edition.attemptId))}>
            <RotateCcw size={14}/>{t('reader.retryEdition')}</button>}
      </div> : newest && newest.id !== issue.id && <div className="br-notice" role="status">
        <span>{t('reader.publishedNotice',{issue:latestLabel.date+' · '+latestLabel.edition+' '+latestLabel.time})}</span>
        <button onClick={() => switchIssue(newest)}>{t('reader.openLatest')}<ArrowRight size={14}/></button>
      </div>}
      {approval?.sessionId && <div className="br-notice" role="status">
        <span>{t('reader.otherApproval')}</span>
        <button onClick={() => onOpen(approval.sessionId!)}>{t('reader.approve')}<ArrowUpRight size={14}/></button>
      </div>}
      {fault && <div className="br-notice" role="alert"><span>{diagnostic(fault,t,message)}</span>
        {!error && <button aria-label={t('reader.dismiss')} onClick={() => { asking.setError(''); editing.setError('') }}><X size={15}/></button>}
      </div>}
      {(back || library) && <button className="br-back" onClick={returnTo}>
        <ChevronLeft size={16}/>{back?.place.view === 'saved' ? t('reader.backSaved') : back?.place.view === 'overview' ? t('reader.backOverview') : t('reader.backReading')}
      </button>}
      {memory.error && <div className="br-notice" role="status">{message(memory.error)}</div>}
      {storageError && <div role="status">{t('reader.storageError')}</div>}
      <section className="br-row br-heading">
        <div>
          <h1>{library ? laterView ? <><Clock/>{t('reader.later')}</> : <><BookmarkCheck/>{t('reader.saved')}</> : <>
            <EditionIcon issue={issue}/>
            {labels.date} · {labels.edition}
          </>}</h1>
          <div className="br-meta">{library ? t('reader.total',{count:items.length}) :
            <>{labels.day} {labels.time}<b/> {t('reader.storyCount',{count:issue.stories.length})} <b/> {t('reader.minutes',{count:issue.minutes})}</>}
          </div>
          {!library && publication?.coverage?.map((c,i,windows)=>{
            if (windows.findIndex(w=>w.from===c.from && w.through===c.through && w.timeZone===c.timeZone)!==i) return null
            const date=new Intl.DateTimeFormat(locale,{timeZone:c.timeZone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
            return <div className="br-meta" key={c.taskId+c.scheduledAt}>{t('reader.coverage',{range:date.formatRange(new Date(c.from),new Date(c.through))})} · {c.timeZone}</div>
          })}
        </div>
        {library ? <div className="br-mode" role="group" aria-label={t('reader.categories')}>
          <button aria-pressed={!laterView} onClick={()=>setLaterView(false)}>{t('reader.bookmarks')}</button>
          <button aria-pressed={laterView} onClick={()=>setLaterView(true)}>{t('reader.later')}</button>
        </div> : <div className="br-mode" role="group" aria-label={t('reader.mode')}>
          <button aria-pressed={!over} onClick={() => { if (over) go(resume(reader, issue)) }}><Layers size={15}/>{t('reader.chat')}</button>
          <button aria-pressed={over} onClick={() => { if (!over) go({...place, view:'overview'}) }}><List size={16}/>{t('reader.overview')}</button>
        </div>}
      </section>
      {!library && !over && <div className="br-progress" aria-label={t('reader.progress')}>
        <div>{issue.stories.map((item,i) => <button key={item.id} title={item.title}
          aria-label={t('reader.story',{n:i+1})+' · '+item.title} aria-current={i === index && !done ? 'step' : undefined}
          onClick={() => go({...place, index:i, view:'story'}, false, i)} data-lit={hasStory(thread,i)}/>)}</div>
        <span aria-live="polite">{number(index)} <em>/ {number(issue.stories.length-1)}</em></span>
      </div>}
      {chat && <Thread key={issue.id} issue={issue} thread={thread} index={index} done={done}
        exchanges={exchanges} actions={{ entries: allStories, onOpen, retry: submit, transfer, busy: !!pending || asking.waiting }}
        target={target} jump={jump} source={setSource} more={more} next={() => navigate(1)} latest={latest}
        bookmark={controls}
        skip={memory.enabled ? ()=>{memory.skip(issue.stories[index].id);navigate(1)} : undefined}
        select={item => toggleId(item.id)} selected={selected}
        review={() => go({...place, view:'overview'})}
        reread={() => go({...place, index:0, view:'story'}, false, 0)}>
        {draft}
      </Thread>}
      {!chat && <div className="br-list" ref={list} tabIndex={0} role="region"
        aria-label={t(library ? laterView ? 'reader.later' : 'reader.saved' : 'reader.overview')}>
        {over && issue.greeting?.trim() && <p className="br-overview-intro">{issue.greeting}</p>}
        <section className="br-paper br-stack">
          {!items.length && <div className="br-empty">{laterView ? <Clock size={36}/> : <Bookmark size={36}/>}
            <h2>{laterView?t('reader.emptyLater'):t('reader.emptySaved')}</h2>
            <p>{laterView?t('reader.hintLater'):t('reader.hintSaved')}</p>
            <button className="br-main" onClick={returnTo}>{t('reader.continue')} <ArrowRight size={16}/></button></div>}
          {items.map(({story:entry, index:i, issue:edition}) => {
            const savedLabel=library && issueLabels(edition,t,locale)
            return <div key={entry.id} className="br-preview">
              <button className="br-preview-link" onClick={() => jump(entry.id)}>
                <span><small>{savedLabel ? savedLabel.date+' '+savedLabel.edition : number(i)} · {entry.topic}
                  {entry.correction ? ' · '+t('reader.corrected') : entry.previousId ? ' · '+t('reader.update') : ''}</small>
                  <strong>{entry.title}</strong><span>{entry.intro}</span>
                </span>
              </button>
              {controls(entry)}
            </div>
          })}
        </section>
      </div>}
      {!chat && items.length > 0 && <footer className="br-dock">{draft}</footer>}
    </main>
    {overlay && typeof overlay==='object' && <Sheet title={t('reader.events')} close={close}>
      <Tracker storyId={overlay.storyId} jump={jump}/>
    </Sheet>}
    {overlay === 'issues' && <Sheet title={t('reader.switch')} close={close}>
      {snapshot.issues.map(it => {
        const {date,edition,time,day}=issueLabels(it,t,locale)
        const sessionId = 'sessionId' in it && it.sessionId
        return <div key={it.id} className="br-issue-row">
          <button className="br-line" onClick={() => switchIssue(it)}>
            <EditionIcon issue={it}/>
            <span><strong>{date} · {edition} {time}</strong>
              <small>{day} · {t('reader.storyCount',{count:it.stories.length})} · {t('reader.minutes',{count:it.minutes})}</small></span>
            {it.id === issue.id && <Check size={19}/>}
          </button>
          {typeof sessionId === 'string' && <button className="br-icon" title={t('reader.viewEditor')}
            aria-label={[t('reader.viewEditor'),date,edition,time].join(' · ')}
            onClick={() => { close(); onOpen(sessionId) }}><ArrowUpRight size={17}/></button>}
        </div>
      })}
    </Sheet>}
    {source && <Sheet title={t('reader.sources')} close={close}><Sources story={source}/></Sheet>}
    {overlay === 'choose' && <Sheet title={t('reader.selectStories')} close={close}>
      {allStories.map(({story: item, issue: it, index:i}) => {
        const {date,time,edition}=issueLabels(it,t,locale)
        return <label className="br-pick" key={item.id}>
          <input type="checkbox" checked={selected.includes(item.id)} disabled={selected.length >= selectionLimit && !selected.includes(item.id)} onChange={() => toggleId(item.id)}/>
          <small>{date} {time}<br/>{edition} {number(i)}</small><span>{item.title}</span>
        </label>
      })}
      {selected.length >= selectionLimit && <p className="br-help">{t('reader.selectionLimit',{max:selectionLimit})}</p>}
      <div className="br-row br-sheet-foot"><button onClick={() => change({selected:[]})}>{t('reader.clear')}</button>
        <button className="br-main" onClick={close}>{t('reader.done')}{selected.length ? ` · ${selected.length}` : ''}</button>
      </div>
    </Sheet>}
  </div>
}
