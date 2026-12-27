import { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ArrowLeft, CalendarClock, Check, Eye, Feather, Info, SlidersHorizontal, Tags } from 'lucide-react'
import type { SettingsFields } from '../settings.ts'
import { General, Preferences, Preview, Select, Style } from './SettingsFields.tsx'
import { Slots } from './SettingsSlots.tsx'
import { useSettings } from './use-settings.ts'
import './settings.css'

const sections = {
  general:{label:'常规',icon:SlidersHorizontal},
  slots:{label:'简报时段',icon:CalendarClock},
  topics:{label:'内容偏好',icon:Tags},
  style:{label:'写作风格',icon:Feather},
  preview:{label:'配置预览',icon:Eye},
}
type Section = keyof typeof sections
type Confirm = 'leave' | 'discard' | undefined

export function Settings({onBack}: {onBack?:()=>void}) {
  const service = useSettings(onBack ? 'reader' : 'plugin')
  const {doc,catalog,dirty,change,issue,conflict,save,saving,saved,offline,error} = service
  const [section,setSection] = useState<Section>('general')
  const [id,setId] = useState('')
  const [confirm,setConfirm] = useState<Confirm>()
  const root = useRef<HTMLDivElement>(null)
  const slot = doc?.slots.find(s=>s.id===id)
  const back = () => {
    if (saving) return
    if (dirty) setConfirm('leave')
    else onBack?.()
  }
  const standalone = !!onBack
  useEffect(()=>{
    if (standalone) root.current?.focus({preventScroll:true})
  },[standalone])
  function go(next:Section) {
    setSection(next)
    setConfirm(undefined)
    if (onBack) root.current?.scrollTo(0,0)
  }
  function update(fields:Partial<SettingsFields>) {
    if (!doc) return
    change(slot ? {...doc,slots:doc.slots.map(s=>s===slot?{...s,overrides:fields}:s)} : {...doc,global:fields})
  }
  const form = doc && catalog ? {doc,slot,catalog,update} : null
  const schedule = section==='slots'
  return <div ref={root} tabIndex={-1} className={'brs '+(onBack?'brs-page':'brs-inline')}
    aria-label="简报室设置" role="region" lang="zh-CN" onKeyDown={e=>{
      if (!onBack || e.key!=='Escape' || e.nativeEvent.isComposing || e.defaultPrevented) return
      e.stopPropagation()
      if (confirm) setConfirm(undefined)
      else back()
    }}>
    <div className="brs-sticky">
      <div className="brs-toolbar">
        <div className="brs-line">
          {onBack && <Button size="sm" onClick={back} disabled={saving} icon={<ArrowLeft size={17}/>} aria-label="返回简报" title="返回简报">
            <span className="brs-back-label">返回简报</span>
          </Button>}
          <strong>简报室设置</strong>
        </div>
        <div className="brs-line">
          {saved && !dirty && <span className="brs-saved" role="status"><Check size={14}/>已保存</span>}
          {dirty && <Button size="sm" disabled={saving} onClick={()=>setConfirm('discard')}>撤销更改</Button>}
          <Button variant="primary" disabled={!dirty || saving || !!issue || !!conflict || !doc || !catalog}
            onClick={()=>{setConfirm(undefined);void save()}}>{saving?'保存中…':'保存'}</Button>
        </div>
      </div>
      {(offline || error || issue) && <div role="alert" className="brs-banner">
        <span>{offline || error || issue}</span>
        {offline && <Button size="sm" onClick={()=>void service.refresh()}>重试</Button>}
      </div>}
      {confirm && dirty ? <div role="alert" className="brs-banner">
        <span>{confirm==='leave'?'还有未保存的设置，要放弃更改并返回吗？':'要撤销全部未保存的设置吗？'}</span>
        <Button size="sm" onClick={()=>setConfirm(undefined)}>继续编辑</Button>
        <Button size="sm" variant="outline" onClick={()=>{
          change();setConfirm(undefined)
          if (confirm==='leave') onBack?.()
        }}>{confirm==='leave'?'放弃并返回':'确认撤销'}</Button>
      </div> : conflict && <div role="alert" className="brs-banner">
        <span>其他窗口已更新设置。{conflict.conflicts ?
          '有 '+conflict.conflicts+' 处冲突，保留草稿会优先采用你的修改。':'可以合并两边的修改。'}</span>
        <Button size="sm" onClick={()=>setConfirm('discard')}>载入新版</Button>
        <Button size="sm" variant="outline" onClick={service.merge}>{conflict.conflicts?'保留我的修改':'合并更改'}</Button>
      </div>}
    </div>
    {!form ? !offline && <p className="brs-loading" role="status">正在读取设置…</p> :
      <div className="brs-layout">
        <nav className="brs-nav" aria-label="设置分类">
          {(Object.keys(sections) as Section[]).map(key=>{
            const {label,icon:Icon} = sections[key]
            return <button type="button" className={'brs-nav-'+key} key={key}
              aria-current={section===key?'page':undefined} onClick={()=>go(key)}>
              <Icon size={17} strokeWidth={1.75}/><span>{label}</span>
            </button>
          })}
        </nav>
        <section className="brs-main">
          <div className="brs-between brs-heading">
            <h2>{sections[section].label}</h2>
            {!schedule && form.doc.slots.length>0 && <Select label="设置范围" value={slot?.id ?? ''} onChange={setId}>
              <option value="">全局默认</option>
              {form.doc.slots.map(s=><option key={s.id} value={s.id}>{s.name || '未命名时段'} · {s.time}</option>)}
            </Select>}
          </div>
          {schedule ? <p>时段草稿可以单独设置采编偏好。定时功能尚未接入，草稿不会自动出刊。</p>
            : section==='preview' ? <p>按当前编辑内容合并各项设置，右侧标明每项的来源。</p>
            : slot ? <p>仅调整「{slot.name}」。未修改的选项会跟随全局设置。</p>
            : section==='topics' ? <p>可多选或添加自定义范围。留空时由 DSH 自主选题。</p>
            : section==='style' ? <p>选择一个预设作为起点，也可以完全自己写。</p> : null}
          <fieldset disabled={saving} key={schedule ? 'slots' : slot?.id ?? 'global'}>
            {section==='general' && <General {...form}/>}
            {section==='topics' && <Preferences {...form}/>}
            {section==='style' && <Style {...form}/>}
            {section==='preview' && <Preview {...form}/>}
            {schedule && <Slots doc={form.doc} homeZone={form.catalog.timeZone} change={change}
              open={next=>{setId(next);go('topics')}}/>}
          </fieldset>
          {!schedule && <p className="brs-note"><Info size={14}/>设置保存在当前 DSH 主机，暂不影响实际采编。</p>}
        </section>
      </div>}
  </div>
}
