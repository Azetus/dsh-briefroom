import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync,mkdirSync,readFileSync,rmdirSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { syncBuiltinESMExports } from 'node:module'
import fs from 'node:fs/promises'
import type { SkillLookupOptions } from '@deepseek-ai/dsh-skill'
import { briefroomSkills } from '../src/skills.ts'
import { directory,home } from './workspace-fixture.ts'

const names=['briefroom','briefroom-editorial','briefroom-investigation','briefroom-event-review','briefroom-source-learning']

function fixture(base?:URL) {
  const stop=new AbortController()
  let resets=0
  const provider=briefroomSkills({signal:stop.signal,invalidate:()=>{resets++}},base)
  async function catalog(options:SkillLookupOptions={cwd:directory}) {
    const result=await provider.list(options)
    assert('candidates' in result)
    return {...result,names:result.candidates.map(c=>c.name)}
  }
  return {provider,catalog,stop,invalidations:()=>resets}
}

test('同一本机目录发现五项，手工菜单只有一项，描述独立，正文按候选逐字读取',async t=>{
  const {provider,catalog,stop}=fixture()
  t.after(()=>stop.abort())
  const list=await catalog()
  assert(list.complete)
  assert.deepEqual(list.names,names)
  assert.deepEqual(list.candidates.filter(c=>c.invocation.userInvocable).map(c=>c.name),['briefroom'])
  for(const c of list.candidates) {
    assert(c.invocation.modelInvocable)
    assert.equal(c.provider,provider.name)
    assert(c.description.length<=500 && c.description.trim().length>40)
    const body=await provider.get(c,{cwd:directory})
    assert.equal(body?.content,readFileSync(new URL('../skills/'+c.name+'/SKILL.md',import.meta.url),'utf8'))
    assert(!body?.content.includes('## Observe an interest in this reader question'))
  }
  assert.match(list.candidates[1].description,/runId/)
  assert.match(list.candidates[2].description,/public information/)
  assert.match(list.candidates[3].description,/timeline/)
  assert.match(list.candidates[4].description,/reusable/)
})

test('主编与成员可发现调查方法，采编正文指向实际注册的专业指南',async t=>{
  const {provider,catalog,stop}=fixture()
  t.after(()=>stop.abort())
  const {candidates}=await catalog()
  const editor=candidates.find(c=>c.name==='briefroom-editorial')!
  const guide=await provider.get(editor,{cwd:directory})
  assert(guide?.content)
  const specialists=candidates.filter(c=>c!==editor && !c.invocation.userInvocable)
  for(const skill of specialists) assert(guide.content.includes('`'+skill.name+'`'))
  const investigation=specialists.find(c=>c.name==='briefroom-investigation')!
  for(const audience of [/lead editor/i,/delegated/i,/standalone/i]) assert.match(investigation.description,audience)
})

async function editionGuides(t:TestContext) {
  const {provider,catalog,stop}=fixture()
  t.after(()=>stop.abort())
  const {candidates}=await catalog()
  async function guide(name:string) {
    const entry=candidates.find(c=>c.name===name)
    assert(entry)
    const body=await provider.get(entry,{cwd:directory})
    assert(body?.content)
    return body.content
  }
  return {editorial:await guide('briefroom-editorial'),investigation:await guide('briefroom-investigation')}
}

test('采编指南保留前情、追踪、个性化和正式交稿的入口',async t=>{
  const {editorial}=await editionGuides(t)
  for(const tool of ['briefroom_search','briefroom_check','briefroom_personalization','briefroom_publish'])
    assert.ok(editorial.includes('`'+tool+'`'),tool)
  for(const field of ['runId','storyId','eventId','previousId','correction','action=review','purpose=suggest'])
    assert.ok(editorial.includes('`'+field+'`'),field)
  assert.match(editorial,/after `web_search`.*local contributor/i)
  assert.match(editorial,/source memory.*after discovery/i)
})

test('主编与独立调查者都能区分报道时间、上游转述和可读证据',async t=>{
  const {editorial,investigation}=await editionGuides(t)
  for(const guide of [editorial,investigation]) {
    assert.match(guide,/coverage windows/i)
    assert.match(guide,/first (public )?disclosure/i)
    assert.match(guide,/reprints/i)
  }
  assert.match(editorial,/continuing impact/i)
  assert.match(editorial,/original date/i)
  assert.match(editorial,/`restricted=true`/)
  assert.match(investigation,/unverified/i)
  assert.match(investigation,/truncated/i)
  assert.match(investigation,/standalone research/i)
})

// Match related concepts within one paragraph, independent of wrapping and order.
function assertGuidance(guide:string,...terms:RegExp[]) {
  const paragraphs=guide.split(/\r?\n\s*\r?\n/).map(p=>p.replace(/\s+/g,' '))
  assert.ok(paragraphs.some(p=>terms.every(term=>term.test(p))),terms.join(' + '))
}

test('待选题按选稿需要调查，成稿保留证据的原意与归属',async t=>{
  const {editorial,investigation}=await editionGuides(t)
  assertGuidance(editorial,/tentative/i,/selection/i,/likely to run/i)
  assertGuidance(investigation,/no longer merits/i,/stop/i,/without waiting/i)
  assertGuidance(editorial,/who said what/i,/certainty/i,/never .*stronger/i)
})

test('主编能用成员证据，调查指南独立说明本次交稿所需的出处与权限',async t=>{
  const {editorial,investigation}=await editionGuides(t)
  assertGuidance(editorial,/directly cite/i,/local contributors/i,/this attempt/i)
  assertGuidance(editorial,/contributor owns/i,/fact-checking/i)
  assertGuidance(editorial,/timeout/i,/no reason|does not justify/i)
  assertGuidance(editorial,/\bgap\b/i,/conflict/i)
  assertGuidance(investigation,/delegat/i,/verify/i,/facts/i)
  assert.match(investigation,/independent sources/i)
  for(const field of [/original page title/i,/publisher/i,/final URL/i,/`web_fetch`/,/this attempt/i])
    assert.match(investigation,field)
  assert.match(investigation,/submission.*assigned lead/i)
})

test('同名远端、普通目录、子目录和无目录只有读者入口，禁止用过期候选越过目录边界',async t=>{
  const {provider,catalog,stop}=fixture()
  t.after(()=>stop.abort())
  const {candidates:[reader,editor]}=await catalog()
  const child=join(directory,'child')
  mkdirSync(child)
  try {
    for(const options of [{},{cwd:home},{cwd:child},{cwd:directory,host:'remote',hostIsOnlyMachine:true}]) {
      assert.deepEqual((await catalog(options)).names,['briefroom'])
      assert.equal((await provider.get(reader,options))?.name,'briefroom')
      assert.equal(await provider.get(editor,options),undefined)
    }
    assert.equal(await provider.get({...editor,locator:'../../other'},{cwd:directory}),undefined)
  } finally { rmdirSync(child) }
})

test('目录缺失时仅提供全局入口且不缓存缺项，查看无写入，原路径恢复后重新可用',async t=>{
  const {catalog,provider,invalidations,stop}=fixture()
  t.after(()=>stop.abort())
  const item=(await catalog()).candidates[1]
  rmdirSync(directory)
  try {
    const observed=await catalog()
    assert.equal(observed.complete,false)
    assert.deepEqual(observed.names,['briefroom'])
    assert.equal(await provider.get(item,{cwd:directory}),undefined)
    assert(invalidations()>0)
    assert(!existsSync(directory))
  } finally { mkdirSync(directory,{recursive:true}) }
  assert.deepEqual((await catalog()).names,names)
  assert.equal((await provider.get(item,{cwd:directory}))?.name,item.name)
})

test('单个文件缺失或损坏时其他正文仍能独立加载，下一次读取可见新内容',async t=>{
  const base=join(home,'skills')
  const {catalog,provider,stop}=fixture(pathToFileURL(base+'/'))
  t.after(()=>stop.abort())
  const options={cwd:directory}
  const {candidates:[reader,editor]}=await catalog()
  const dir=join(base,editor.name)
  mkdirSync(dir,{recursive:true})
  assert.equal(await provider.get(reader,options),undefined)
  for (const content of ['first','   ','second']) {
    writeFileSync(join(dir,'SKILL.md'),content)
    assert.equal((await provider.get(editor,options))?.content,content.trim()||undefined)
  }
  const signal=AbortSignal.abort()
  await assert.rejects(catalog({signal}),{name:'AbortError'})
  await assert.rejects(provider.get(editor,{...options,signal}),{name:'AbortError'})
})

test('目录暂时拒绝访问时不泄露专业项也不缓存错误，恢复读取后无需重启',async t=>{
  const {catalog,provider,stop}=fixture()
  t.after(()=>stop.abort())
  const editor=(await catalog()).candidates[1]
  const denied=t.mock.method(fs,'realpath',async()=>{throw Object.assign(new Error('Denied'),{code:'EACCES'})})
  syncBuiltinESMExports()
  try {
    const result=await catalog()
    assert.equal(result.complete,false)
    assert.deepEqual(result.names,['briefroom'])
    assert.equal(await provider.get(editor,{cwd:directory}),undefined)
  } finally {
    denied.mock.restore()
    syncBuiltinESMExports()
  }
  assert.deepEqual((await catalog()).names,names)
})
