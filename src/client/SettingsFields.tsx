import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Check, ChevronDown, Plus, RotateCcw, X } from 'lucide-react'
import { personas, resolveSettings, settingSource } from '../settings.ts'
import type { ModelRef, Preset, SettingsCatalog, SettingsDocument, SettingsFields, SettingsSlot } from '../settings.ts'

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

function editor({doc,slot,update}: Props) {
  const fields = slot ? slot.overrides : doc.global
  const values = resolveSettings(doc.global,slot?.overrides)
  function set<K extends Key>(key: K, value: SettingsFields[K]) { update({...fields,[key]:value}) }
  function reset(key:Key) {
    const next = {...fields}
    delete next[key]
    update(next)
  }
  function restore(key: Key, label: string) {
    if (!Object.hasOwn(fields,key)) return slot && <small className="brs-inherited">继承</small>
    const action = slot ? '恢复继承' : '恢复默认'
    return <button type="button" className="brs-reset" title={action} aria-label={label+'，'+action} onClick={()=>reset(key)}>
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
const levels: Record<string,string> = {off:'关闭',low:'低',medium:'中',high:'高',max:'最高'}
function effortName(id:string) {
  return levels[id] ? levels[id] + ' · ' + id[0].toUpperCase()+id.slice(1) : id
}
function modelInfo(v:SettingsFields, catalog:SettingsCatalog) {
  const actual = v.model ?? catalog.current
  const entry = catalog.models.find(m=>keyOf(m)===keyOf(actual))
  const effort = v.effort ?? (v.model ? undefined : catalog.current?.effort) ?? entry?.defaultEffort
  const label = entry?.name || actual?.model || 'DSH 默认'
  return {entry,label,effort}
}

export function General(props: Props) {
  const {values:v,set,field,restore} = editor(props)
  const {catalog} = props
  const {entry,label} = modelInfo(v,catalog)
  const missingEffort = v.effort !== null && !entry?.efforts.includes(v.effort)
  const languages = ['简体中文','繁體中文','English','日本語','한국어','Français','Deutsch','Español']
  const options = Array.from({length:20},(_,i)=><option key={i+1}>{i+1}</option>)
  const amount = (key:'minStories'|'maxStories',name:string) => <div className="brs-line">
    <Select label={name} value={String(v[key])} onChange={n=>set(key,Number(n))}>{options}</Select>
    {restore(key,name)}
  </div>
  return <>
    <h3>采编</h3>
    {field('model','采编模型','独立于日常会话和简报追问。',<>
      <Select label="采编模型" value={keyOf(v.model)} onChange={id=>{
        const selected=catalog.models.find(m=>keyOf(m)===id)
        set('model',selected ? {provider:selected.provider,model:selected.model} : null)
      }}>
        <option value="">跟随 DSH 默认</option>
        {v.model && !entry && <option value={keyOf(v.model)} disabled>{label}（不可用）</option>}
        {catalog.models.map(m=><option key={keyOf(m)} value={keyOf(m)}>
          {m.name || m.model}{catalog.models.some(x=>x.provider!==m.provider && x.model===m.model) && ' · '+m.provider}
        </option>)}
      </Select>
      {!entry ? <small role="status">当前目录中找不到该模型，请检查 DSH 提供方。</small>
        : !v.model && <small>当前为 {label}</small>}
    </>)}
    {field('effort','思考强度','可选档位由模型提供。',<>
      <Select label="思考强度" value={v.effort ?? ''} onChange={id=>set('effort',id||null)}>
        <option value="">{v.model?'模型默认':'跟随 DSH 默认'}</option>
        {missingEffort && v.effort && <option disabled value={v.effort}>{effortName(v.effort)}（不可用）</option>}
        {entry?.efforts.map(id=><option value={id} key={id}>{effortName(id)}</option>)}
      </Select>
      {entry && missingEffort && <small role="status">该模型不支持此档位，请重新选择。</small>}
    </>)}
    {field('team','智能体团队协作','允许 DSH 用共享任务板协调采编。关闭后仍可委派子代理。',
      <Switch label="智能体团队协作" checked={v.team} onChange={next=>set('team',next)}/>)}
    <h3>简报</h3>
    {field('language','简报语言','',<Select label="简报语言" value={v.language} onChange={value=>set('language',value)}>
      {[...new Set([...languages,v.language])].map(lang=><option key={lang}>{lang}</option>)}
    </Select>)}
    <div className="brs-field">
      <div className="brs-caption"><strong>每期条数</strong><p>材料不足时可以少写，不超过上限。</p></div>
      <div className="brs-line brs-count">
        {amount('minStories','最少条数')}<span>至</span>{amount('maxStories','最多条数')}<span>条</span>
      </div>
    </div>
  </>
}

function Tags({label,choices,value,change,all}:{
  label:string; choices:string[]; value:string[]; change:(list:string[])=>void; all:string
}) {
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
        {picked && choices.includes(tag) && <Check size={14}/>}{tag}{!choices.includes(tag) && <X size={13}/>}
      </button>
    })}
    {custom===undefined ? <button className="brs-custom" type="button" disabled={value.length>=24}
      onClick={()=>setCustom('')} aria-label={'添加自定义'+label}><Plus size={14}/>自定义</button>
      : <span className="brs-line">
        <input className="brs-input" autoFocus aria-label={'自定义'+label} maxLength={40}
          value={custom} placeholder={'填写'+label} onChange={e=>setCustom(e.target.value)}
          onBlur={add} onKeyDown={e=>{
            if (e.nativeEvent.isComposing || e.keyCode===229) return
            if (e.key==='Enter') {e.preventDefault();add()}
            if (e.key==='Escape') {e.stopPropagation();setCustom(undefined)}
          }}/>
        <Button size="sm" onMouseDown={e=>e.preventDefault()} onClick={add}>添加</Button>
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
  const {values:v,set,field} = editor(props)
  return <>
    {field('regions','地域','',<Tags label="地域" choices={['国内','国际']} all="全球"
      value={v.regions} change={value=>set('regions',value)}/>,true)}
    {field('topics','题材','',<Tags label="题材" choices={['科技','财经','地缘','游戏','影视','体育','文化','科学']} all="综合"
      value={v.topics} change={value=>set('topics',value)}/>,true)}
    {field('scope','选题方式',!v.topics.length&&!v.regions.length?'当前地域和题材均不限。':
      v.scope==='prefer'?'优先报道所选范围，也可收录其他重要变化。':'只在所选范围内采编，未指定的维度不限。',
      <Select label="选题方式" value={v.scope} onChange={key=>set('scope',key==='only'?'only':'prefer')}>
        <option value="prefer">优先关注</option><option value="only">仅限所选</option>
      </Select>)}
    {field('instructions','编辑要求','',<WritingBox label="编辑要求" rows={5} value={v.instructions}
      placeholder="例如，多关注独立游戏和开源项目。电影只写上映消息，不要剧透。"
      hint="可自由补充或排除选题，始终独立于个性化记忆。" change={value=>set('instructions',value)}/>,true)}
  </>
}

export function Style(props: Props) {
  const {values:{persona:v},set,restore} = editor(props)
  const group = useId()
  const original=personas[v.preset].text
  const edited=original!==v.text
  const [confirm,setConfirm] = useState<Preset>()
  function choose(preset: Preset) {
    set('persona',{preset,text:personas[preset].text})
    setConfirm(undefined)
  }
  return <>
    <div className="brs-field brs-stack">
      <div className="brs-line"><strong>风格预设</strong>{restore('persona','写作风格')}</div>
      <div className="brs-personas">
        {(Object.keys(personas) as Preset[]).map(key=><label key={key}>
          <input type="radio" name={group} checked={key===v.preset} onChange={()=>edited ? setConfirm(key) : choose(key)}/>
          <span>{personas[key].name}</span>
        </label>)}
      </div>
    </div>
    <div className="brs-field brs-stack">
      <div className="brs-between"><strong>风格说明</strong>
        {edited && <Button size="sm" icon={<RotateCcw size={13}/>} onClick={()=>setConfirm(v.preset)}>
          {v.preset==='custom'?'清空内容':'恢复预设'}
        </Button>}
      </div>
      {confirm && <div className="brs-banner" role="alert">
        <span>将替换当前改写的内容，应用「{personas[confirm].name}」？</span>
        <Button size="sm" onClick={()=>setConfirm(undefined)}>取消</Button>
        <Button size="sm" variant="outline" onClick={()=>choose(confirm)}>确认替换</Button>
      </div>}
      <WritingBox label="风格说明" rows={8} value={v.text} placeholder="写下你喜欢的语气、句式和叙述节奏…"
        hint="支持 Markdown。只调整表达方式，选题范围和核实要求保持不变。"
        change={text=>{setConfirm(undefined);set('persona',{...v,text})}}/>
    </div>
  </>
}

export function Preview({doc,slot,catalog}: Omit<Props,'update'>) {
  const v=resolveSettings(doc.global,slot?.overrides)
  const {label,effort}=modelInfo(v,catalog)
  const fields:[Key,string,string][]=[
    ['model','采编模型',label],['effort','思考强度',effort ? effortName(effort) : '默认'],
    ['team','智能体团队协作',v.team?'允许':'关闭'],['language','简报语言',v.language],
    ['minStories','最少条数',String(v.minStories)],['maxStories','最多条数',String(v.maxStories)],
    ['regions','地域',v.regions.join('、')||'全球'],['topics','题材',v.topics.join('、')||'综合'],
    ['scope','选题方式',v.scope==='prefer'?'优先关注':'仅限所选'],['instructions','编辑要求',v.instructions||'无'],
    ['persona','写作风格',personas[v.persona.preset].name+(v.persona.text?'\n'+v.persona.text:'')],
  ]
  return <dl className="brs-preview">{fields.map(([key,title,value])=><div key={key}>
    <dt>{title}</dt><dd>{value}</dd><small>{settingSource(key,doc,slot)}</small>
  </div>)}</dl>
}
