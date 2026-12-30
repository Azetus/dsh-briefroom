import { useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Check, ChevronDown, Plus, RotateCcw, X } from 'lucide-react'
import { defaults, isMaxSubagents, presets, resolveSettings } from '../settings.ts'
import type { ModelRef, Preset, SettingsCatalog, SettingsDocument, SettingsFields, SettingsSlot } from '../settings.ts'

import { useLocale, type Translate } from './i18n.tsx'
import { chooseStyle, languageMenu } from './settings-draft.ts'

type Key = keyof SettingsFields
interface Props {
  doc:SettingsDocument
  slot?:SettingsSlot
  catalog:SettingsCatalog
  update:(fields:Partial<SettingsFields>)=>void
}

export function Select({label,value,children,onChange}: {
  label:string; value:string; children:ReactNode; onChange:(value:string)=>void
}) {
  return <span className="brs-select">
    <select aria-label={label} value={value} onChange={e=>onChange(e.target.value)}>{children}</select>
    <ChevronDown size={15} aria-hidden="true"/>
  </span>
}

function useEditor({doc,slot,update}: Props) {
  const {t}=useLocale()
  const fields = slot ? slot.overrides : doc.global
  const values = resolveSettings(doc.global,slot?.overrides)
  function set<K extends Key>(key: K, value: SettingsFields[K]) { update({...fields,[key]:value}) }
  function reset(key:Key) {
    const next = {...fields}
    delete next[key]
    update(next)
  }
  function restore(key: Key, label: string) {
    if (!Object.hasOwn(fields,key)) return slot && <small className="brs-inherited">{t('settings.inherit')}</small>
    const action = slot ? t('settings.restore') : t('settings.reset')
    return <button type="button" className="brs-reset" title={action} aria-label={label+' · '+action} onClick={()=>reset(key)}>
      <RotateCcw size={13}/>{slot && action}
    </button>
  }
  function field(key:Key,label:string,help:string,control:ReactNode,stack = false) {
    return <div className={'brs-field'+(stack?' brs-stack':'')}>
      <div className="brs-caption">
        <div className="brs-line"><strong>{label}</strong>{restore(key,label)}</div>
        {help && <p>{help}</p>}
      </div>
      <div className="brs-control">{control}</div>
    </div>
  }
  return {values,set,field,restore}
}

function keyOf(m?: ModelRef | null) { return m ? JSON.stringify([m.provider,m.model]) : '' }
const levels=['off','low','medium','high','max']
function effortName(id:string,t:Translate) {
  if(!levels.includes(id)) return id
  const level=t('settings.'+id)
  return level.toLowerCase()===id ? level : level+' · '+id[0].toUpperCase()+id.slice(1)
}
function modelInfo(v:SettingsFields, catalog:SettingsCatalog,t:Translate) {
  const actual = v.model ?? catalog.current
  const entry = catalog.models.find(m=>keyOf(m)===keyOf(actual))
  const effort = v.effort ?? (v.model ? undefined : catalog.current?.effort) ?? entry?.defaultEffort
  const label = entry?.name || actual?.model || t('settings.dshDefault')
  return {entry,label,effort}
}

function SubagentLimit({value,change}:{value:number|null; change:(next:number|null)=>void}) {
  const {t}=useLocale()
  const previous=useRef(defaults.maxSubagents)
  return <div className="brs-line brs-subagents">
    <input type="number" className="brs-input" min={0} step={1} max={Number.MAX_SAFE_INTEGER} inputMode="numeric"
      aria-label={t('settings.maxSubagents')} aria-invalid={!isMaxSubagents(value)} disabled={value===null}
      value={value===null || Number.isNaN(value) ? '' : value}
      onChange={e=>change(e.currentTarget.valueAsNumber)}/>
    <label className="brs-line">
      <input type="checkbox" checked={value===null} onChange={e=>{
        if (value!==null && isMaxSubagents(value)) previous.current=value
        change(e.currentTarget.checked ? null : previous.current)
      }}/>
      {t('settings.unlimited')}
    </label>
  </div>
}

export function General(props: Props) {
  const {t,locales}=useLocale()
  const {values:v,set,field,restore} = useEditor(props)
  const {catalog} = props
  const {entry,label} = modelInfo(v,catalog,t)
  const missingEffort = v.effort !== null && !entry?.efforts.includes(v.effort)
  const languages=languageMenu(locales,v.language,t)
  const options = Array.from({length:20},(_,i)=><option key={i+1}>{i+1}</option>)
  const amount = (key:'minStories'|'maxStories',name:string) => <div className="brs-line">
    <Select label={name} value={String(v[key])} onChange={n=>set(key,Number(n))}>{options}</Select>
    {restore(key,name)}
  </div>
  return <>
    <h3>{t('settings.editing')}</h3>
    {field('model',t('settings.model'),t('settings.modelHint'),<>
      <Select label={t('settings.model')} value={keyOf(v.model)} onChange={id=>{
        const selected=catalog.models.find(m=>keyOf(m)===id)
        set('model',selected ? {provider:selected.provider,model:selected.model} : null)
      }}>
        <option value="">{t('settings.follow')}</option>
        {v.model && !entry && <option value={keyOf(v.model)} disabled>{t('settings.unavailable',{label})}</option>}
        {catalog.models.map(m=><option key={keyOf(m)} value={keyOf(m)}>
          {m.name || m.model}{catalog.models.some(x=>x.provider!==m.provider && x.model===m.model) && ' · '+m.provider}
        </option>)}
      </Select>
      {!entry ? <small role="status">{t('settings.unknownModel')}</small>
        : !v.model && <small>{t('settings.current',{label})}</small>}
    </>)}
    {field('effort',t('settings.effort'),t('settings.effortHint'),<>
      <Select label={t('settings.effort')} value={v.effort ?? ''} onChange={id=>set('effort',id||null)}>
        <option value="">{v.model?t('settings.modelDefault'):t('settings.follow')}</option>
        {missingEffort && v.effort && <option disabled value={v.effort}>{t('settings.unavailable',{label:effortName(v.effort,t)})}</option>}
        {entry?.efforts.map(id=><option value={id} key={id}>{effortName(id,t)}</option>)}
      </Select>
      {entry && missingEffort && <small role="status">{t('settings.effortMissing')}</small>}
    </>)}
    {field('maxSubagents',t('settings.maxSubagents'),t('settings.subagentsHint'),
      <SubagentLimit value={v.maxSubagents} change={next=>set('maxSubagents',next)}/>)}
    {field('team',t('settings.team'),t(v.maxSubagents===0?'settings.teamSoloHint':'settings.teamHint'),
      <Switch label={t('settings.team')} checked={v.team} onChange={next=>set('team',next)}/>)}
    <h3>{t('settings.briefing')}</h3>
    {field('language',t('settings.language'),'',<>
      <Select label={t('settings.language')} value={languages.value} onChange={value=>set('language',value)}>
        {languages.choices.map(({value,label})=><option key={value} value={value}>{label}</option>)}
      </Select>
      {!languages.value && <input className="brs-input" aria-label={t('settings.enterLanguage')}
        maxLength={40} placeholder={t('settings.enterLanguage')} value={v.language}
        onChange={e=>set('language',e.target.value)}/>}
    </>)}
    <div className="brs-field">
      <div className="brs-caption"><strong>{t('settings.count')}</strong><p>{t('settings.countHint')}</p></div>
      <div className="brs-line brs-count">
        {amount('minStories',t('settings.min'))}<span>{t('settings.to')}</span>{amount('maxStories',t('settings.maxCount'))}
      </div>
    </div>
  </>
}

const regions=['国内','国际']
const topics=['科技','财经','地缘','游戏','影视','体育','文化','科学']
const tagKeys=new Map([
  ['国内','domestic'],['国际','international'],['科技','tech'],['财经','finance'],['地缘','geo'],
  ['游戏','games'],['影视','movies'],['体育','sports'],['文化','culture'],['科学','science'],
])
function tagName(value:string,t:Translate) {
  const key=tagKeys.get(value)
  return key ? t('settings.'+key) : value
}
export function tagList(values:string[],kind:'regions'|'topics',locale:string,t:Translate) {
  const choices=kind==='regions' ? regions : topics
  const labels=values.map(value=>choices.includes(value)?tagName(value,t):value)
  return labels.length ? new Intl.ListFormat(locale,{type:'unit',style:'short'}).format(labels)
    : t(kind==='regions'?'settings.world':'settings.all')
}
function Tags({label,choices,value,change,all}:{
  label:string; choices:string[]; value:string[]; change:(list:string[])=>void; all:string
}) {
  const {t}=useLocale()
  const customLabel=t(choices===regions?'settings.customRegion':'settings.customTopic')
  const [custom,setCustom] = useState<string>()
  const add = () => {
    const tag=custom?.trim()
    if (tag && !value.includes(tag) && value.length<24) change([...value,tag])
    setCustom(undefined)
  }
  return <div className="brs-tags" role="group" aria-label={label}>
    <button type="button" aria-pressed={!value.length} onClick={()=>change([])}>{all}</button>
    {[...new Set([...choices,...value])].map(tag=>{
      const picked=value.includes(tag)
      return <button type="button" key={tag} aria-pressed={picked} disabled={!picked && value.length>=24}
        onClick={()=>change(picked?value.filter(t=>t!==tag):[...value,tag])}>
        {picked && choices.includes(tag) && <Check size={14}/>}{choices.includes(tag)?tagName(tag,t):tag}{!choices.includes(tag) && <X size={13}/>}
      </button>
    })}
    {custom===undefined ? <button className="brs-custom" type="button" disabled={value.length>=24}
      onClick={()=>setCustom('')} aria-label={customLabel}><Plus size={14}/>{t('settings.custom')}</button>
      : <span className="brs-line">
        <input className="brs-input" autoFocus aria-label={customLabel} maxLength={40}
          value={custom} placeholder={customLabel} onChange={e=>setCustom(e.target.value)}
          onBlur={add} onKeyDown={e=>{
            if (e.nativeEvent.isComposing || e.keyCode===229) return
            if (e.key==='Enter') {e.preventDefault();add()}
            if (e.key==='Escape') {e.stopPropagation();setCustom(undefined)}
          }}/>
        <Button size="sm" onMouseDown={e=>e.preventDefault()} onClick={add}>{t('settings.add')}</Button>
      </span>}
  </div>
}

function WritingBox({label,value,hint,placeholder,change,rows}:{
  label:string; value:string; hint:string; placeholder:string; change:(text:string)=>void; rows:number
}) {
  return <div className="brs-writing">
    <textarea className="brs-input" aria-label={label} maxLength={4000} rows={rows} value={value}
      placeholder={placeholder} onChange={e=>change(e.target.value)}/>
    <div><span>{hint}</span><span>{value.length} / 4000</span></div>
  </div>
}

export function Preferences(props: Props) {
  const {t}=useLocale()
  const {values:v,set,field} = useEditor(props)
  return <>
    {field('regions',t('settings.region'),'',<Tags label={t('settings.region')} choices={regions} all={t('settings.world')}
      value={v.regions} change={value=>set('regions',value)}/>,true)}
    {field('topics',t('settings.categories'),'',<Tags label={t('settings.categories')} choices={topics} all={t('settings.all')}
      value={v.topics} change={value=>set('topics',value)}/>,true)}
    {field('scope',t('settings.scope'),!v.topics.length&&!v.regions.length?t('settings.noLimits'):
      v.scope==='prefer'?t('settings.preferHint'):t('settings.onlyHint'),
      <Select label={t('settings.scope')} value={v.scope} onChange={key=>set('scope',key==='only'?'only':'prefer')}>
        <option value="prefer">{t('settings.prefer')}</option><option value="only">{t('settings.only')}</option>
      </Select>)}
    {field('instructions',t('settings.instructions'),'',<WritingBox label={t('settings.instructions')} rows={5} value={v.instructions}
      placeholder={t('settings.example')}
      hint={t('settings.instructionsHint')} change={value=>set('instructions',value)}/>,true)}
  </>
}

export function Style(props: Props) {
  const {values:{persona:v},set,restore} = useEditor(props)
  const group = useId()
  const {t}=useLocale()
  const custom=v.preset==='custom'
  const [confirm,setConfirm] = useState(false)
  const description=custom?v.text:t('persona.'+v.preset+'.description')
  function choose(preset: Preset,copy?:string) {
    set('persona',chooseStyle(v,preset,copy))
    setConfirm(false)
  }
  return <>
    <div className="brs-field brs-stack">
      <div className="brs-line"><strong>{t('settings.presets')}</strong>{restore('persona',t('settings.style'))}</div>
      <div className="brs-personas">
        {presets.map(key=><label key={key}>
          <input type="radio" name={group} checked={key===v.preset} onChange={()=>choose(key)}/>
          <span>{t('persona.'+key+'.name')}</span>
        </label>)}
      </div>
    </div>
    <div className="brs-field brs-stack">
      <div className="brs-between"><strong>{t('settings.description')}</strong>
        {!custom && <Button size="sm" variant="outline"
          onClick={()=>v.customText && v.customText!==description ? setConfirm(true) : choose('custom',description)}>
          {t('settings.copyStyle')}
        </Button>}
      </div>
      {!custom && confirm && <div className="brs-banner" role="alert">
        <span>{t('settings.replaceStyle',{name:t('persona.'+v.preset+'.name')})}</span>
        <Button size="sm" onClick={()=>setConfirm(false)}>{t('settings.cancel')}</Button>
        <Button size="sm" variant="outline" onClick={()=>choose('custom',description)}>{t('settings.confirmReplace')}</Button>
      </div>}
      {custom ? <WritingBox label={t('settings.description')} rows={8} value={v.text} placeholder={t('settings.stylePlaceholder')}
        hint={t('settings.styleNote')}
        change={text=>set('persona',{preset:'custom',text})}/>
        : <div className="brs-style-preview" role="note" aria-label={t('settings.description')}>{description}</div>}
    </div>
  </>
}

export function Preview({doc,slot,catalog}: Omit<Props,'update'>) {
  const {locale,locales,t}=useLocale()
  const v=resolveSettings(doc.global,slot?.overrides)
  const {label,effort}=modelInfo(v,catalog,t)
  const fields:[Key,string,string][]=[
    ['model',t('settings.model'),label],['effort',t('settings.effort'),effort ? effortName(effort,t) : t('settings.default')],
    ['maxSubagents',t('settings.maxSubagents'),v.maxSubagents===null?t('settings.unlimited'):
      isMaxSubagents(v.maxSubagents)?String(v.maxSubagents):t('settings.invalidSubagents')],
    ['team',t('settings.team'),t(v.maxSubagents===0?'settings.solo':v.team?'settings.allow':'settings.off')],
    ['language',t('settings.language'),languageMenu(locales,v.language,t).label],
    ['minStories',t('settings.min'),String(v.minStories)],['maxStories',t('settings.maxCount'),String(v.maxStories)],
    ['regions',t('settings.region'),tagList(v.regions,'regions',locale,t)],['topics',t('settings.categories'),tagList(v.topics,'topics',locale,t)],
    ['scope',t('settings.scope'),v.scope==='prefer'?t('settings.prefer'):t('settings.only')],['instructions',t('settings.instructions'),v.instructions||t('settings.none')],
    ['persona',t('settings.style'),t('persona.'+v.persona.preset+'.name')+'\n'+(v.persona.preset==='custom' ? v.persona.text : t('persona.'+v.persona.preset+'.description'))],
  ]
  return <dl className="brs-preview">{fields.map(([key,title,value])=><div key={key}>
    <dt>{title}</dt><dd>{value}</dd><small>{t(slot && Object.hasOwn(slot.overrides,key) ? 'settings.sourceSlot' :
      Object.hasOwn(doc.global,key) ? 'settings.sourceGlobal' : 'settings.sourceBuiltIn')}</small>
  </div>)}</dl>
}
