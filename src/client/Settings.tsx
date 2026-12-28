import { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ArrowLeft, CalendarClock, Check, Eye, Feather, Info, RefreshCw, SlidersHorizontal, Tags, UserRound } from 'lucide-react'
import { LibrarySettings } from './LibrarySettings.tsx'
import type { SettingsFields } from '../settings.ts'
import type { BriefroomProps } from '../shared.ts'
import { General, Preferences, Preview, Select, Style } from './SettingsFields.tsx'
import { Slots } from './SettingsSlots.tsx'
import { useSettings } from './use-settings.ts'
import './settings.css'

const sections = {
  general:{label:'常规',icon:SlidersHorizontal},
  slots:{label:'简报时段',icon:CalendarClock},
  topics:{label:'内容偏好',icon:Tags},
  style:{label:'写作风格',icon:Feather},
  memory:{label:'个性化',icon:UserRound},
  preview:{label:'配置预览',icon:Eye},
}
type Section = keyof typeof sections
type Confirm = 'leave' | 'discard' | undefined

export function Settings({onBack,onGenerate,generating}: {
  onBack?:()=>void; onGenerate?:BriefroomProps['onGenerate']; generating?:boolean
}) {
  const service = useSettings(onBack ? 'reader' : 'plugin')
  const {doc,catalog,dirty,change,issue,conflict,save,saving,saved,offline,error} = service
  const [section,setSection] = useState<Section>(()=>onBack && location.hash==='#briefroom/settings/slots'?'slots':'general')
  const [id,setId] = useState('')
  const [confirm,setConfirm] = useState<Confirm>()
  const [starting,setStarting] = useState(false)
  const [refreshing,setRefreshing] = useState(false)
  const [failure,setFailure] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const slot = doc?.slots.find(s=>s.id===id)
  async function generate() {
    if (!doc || !onGenerate || starting || generating || dirty || (id && !slot)) return
    setStarting(true)
    setFailure('')
    try {
      await onGenerate(undefined,{version:doc.version,slotId:slot?.id})
      onBack?.()
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : '未能开始采编，请稍后再试。')
      void service.refresh()
    } finally { setStarting(false) }
  }
  const back = () => {
    if (saving) return
    if (dirty) setConfirm('leave')
    else onBack?.()
  }
  const standalone = !!onBack
  useEffect(()=>{
    if (standalone) root.current?.focus({preventScroll:true})
  },[standalone])
  useEffect(()=>{
    if (doc && id && !slot) setId('')
  },[doc,id,slot])
  async function refreshSlots() {
    if (refreshing || saving) return
    setRefreshing(true)
    try { await service.reload() }
    finally { setRefreshing(false) }
  }
  function go(next:Section) {
    setSection(next)
    setConfirm(undefined)
    if (next==='slots') void refreshSlots()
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
          {saved && !dirty && <span className="brs-saved" role="status"><Check size={14}/>{saved}</span>}
          {dirty && <Button size="sm" disabled={saving} onClick={()=>setConfirm('discard')}>撤销更改</Button>}
          {(section!=='memory' || dirty) && <Button variant="primary" disabled={!dirty || saving || !!issue || !!conflict || !doc || !catalog}
            onClick={()=>{setConfirm(undefined);void save()}}>{saving ? dirty ? '保存中…' : '处理中…' : '保存'}</Button>}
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
            {schedule && <Button icon={<RefreshCw size={14}/>} size="sm" disabled={saving || refreshing}
              onClick={()=>void refreshSlots()}>{refreshing?'刷新中…':'刷新'}</Button>}
            {!schedule && section!=='memory' && form.doc.slots.length>0 && <Select label="设置范围" value={slot?.id ?? ''} onChange={setId}>
              <option value="">全局默认</option>
              {form.doc.slots.map(s=><option key={s.id} value={s.id}>{s.name || '未命名时段'} · {s.time}</option>)}
            </Select>}
          </div>
          {schedule ? <p>{!service.scheduleAvailable
            ? 'DSH 定时服务暂不可用。仍可编辑草稿，或在简报室手动生成。'
            : dirty ? '先保存修改，再操作定时任务。已关联的时段会同步到 DSH。'
            : '保存草稿后可启用定时。到点时由 DSH 开始采编，期间需保持 DSH 运行。'}</p>
            : section==='preview' && onGenerate ? <>
              <div className="brs-between brs-trial">
                <span>{dirty ? '请先保存更改，再生成简报。' : slot ? '仅本次使用这个时段，不会改变定时任务。' : '使用全局默认设置。'}</span>
                <Button size="sm" variant="primary" disabled={starting || generating || dirty || saving || !!offline || !!(id && !slot)}
                  onClick={()=>void generate()}>{generating || starting ? '采编中' : '按此配置生成一期'}</Button>
              </div>
              {failure && <p role="alert">{failure}</p>}
            </> : section==='preview' ? <p>按当前编辑内容合并各项设置，右侧标明每项的来源。</p>
            : section==='memory' ? null
            : slot ? <p>仅调整「{slot.name}」。未修改的选项会跟随全局设置。</p>
            : section==='topics' ? <p>可多选或添加自定义范围。留空时由 DSH 自主选题。</p>
            : section==='style' ? <p>选择一个预设作为起点，也可以完全自己写。</p> : null}
          <fieldset disabled={saving} key={schedule ? 'slots' : slot?.id ?? 'global'}>
            {section==='general' && <General {...form}/>}
            {section==='memory' && <LibrarySettings/>}
            {section==='topics' && <Preferences {...form}/>}
            {section==='style' && <Style {...form}/>}
            {section==='preview' && <Preview {...form}/>}
            {schedule && <Slots doc={form.doc} homeZone={form.catalog.timeZone} change={change}
              available={service.scheduleAvailable} deliveries={service.deliveries} command={service.command}
              locked={dirty || !!offline || refreshing}
              open={next=>{setId(next);go('topics')}}/>}
          </fieldset>
          {!schedule && section!=='memory' && <p className="brs-note"><Info size={14}/>{slot ? '时段设置仅在按该时段生成时使用。' : '保存后，新一期简报会使用这些设置。正在采编的一期不受影响。'}</p>}
        </section>
      </div>}
  </div>
}
