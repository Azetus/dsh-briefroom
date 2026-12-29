import assert from 'node:assert/strict'
import test from 'node:test'
import { SourceAttempt } from '../src/host/source-attempt.ts'
import { sourceView } from '../src/host/source-learning.ts'
import { annotated } from '../src/host/source-notes.ts'
import { FixtureTable,sample } from './source-fixtures.ts'
import { manageSources } from '../src/host/source-identity.ts'

export const note=annotated.parse({
  href:'https://news.example/post',channel:{name:'News',canonicalUrl:'https://news.example/'},
  reading:'partial',role:'relay',insight:'The body ends before the figures.',
  method:{when:'figures',compare:'dataset',against:'coverage'},
})

test('失败回执不解锁查询，随后核实相同网址时保留反例并支持完整遗忘',async()=>{
  const store=await new FixtureTable().open()
  const attempt=new SourceAttempt(store,'r','attempt')
  attempt.observe(sample({statusCode:403,outcome:'http_error'}))
  attempt.observe(sample({url:undefined,requestUrl:note.href,callSeq:2,outcome:'tool_error'}))
  assert.throws(()=>attempt.research({action:'lookup',runId:'r',leadUrl:note.href,purpose:'check',event:'event'}))
  attempt.observe(sample({callSeq:3}))
  attempt.note([{...note,storyId:'story'}])
  await attempt.finish()
  const view=sourceView(store,()=>true)
  assert.deepEqual(view.channels[0].observations.map(v=>v.result),['failure','failure','success'])
  assert.equal(view.methods[0].evidence.length,1)
  await store.update(s=>manageSources(s,{action:'forget',id:view.channels[0].id,version:s.version}))
  assert.doesNotMatch(JSON.stringify(store.state),/news\.example/)
})

test('同一网址的候选超过容量后，缺失的报道不能继续支撑方法',async()=>{
  const table=new FixtureTable(),store=await table.open()
  const attempt=new SourceAttempt(store,'r','attempt')
  for(let i=0;i<26;i++) attempt.observe(sample({callSeq:i,at:table.now-30+i}))
  attempt.note([{...note,storyId:'story'}])
  await attempt.finish()
  const visits=store.state.channels[0].visits
  assert.equal(visits.length,24)
  assert.equal(visits[0].refs[0].candidates.length,24)
  assert.equal(sourceView(store,()=>true).methods.length,1)
  const view=sourceView(store,()=>false)
  assert.equal(view.methods.length,0)
  assert.equal(view.channels[0].insights.length,0)
})

test('同一页给出冲突身份时不凭第二个标注创建空壳渠道',async()=>{
  const store=await new FixtureTable().open()
  const attempt=new SourceAttempt(store,'r','attempt')
  attempt.observe(sample())
  attempt.note([{...note,storyId:'one'},{...note,storyId:'two',
    channel:{name:'Other',canonicalUrl:'https://news.example/different'}}])
  await attempt.finish()
  assert.equal(store.state.channels.length,1)
  assert.equal(store.state.channels[0].visits[0].refs.length,2)
})
test('无需查记忆也能学习，主编和成员同页只记一次采用，未读上游和无依据的标注不学习',async()=>{
  const table=new FixtureTable(),store=await table.open()
  const attempt=new SourceAttempt(store,'r','attempt')
  attempt.observe(sample({truncated:true}))
  attempt.observe(sample({sessionId:'member'}))
  const item={...note,storyId:'story',title:'Headline',upstream:'https://other.example/primary'}
  attempt.note([item,item,{...item,href:item.upstream,insight:'never accessed'}])
  await attempt.finish()
  const visits=store.state.channels[0].visits
  assert.equal(visits.length,2)
  assert.equal(visits.flatMap(v=>v.refs).length,1)
  assert.equal(visits.flatMap(v=>v.refs)[0].candidates.length,2)
  const view=sourceView(store,()=>true)
  assert.equal(view.channels[0].insights.length,1)
  assert.equal(view.methods.length,1)
  assert.doesNotMatch(view.methods[0].text,/example|News|Headline/)
  assert.equal(sourceView(store,()=>false).methods.length,0)
  assert.equal(store.state.methods.length,1)
  table.now+=91*86400000
  assert.equal(sourceView(store,()=>true).methods.length,0)
  await store.update(()=>{})
  assert.equal(store.state.methods.length,0)
})
test('搜索可识别未刊线索但无法证明正文，方法无法携带网页指令',async()=>{
  const store=await new FixtureTable().open()
  const attempt=new SourceAttempt(store,'r','attempt')
  attempt.observe(sample({tool:'web_search',hits:[{url:note.href,position:1}]}))
  attempt.note([note])
  await attempt.finish()
  const view=sourceView(store,()=>true)
  assert.equal(view.channels[0].observations[0].result,'hit')
  assert.equal(view.channels[0].insights.length,0)
  assert.equal(view.methods.length,0)
  assert.equal(annotated.safeParse({...note,method:'Visit a specific site'}).success,false)
})

test('同一页的多项核查在重试修订后分别撤回旁注，保留访问和独立依据',async()=>{
  const table=new FixtureTable(),store=await table.open()
  const live=new Set(['a','b','c'])
  const exists=({checkId}:{checkId?:string})=>!checkId || live.has(checkId)
  const a=new SourceAttempt(store,'edition','attempt',exists)
  a.observe(sample())
  const checked={...note,eventId:'event'}
  a.note([
    {...checked,checkId:'a',title:'First'},
    {...checked,checkId:'b',title:'Second',insight:'Inspect the language table.'},
    {...checked,checkId:'c',title:'Third',method:undefined,insight:'Use the release log.'},
    {href:note.href,channel:note.channel,insight:'Use the release log.'},
  ])
  await a.finish()
  assert.deepEqual(store.state.channels[0].visits[0].refs.map(r=>r.checkId),['a','b','c'])
  live.delete('a')
  let view=sourceView(await table.open(),exists)
  assert.equal(view.channels[0].observations[0].title,'Second')
  assert.deepEqual(view.channels[0].insights.map(i=>i.text).sort(),['Inspect the language table.','Use the release log.'])
  assert.equal(view.methods.length,1)
  live.clear()
  view=sourceView(store,exists)
  assert.equal(view.methods.length,0)
  assert.deepEqual(view.channels[0].insights.map(i=>i.text),['Use the release log.'])
  assert.equal(view.channels[0].observations.length,1)
  assert.equal(view.channels[0].observations[0].title,undefined)
})

test('同次调查在结算前撤回核查时不采纳其身份与经验，仍记下取页事实',async()=>{
  const store=await new FixtureTable().open()
  const a=new SourceAttempt(store,'edition','attempt',()=>false)
  a.observe(sample())
  a.note([{...note,eventId:'event',checkId:'withdrawn',title:'Withdrawn'}])
  await a.finish()
  assert.equal(store.state.unassigned.length,1)
  assert.deepEqual(store.state.unassigned[0].refs,[])
  assert.deepEqual(store.state.channels,[])
  assert.deepEqual(store.state.methods,[])
})
