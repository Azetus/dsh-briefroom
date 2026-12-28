import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { dictionaries } from '../src/client/dictionaries.ts'
import { editorPrompt } from '../src/host/editor.ts'
import { hostLocale, localeId } from '../src/host/locale.ts'
import { outputLanguage, styleInstruction, writing, writingLanguage } from '../src/languages.ts'
import { normalizePersona, personas, resolveSettings } from '../src/settings.ts'

test('八套界面字典键和插值变量一致，合并时没有覆盖其他模块的翻译',()=>{
  const tokens=(s:string)=>(s.match(/\{\w+\}/g) ?? []).sort()
  assert.equal(Object.keys(dictionaries).length,8)
  for(const [language,dict] of Object.entries(dictionaries)){
    let total=0
    for(const part of ['settings','reader','persona','messages']){
      const url=new URL('../locale/'+part+'/'+language+'.json',import.meta.url)
      total+=Object.keys(JSON.parse(readFileSync(url,'utf8'))).length
    }
    assert.equal(Object.keys(dict).length,total,language)
    assert.deepEqual(Object.keys(dict).sort(),Object.keys(dictionaries.en).sort(),language)
    for(const [key,text] of Object.entries(dict)){
      const reference=dictionaries.en[key as keyof typeof dictionaries.en]
      assert.deepEqual(tokens(text),tokens(reference),language+' '+key)
      if(reference.trim()) assert.ok(text.trim(),language+' '+key)
    }
  }
})

test('按成稿语言选择只读文风，缺少相应预设时仅回退说明而保留输出要求',()=>{
  for(const [id,dict] of Object.entries(writing)){
    for(const preset of ['concise','analysis','casual','dialogue'] as const){
      const old=normalizePersona({preset,text:personas[preset].text})
      assert.deepEqual(old,{preset,text:''})
      assert.equal(styleInstruction(old,id),dict[`persona.${preset}.description`])
    }
  }
  assert.equal(writingLanguage('日本語'),'ja')
  assert.equal(writingLanguage('Português (Brasil)'),'pt')
  assert.equal(writingLanguage('Deutsch'),'de')
  assert.equal(writingLanguage('fr-CA'),'fr')
  assert.equal(outputLanguage('auto','zh'),'zh-CN')
  assert.equal(outputLanguage('繁體中文','en'),'繁體中文')
  const prompt=editorPrompt('run',undefined,resolveSettings({language:'한국어'}))
  assert.ok(prompt.includes(writing.en['persona.concise.description']))
  assert.match(prompt,/REQUIRED OUTPUT LANGUAGE: "한국어"/)
})

test('旧版已编辑预设按自定义处理，文风与要求保留空格、换行和原始语言',()=>{
  const text=' 分析は短く。\n  Explain “why”.  '
  const instructions='  只关注公开信息。\n Follow the trial. '
  const settings=resolveSettings({persona:{preset:'analysis',text},instructions,language:'fr'})
  assert.deepEqual(settings.persona,{preset:'custom',text})
  assert.equal(styleInstruction(settings.persona,'fr'),text)
  const prompt=editorPrompt('run',undefined,settings)
  assert.ok(prompt.includes(JSON.stringify(text)))
  assert.ok(prompt.includes(JSON.stringify(instructions)))
  assert.ok(!prompt.includes(writing.fr['persona.analysis.description']))
})

test('无人值守时查询 DSH 当前语言，宿主不可用时回退到支持的系统语言或英文',()=>{
  let preference='ja'
  const ctx={get:(name:string)=>{
    assert.equal(name,'settings')
    return {describe:(options:unknown)=>{
      assert.deepEqual(options,{redactSecrets:true})
      return [{ns:'locale',value:{preference}}]
    }}
  }} as unknown as Context
  assert.equal(hostLocale(ctx),'ja')
  preference='fr'
  assert.equal(hostLocale(ctx),'fr')
  assert.equal(localeId('bad\nvalue'),undefined)
  assert.equal(localeId('pt-BR'),'pt-BR')
  assert.ok(Object.hasOwn(dictionaries,hostLocale({} as Context)))
})
