import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { IconCloseOutlineRegular as X } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useLocale } from './i18n.tsx'

export function Sheet({ title, close, children, className='', status }: {
  title: string; close: () => void; children: ReactNode; className?: string; status?: string
}) {
  const {t}=useLocale()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog ref={ref} className={'br-dialog '+className} aria-label={title}
    onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="br-sheet">
      <div className="br-row br-sheet-title">
        <strong>{title}</strong>
        {status!==undefined && <span role="status">{status}</span>}
        <button type="button" className="br-icon" aria-label={t('reader.close')} onClick={close}><X size={19}/></button>
      </div>
      {children}
    </div>
  </dialog>
}
