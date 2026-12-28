import type { ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { EvidenceNote } from '../sources.ts'
import { useLocale } from './i18n.tsx'
import { citationRows } from './reader.ts'

// Used by both issue sources and tracking checks. The reading status applies
// to the article. Each claim retains its own attribution and upstream link.
export function Citation({note,children}:{note?:EvidenceNote;children:ReactNode}) {
  const {t}=useLocale()
  const rows=note ? citationRows(note) : []
  if(!note?.reading && !rows.length) return children
  return <div className="br-citation">
    {children}
    <div className="br-citation-notes">
      {note?.reading && <div className="br-citation-meta"><span>{t('reader.reading.'+note.reading)}</span></div>}
      {rows.map(({roles,supports,upstream},index)=><div key={index} className="br-citation-claim">
        {!!roles?.length && <div className="br-citation-meta">
          {roles.map(role=><span key={role}>{t('reader.role.'+role)}</span>)}
        </div>}
        {supports && <p><b>{t('reader.supports')}</b> {supports}</p>}
        {upstream && <a href={upstream} target="_blank" rel="noopener noreferrer">
          <span>{t('reader.upstream',{host:new URL(upstream).host})}</span><ArrowUpRight size={14}/>
        </a>}
      </div>)}
    </div>
  </div>
}
