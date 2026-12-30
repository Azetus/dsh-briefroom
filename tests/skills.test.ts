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

test('主编可以续派核验，调查指南区分摘要初筛与正式取证',async t=>{
  const {editorial,investigation}=await editionGuides(t)
  assert.match(editorial,/handing off.*open topics.*before.*lineup/i)
  assert.match(editorial,/verification.*while other searches continue/i)
  assert.match(editorial,/no suitable lead/i)
  assert.match(editorial,/discovery.*named event/i)
  assert.match(editorial,/dated announcement.*routine/i)
  assert.match(editorial,/decisive doubt.*directly/i)
  assert.match(editorial,/early assignment.*discovery alone/i)
  assert.match(editorial,/using a board.*title.*description.*message.*consistent/i)
  assert.match(editorial,/`send_message`/)
  assert.match(editorial,/successful `web_search`.*independent discovery/i)
  assert.match(editorial,/verification only[^.]*`web_fetch`/i)
  assert.match(editorial,/successful `web_fetch`.*this attempt/i)

  const sections=investigation.split(/^## /m)
  const screening=sections.find(section=>/candidate/i.test(section.split('\n')[0]))
  assert(screening)
  assert.match(screening,/snippets/i)
  assert.match(screening,/unverified/i)
  assert.match(screening,/fetch selectively.*timing/i)
  assert.match(screening,/alternatives.*selected story.*lightly/i)
  assert.match(screening,/report.*lead can choose/i)
  assert.match(screening,/end the turn.*detailed checks.*verification/i)
  assert.doesNotMatch(screening,/final URL|web_fetch/i)
  assert(sections.some(section=>section!==screening && /final URL/i.test(section) && section.includes('`web_fetch`')))
})

test('已有足够候选仍可独立探索，按价值取舍并允许停止',async t=>{
  const {editorial,investigation}=await editionGuides(t)
  assert.match(editorial,/no history.*comparisons open/i)
  assert.match(editorial,/one account or event.*yourself.*full shortlist/i)
  assert.match(editorial,/no promising gap.*fewer stories/i)
  assert.match(editorial,/major developments.*comparable.*broadens/i)
  assert.match(editorial,/inferred interests.*reserve no space/i)
  assert.match(editorial,/known gap.*adjacent work.*without naming/i)
  assert.match(editorial,/converge.*combine findings/i)
  assert.match(investigation,/notice a change.*starting point.*language.*tools/i)
  assert.match(investigation,/same facts.*verification.*new candidate/i)
  assert.match(investigation,/stop exploring.*affect the choice/i)
})

test('主编优先处理选题和缺口，交叉核验有明确争点，看板完成不等于交付',async t=>{
  const {editorial}=await editionGuides(t)
  const coordination=editorial.split(/^## /m).find(s=>s.startsWith('Coordinate'))
  assert(coordination)
  assert.match(coordination,/cross-check.*claim in doubt/i)
  assert.match(coordination,/editor.*past coverage.*due checks.*draft/i)
  assert.match(coordination,/assigned searches.*uncovered questions/i)
  assert.match(coordination,/`wait_agent`.*open.*without polling/i)
  assert.match(coordination,/completed task.*no usable evidence/i)
  assert.match(coordination,/refuses.*switch stories.*fewer/i)
})

test('复用同次成员提供的充分依据，保留主编按需补证和限制来源的责任',async t=>{
  const {editorial}=await editionGuides(t)
  assert.match(editorial,/responsible.*claim.*contributors.*reuse.*this attempt/i)
  assert.match(editorial,/before reopening.*settle/i)
  assert.match(editorial,/version.*supporting text/i)
  assert.match(editorial,/missing passages.*conflicting figures.*check the source/i)
  assert.match(editorial,/independently verify.*disputes/i)
  assert.match(editorial,/successful fetch alone.*reading=title.*blocked.*restricted=true/i)
  assert.match(editorial,/shared reporting.*count it once/i)
})

test('调查深度取决于任务，已选核验、读者追问和独立调查保留各自的取证要求',async t=>{
  const {investigation}=await editionGuides(t)
  assert.match(investigation,/named event.*candidate/i)
  assert.match(investigation,/verification.*selected story.*fact check/i)
  assert.match(investigation,/follow-up check.*correction.*new evidence/i)
  assert.match(investigation,/reader questions.*standalone research.*requested depth/i)
  assert.match(investigation,/quote.*paraphrase.*final URL/i)
  assert.match(investigation,/versions differ.*version.*passage/i)
})

test('成员可用终答交付，发过完整消息后只需简短收尾，保留增量和更正',async t=>{
  const {editorial,investigation}=await editionGuides(t)
  assert.match(editorial,/one report.*message or a final answer/i)
  assert.match(editorial,/outstanding findings only/i)
  assert.match(investigation,/delegated Briefroom.*once.*final answer/i)
  assert.match(investigation,/`send_message`.*early decision.*close briefly/i)
  assert.match(investigation,/missing evidence.*new findings.*corrections/i)
})

test('调查沿用主编窗口，核验区分首次披露、转述和存疑时间',async t=>{
  const {editorial,investigation}=await editionGuides(t)
  for(const guide of [editorial,investigation]) assert.match(guide,/exact coverage windows.*time zones/i)
  assert.match(investigation,/first public disclosure.*later actions/i)
  assert.match(investigation,/page updates.*reposts.*cannot/i)
  assert.match(investigation,/key dates.*time zone uncertainty/i)
})

test('主编在选题和交稿分别检查时效，旧闻例外说明真实日期和持续影响',async t=>{
  const {editorial}=await editionGuides(t)
  const sections=editorial.split(/^## /m)
  const selection=sections.find(s=>s.startsWith('Decide'))
  const submission=sections.find(s=>s.startsWith('Write'))
  assert(selection && submission)
  assert.match(selection,/first became public.*window/i)
  assert.match(selection,/ongoing impact.*recent issues/i)
  assert.match(selection,/empty history.*insufficient/i)
  assert.match(selection,/stricter.*time limits.*exclusions/i)
  assert.match(selection,/original date.*title or introduction.*continuing impact/i)
  assert.match(submission,/timeliness.*final citations/i)
  assert.match(submission,/first disclosure.*exception/i)
  assert.match(submission,/evidence.*causal claim/i)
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
