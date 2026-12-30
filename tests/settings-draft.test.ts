import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults, resolveSettings, settingSource } from '../src/settings.ts'
import type { SettingsDocument, SettingsSlot } from '../src/settings.ts'
import { chooseStyle, languageMenu, mergeDraft, same, tagList, validateDraft } from '../src/client/settings-draft.ts'
import { scopePresets } from '../src/topics.ts'
import { dictionaries, type Translate } from '../src/client/dictionaries.ts'

function slot(id: string, fields: Partial<SettingsSlot> = {}): SettingsSlot {
  return { id, name:id, time:'09:00', timeZone:'Asia/Shanghai', days:[1,2,3,4,5], overrides:{}, ...fields }
}

function document(...slots: SettingsSlot[]): SettingsDocument {
  return { version:3, global:{}, slots }
}

test('简报语言沿用 DSH 的顺序与自称，只有跟随和其他选项随界面翻译',()=>{
  const names=['中文','English','日本語','Español','Français','Deutsch','Русский','Português']
  const locales=['zh','en','ja','es','fr','de','ru','pt'].map((id,i)=>({id,label:names[i]}))
  for(const dict of Object.values(dictionaries)){
    const t:Translate=key=>dict[key as keyof typeof dict]
    const menu=languageMenu(locales,'auto',t)
    assert.deepEqual(menu.choices.map(item=>item.label),[dict['settings.auto'],...names,dict['settings.otherLanguage']])
    assert.equal(menu.label,dict['settings.auto'])
    for(const name of names) assert.equal(languageMenu(locales,name,t).value,name)
    assert.equal(languageMenu(locales,'简体中文',t).label,'中文')
    for(const language of ['繁體中文','한국어','Esperanto']){
      const custom=languageMenu(locales,language,t)
      assert.equal(custom.value,'')
      assert.equal(custom.label,language)
    }
    const additional={id:'ko',label:'한국어'}
    assert.equal(languageMenu([additional,...locales],'한국어',t).choices[1].label,additional.label)
  }
})

test('地域默认只显示全球，已保存的全局和时段地域均作为自定义原文保留',()=>{
  assert.equal(scopePresets.regions.size,0)
  const draft=document(slot('早报',{overrides:{regions:['国际']}}))
  draft.global.regions=['国内']
  const saved=structuredClone(draft)
  const inherited=resolveSettings(draft.global)
  const overridden=resolveSettings(draft.global,draft.slots[0].overrides)
  const worldwide=resolveSettings(draft.global,{regions:[]})
  for(const [locale,dict] of Object.entries(dictionaries)) {
    const t:Translate=key=>dict[key as keyof typeof dict]
    for(const fields of [resolveSettings(),worldwide]) {
      assert.equal(tagList(fields.regions,'regions',locale,t),dict['settings.world'])
    }
    assert.equal(tagList(inherited.regions,'regions',locale,t),'国内')
    assert.equal(tagList(overridden.regions,'regions',locale,t),'国际')
    assert.equal(tagList(['科技'],'regions',locale,t),'科技')
    assert.equal(tagList(['科技'],'topics',locale,t),dict['settings.tech'])
    assert.ok(dict['settings.customRegion'])
  }
  assert.deepEqual(draft,saved)
})

test('内置文风切换不保存翻译，往返多个预设与序列化后恢复自定义原文',()=>{
  const custom={preset:'custom',text:'  Keep the original Ａ / 原样\n\n **текст**  '} as const
  const concise=chooseStyle(custom,'concise')
  assert.deepEqual(concise,{preset:'concise',text:'',customText:custom.text})
  const analysis=chooseStyle(concise,'analysis')
  const restored=resolveSettings(JSON.parse(JSON.stringify({persona:analysis}))).persona
  assert.deepEqual(chooseStyle(restored,'custom'),custom)
  const copied=chooseStyle(restored,'custom',dictionaries.ja['persona.analysis.description'])
  assert.equal(copied.text,dictionaries.ja['persona.analysis.description'])
  assert.notEqual(copied.text,dictionaries.en['persona.analysis.description'])
  assert.equal(analysis.customText,custom.text)
  assert.deepEqual(chooseStyle(defaults.persona,'dialogue'),{preset:'dialogue',text:''})
})

test('未保存时段的校验提示切换语言时保留时段名称与用户草稿',()=>{
  const draft=document(slot('朝刊 {detail}',{overrides:{language:''}}))
  const before=structuredClone(draft)
  for(const dict of Object.values(dictionaries)) {
    const t:Translate=(key,args)=>(dict as Record<string,string>)[key].replace(/\{(\w+)\}/g,(_,name)=>String(args?.[name]))
    const error=validateDraft(draft,t)
    assert.ok(error?.includes(dict['settings.invalidLanguage']))
    assert.ok(error?.includes('朝刊 {detail}'))
  }
  assert.deepEqual(draft,before)
})

test('内置默认、全局、时段和本次要求依次按字段覆盖，预览与源数据隔离', () => {
  const global = {language:'English', team:true, topics:['游戏'], regions:['国内'], instructions:'不要剧透'}
  const overrides = {team:false, topics:[], instructions:'', model:null, effort:null}
  const once = {topics:['电影'], persona:{preset:'custom' as const, text:'只写短句。'}}
  const preview = resolveSettings(global,overrides,once)
  assert.equal(preview.language,'English')
  assert.deepEqual(preview.regions,['国内'])
  assert.equal(preview.team,false)
  assert.equal(preview.instructions,'')
  assert.equal(preview.model,null)
  assert.equal(preview.effort,null)
  assert.deepEqual(preview.topics,['电影'])
  assert.deepEqual(preview.persona,once.persona)
  assert.deepEqual(resolveSettings(global,overrides).topics,[])
  assert.equal(resolveSettings().model?.model,'deepseek-flash')
  assert.equal(resolveSettings().effort,'high')
  assert.equal(resolveSettings().team,true)
  assert.equal(resolveSettings().persona.text,'')
  preview.regions.push('国际')
  preview.persona.text = '改写'
  const fallback = resolveSettings()
  fallback.persona.text = '新风格'
  assert.deepEqual(global.regions,['国内'])
  assert.equal(once.persona.text,'只写短句。')
  assert.equal(defaults.persona.text,'')
})

test('逐项恢复继承会改变来源，保留其他显式覆盖和原生任务信息', () => {
  const morning = slot('晨报',{overrides:{effort:null,team:false},schedule:{id:'ds-1',workspaceId:'room',enabled:false}})
  const base = document(morning)
  base.global = {effort:'low'}
  const mine = structuredClone(base)
  delete mine.slots[0].overrides.effort
  const latest = structuredClone(base)
  latest.version++
  latest.global.effort = 'max'
  latest.slots[0].schedule = {id:'ds-1',workspaceId:'room',enabled:true,nextAt:'2026-12-28T01:00:00Z'}
  const {result,conflicts} = mergeDraft({base,mine},latest)
  const merged = result.slots[0]
  assert.equal(conflicts,0)
  assert.equal(result.version,latest.version)
  assert.equal(settingSource('effort',base,morning),'时段')
  assert.equal(settingSource('effort',result,merged),'全局')
  assert.equal(settingSource('team',result,merged),'时段')
  assert.equal(settingSource('model',result,merged),'内置')
  assert.equal(resolveSettings(result.global,merged.overrides).effort,'max')
  assert.deepEqual(merged.overrides,{team:false})
  assert.deepEqual(merged.schedule,latest.slots[0].schedule)
  assert.equal(morning.overrides.effort,null)
})

test('同一时段不同字段、其他时段及全局写入均可并存，按 ID 合并重名时段', () => {
  const base = document(slot('am',{name:'每日'}),slot('pm',{name:'每日',time:'18:00'}))
  const mine = structuredClone(base)
  const latest = structuredClone(base)
  mine.global.instructions = '关注新作'
  mine.slots[0].overrides.regions = ['国际']
  latest.version++
  latest.global.language = '繁體中文'
  latest.slots[0].overrides.topics = ['游戏']
  latest.slots[1].time = '19:00'
  latest.slots.reverse()
  const {result,conflicts} = mergeDraft({base,mine},latest)
  assert.equal(conflicts,0)
  assert.deepEqual(result.global,{language:'繁體中文',instructions:'关注新作'})
  assert.deepEqual(result.slots[0],latest.slots[0])
  assert.deepEqual(result.slots[1].overrides,{regions:['国际'],topics:['游戏']})
  assert.deepEqual(latest.slots[1].overrides,{topics:['游戏']})
})

test('冲突保留草稿供确认，同值修改不重复计数，数组、模型与风格各为一个设置项', () => {
  const base = document(slot('晨报',{overrides:{effort:'high'}}))
  const mine = structuredClone(base)
  const latest = structuredClone(base)
  mine.global = {team:false,topics:['科技','游戏'],model:null,persona:{preset:'analysis',text:'',customText:'本地'}}
  latest.global = {
    team:false, topics:['影视'], model:{provider:'test',model:'other'},
    persona:{preset:'custom',text:'外部'}, language:'English',
  }
  delete mine.slots[0].overrides.effort
  latest.slots[0].overrides.effort = 'max'
  const {result,conflicts} = mergeDraft({base,mine},latest)
  assert.equal(conflicts,4)
  assert.deepEqual(result.global,{...mine.global,language:'English'})
  assert.deepEqual(result.slots[0].overrides,{})
  assert.equal(same({team:false,topics:['科技']},{topics:['科技'],team:false}),true)
  assert.equal(same(['科技','游戏'],['游戏','科技']),false)
  assert.equal(same({model:null},{}),false)
})

test('同时删除、删除与修改冲突、独立新增和相同 ID 的新增分别处理', () => {
  const base = document(slot('都删除'),slot('本地删除'),slot('外部删除'),slot('外部单删'))
  const mine = document(
    slot('外部删除',{time:'08:30'}),slot('外部单删'),slot('本地新增'),
    slot('相同新增'),slot('同 ID 新增',{time:'10:00'}),
  )
  const latest = document(
    slot('本地删除',{days:[7]}),slot('外部新增'),slot('相同新增'),
    slot('同 ID 新增',{time:'12:00'}),
  )
  latest.version++
  const {result,conflicts} = mergeDraft({base,mine},latest)
  assert.equal(conflicts,3)
  assert.deepEqual(result.slots.map(s=>s.id).sort(),['本地新增','外部新增','相同新增','同 ID 新增','外部删除'].sort())
  assert.equal(result.slots.find(s=>s.id==='外部删除')?.time,'08:30')
  assert.equal(result.slots.find(s=>s.id==='同 ID 新增')?.time,'10:00')
})

test('合并时仅保留 DSH 的有效关联，不会恢复已删除任务或移除新启用的任务', () => {
  const schedule={id:'ds-1',workspaceId:'room',enabled:true}
  const base=document(slot('外部删除',{schedule}),slot('本地删除'),slot('外部解绑',{schedule:{...schedule,id:'ds-2'}}))
  const mine=structuredClone(base)
  mine.slots[0].time='10:00'
  mine.slots[2].overrides.language='English'
  mine.slots.splice(1,1)
  const latest=document(slot('本地删除',{schedule:{...schedule,id:'ds-3'}}),slot('外部解绑'))
  latest.version++
  const {result,conflicts}=mergeDraft({base,mine},latest)
  assert.equal(conflicts,2)
  assert.deepEqual(result.slots[0],latest.slots[0])
  assert.deepEqual(result.slots[1],slot('外部解绑',{overrides:{language:'English'}}))
  assert.deepEqual(result.slots[2],slot('外部删除',{time:'10:00'}))
  assert.deepEqual(mine.slots[0].schedule,schedule)
})

test('编辑时间时可合并原生暂停与星期调整，时间冲突仍需用户选择', () => {
  const base=document(slot('晨报',{schedule:{id:'ds-1',workspaceId:'room',enabled:true,nextAt:'2026-12-28T01:00:00Z'}}))
  const mine=structuredClone(base)
  mine.slots[0].time='08:00'
  const latest=document(slot('晨报',{time:'07:00',days:[7],schedule:{id:'ds-1',workspaceId:'room',enabled:false}}))
  latest.version++
  const {result,conflicts}=mergeDraft({base,mine},latest)
  assert.equal(conflicts,1)
  assert.deepEqual(result.slots,[{...latest.slots[0],time:'08:00'}])
})

test('每期子智能体人数在草稿中区分清空、单人采编、不限制和恢复继承', () => {
  const evening=slot('晚报')
  const doc=document(evening)
  const effective=()=>resolveSettings(doc.global,evening.overrides).maxSubagents
  assert.equal(effective(),4)
  for (const maxSubagents of [NaN,-1,1.5,Number.MAX_SAFE_INTEGER+1]) {
    doc.global={maxSubagents}
    assert.match(validateDraft(doc) ?? '',/整数/)
    doc.global={}
    evening.overrides={maxSubagents}
    assert.match(validateDraft(doc) ?? '',/晚报.*整数/)
  }
  doc.global={maxSubagents:0,team:true}
  for (const maxSubagents of [0,2,12,null]) {
    evening.overrides={maxSubagents}
    assert.equal(validateDraft(doc),undefined)
    assert.equal(effective(),maxSubagents)
    assert.equal(settingSource('maxSubagents',doc,evening),'时段')
  }
  delete evening.overrides.maxSubagents
  assert.equal(effective(),0)
  assert.equal(settingSource('maxSubagents',doc,evening),'全局')
  assert.equal(resolveSettings(doc.global).team,true)
})

test('全局和每个时段按实际继承值验证篇幅与语言，提示出错的时段', () => {
  const doc = document(slot('晨报'),slot('晚报',{overrides:{maxStories:4}}))
  doc.global = {minStories:4,maxStories:5}
  assert.equal(validateDraft(doc),undefined)
  doc.global.minStories = 5
  assert.match(validateDraft(doc) ?? '',/晚报.*下限/)
  doc.slots[1].overrides.minStories = 3
  assert.equal(validateDraft(doc),undefined)
  doc.global.maxStories = 4
  assert.match(validateDraft(doc) ?? '',/下限/)
  doc.global = {language:'  '}
  assert.match(validateDraft(doc) ?? '',/语言/)
  doc.global = {}
  doc.slots[1].overrides.language = '  '
  assert.match(validateDraft(doc) ?? '',/晚报.*语言/)
})

test('独立编辑合并后也要检查继承值，不能只验证两个原始草稿', () => {
  const base = document(slot('周报'))
  const mine = structuredClone(base)
  const latest = structuredClone(base)
  mine.slots[0].overrides.minStories = 5
  latest.global.maxStories = 4
  latest.version++
  assert.equal(validateDraft(mine),undefined)
  assert.equal(validateDraft(latest),undefined)
  const {result,conflicts} = mergeDraft({base,mine},latest)
  assert.equal(conflicts,0)
  assert.match(validateDraft(result) ?? '',/周报.*下限/)
})

test('缺失名称、时间、出刊日或无效时区不能保存，合法时区可通过', () => {
  const check = (fields: Partial<SettingsSlot>) => validateDraft(document(slot('晨报',fields))) ?? ''
  assert.match(check({name:' '}),/名字/)
  assert.match(check({time:''}),/晨报.*时间/)
  assert.match(check({time:'24:00'}),/晨报.*时间/)
  assert.match(check({days:[]}),/晨报.*出刊日/)
  assert.match(check({days:[8]}),/晨报.*出刊日/)
  assert.match(check({timeZone:'Invalid/Timezone'}),/晨报.*时区/)
  assert.match(check({timeZone:'+08:00'}),/晨报.*时区/)
  assert.match(check({overrides:{minStories:0}}),/晨报.*整数/)
  assert.match(check({overrides:{maxStories:21}}),/晨报.*整数/)
  assert.equal(check({timeZone:'UTC',time:'00:00',days:[7]}),'')
})
