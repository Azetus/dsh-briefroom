import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  IconCheckOutlineMedium as Check, IconCloseOutlineRegular as X, IconSearchOutlineRegular as Search,
  IconChevronLeftOutlineRegular as Left, IconChevronRightOutlineRegular as Right,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ArrowUpRight, CalendarDays } from 'lucide-react'
import type { Published } from '../shared.ts'
import { archiveEntries, archiveYears, heatLevel, recentEntries, searchArchive, type ArchiveRow } from './archive.ts'
import { useLocale } from './i18n.tsx'
import { Select } from './SettingsFields.tsx'
import { Sheet } from './Sheet.tsx'
import './archive.css'

interface Props {
  issues: Published[]
  current: string
  close: () => void
  select: (issue: Published) => void
  jump: (id: string) => void
  open: (sessionId: string) => void
}

type Page = { year:number; month?:number } | null

function Months({years,index,go}:{
  years:ReturnType<typeof archiveYears>; index:number; go:(page:Page)=>void
}) {
  const {t,locale}=useLocale()
  const {year,months}=years[index]
  const peak=Math.max(...years.flatMap(y=>y.months.map(m=>m.length)))
  const yearLabel=new Intl.DateTimeFormat(locale,{year:'numeric'})
  const label=new Intl.DateTimeFormat(locale,{month:'short'})
  const previous=years[index+1], next=years[index-1]
  return <>
    <div className="br-archive-nav">
      <button className="br-archive-back" onClick={()=>go(null)}><Left size={14}/>{t('reader.archiveRecent')}</button>
      <div className="br-archive-year">
        <button className="br-icon" disabled={!previous} aria-label={t('reader.archivePrevYear')}
          onClick={()=>go({year:previous.year})}><Left size={16}/></button>
        {years.length===1 ? <strong>{yearLabel.format(new Date(year,0))}</strong> :
          <Select label={t('reader.archiveYear')} value={String(year)} onChange={value=>go({year:Number(value)})}>
            {years.map(({year:y})=><option key={y} value={y}>{yearLabel.format(new Date(y,0))}</option>)}
          </Select>}
        <button className="br-icon" disabled={!next} aria-label={t('reader.archiveNextYear')}
          onClick={()=>go({year:next.year})}><Right size={16}/></button>
      </div>
    </div>
    <div className="br-archive-calendar">
      <div className="br-archive-grid">
        {months.map((items,m)=>{
          const name=label.format(new Date(year,m))
          const count=t('reader.archiveCount',{count:items.length})
          return <button key={m} data-month={m+1} data-heat={heatLevel(items.length,peak)} disabled={!items.length}
            aria-label={name+' · '+count} onClick={()=>go({year,month:m+1})}>
            <span>{name}</span><small>{count}</small>
          </button>
        })}
      </div>
      <div className="br-archive-scale" aria-hidden="true">
        {t('reader.archiveFewer')}
        {[0,1,2,3,4].map(level=><span key={level} data-heat={level}/>)}
        {t('reader.archiveMore')}
      </div>
    </div>
  </>
}

export function IssuePicker({issues,current,close,select,jump,open}: Props) {
  const {t,locale} = useLocale()
  const [query,setQuery] = useState('')
  const [page,setPage] = useState<Page>(null)
  const lastPage = useRef<Page>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const entries = useMemo(() => archiveEntries(issues,t,locale),[issues,t,locale])
  const recent = useMemo(() => recentEntries(entries,new Date()),[entries])
  const years = useMemo(() => archiveYears(entries),[entries])
  const index = Math.max(0,years.findIndex(y=>y.year===page?.year))
  const {year,months} = years[index]
  const searching = !!query.trim()
  const calendar = !!page && !page.month && !searching
  const scope = !page ? recent : page.month ? months[page.month-1] : undefined
  const result = useMemo(() => searchArchive(searching ? entries : scope ?? [],query),[entries,scope,query,searching])
  const status = calendar ? t('reader.archiveCount',{count:months.reduce((sum,m)=>sum+m.length,0)}) : [
    result.issues && t('reader.archiveCount',{count:result.issues}),
    result.stories && t('reader.archiveMatches',{count:result.stories}),
  ].filter(Boolean).join(' · ')
  const choose = ({entry,story}: ArchiveRow) => story ? jump(story.id) : select(entry.issue)

  useLayoutEffect(() => {
    // On return from a month, put keyboard focus back on its tile.
    const from = lastPage.current
    lastPage.current = page
    if (from && !from.month && page && !page.month) return
    const dialog = input.current?.closest('dialog')
    const focus = !page ? '.br-archive-recent button'
      : page.month ? '.br-archive-back'
      : from?.month ? '[data-month="'+from.month+'"]' : '.br-archive-grid button:enabled'
    if (from || page) dialog?.querySelector<HTMLButtonElement>(focus)?.focus({preventScroll:true})
  },[page])
  useLayoutEffect(() => {
    // Keep the software keyboard closed until the reader asks to search.
    if (matchMedia('(pointer:fine)').matches) input.current?.focus({preventScroll:true})
  },[])
  useLayoutEffect(() => {
    const node = list.current
    if (!node) return
    node.scrollTop = 0
    if (!searching) node.querySelector('[aria-current="true"]')?.scrollIntoView({block:'nearest'})
  },[query,page,searching])

  return <Sheet title={t('reader.switch')} className="br-archive" status={status} close={close}>
    <div className="br-archive-search">
      <Search size={18}/>
      <input ref={input} type="text" inputMode="search" role="searchbox" autoComplete="off" spellCheck={false}
        aria-label={t('reader.archiveSearch')} placeholder={t('reader.archiveSearch')} value={query}
        onChange={e => setQuery(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode===229) return
          const first = result.groups[0]?.rows[0]
          if (e.key==='Enter' && query.trim() && first) { e.preventDefault(); choose(first) }
        }}/>
      {query && <button className="br-icon" aria-label={t('reader.archiveClear')}
        onClick={() => { setQuery(''); input.current?.focus() }}><X size={16}/></button>}
    </div>
    {!searching && !page && <div className="br-archive-nav br-archive-recent">
      <strong>{t('reader.archiveRecent')}</strong>
      <button onClick={()=>setPage({year})}>
        <CalendarDays size={15}/>{t('reader.archiveBrowse')}<Right size={14}/>
      </button>
    </div>}
    {calendar && <Months years={years} index={index} go={setPage}/>}
    {!searching && page?.month && <div className="br-archive-nav">
      <button className="br-archive-back" onClick={()=>setPage({year})}><Left size={14}/>{t('reader.archiveMonths')}</button>
      <strong>{scope?.[0]?.month}</strong>
    </div>}
    {!calendar && <div className="br-archive-list" ref={list}
      style={{'--br-rows':Math.max(2,scope?.length ?? 5)} as CSSProperties}>
      {!result.groups.length && <p role="status">{t(searching?'reader.archiveEmpty':'reader.archiveNoRecent')}</p>}
      {result.groups.map(group => <section key={group.month}>
        {searching && <h3>{group.month}</h3>}
        {group.rows.map(row => {
          const {entry:{issue,labels:{date,edition,time,day},tags},story,excerpt} = row
          const active = !story && issue.id===current
          const when = [date,edition,time].join(' · ')
          return <div className="br-archive-row" key={story ? 'story-'+story.id : issue.id}>
            <button className="br-archive-item" aria-current={active || undefined} onClick={() => choose(row)}>
              {story ? <span className="br-archive-lines">
                <strong title={story.title}>{story.title}</strong>
                <small><span>{when}</span>{excerpt && <span> · {excerpt}</span>}</small>
              </span> : <>
                <span className="br-archive-lines">
                  <strong>
                    <span>{date}</span><span className="br-archive-day">{day}</span>
                    <span className="br-archive-edition" title={edition}>{edition}</span>
                    <span className="br-archive-time">{time}</span>
                  </strong>
                  <small title={tags}>{tags}</small>
                </span>
                <span className="br-archive-count">{t('reader.storyCount',{count:issue.stories.length})}</span>
                <span className="br-archive-state">
                  {active ? <Check size={17}/> : !issue.readAt &&
                    <span role="img" aria-label={t('reader.archiveUnread')} title={t('reader.archiveUnread')}/>}
                </span>
              </>}
            </button>
            {issue.sessionId && <button className="br-icon" title={t('reader.viewEditor')}
              aria-label={t('reader.viewEditor')+' · '+when}
              onClick={() => { close(); open(issue.sessionId) }}><ArrowUpRight size={17}/></button>}
          </div>
        })}
      </section>)}
    </div>}
  </Sheet>
}
