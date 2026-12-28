import assert from 'node:assert/strict'
import test from 'node:test'
import { SourceAttempt } from '../src/host/source-attempt.ts'
import { sourceView } from '../src/host/source-learning.ts'
import { annotated } from '../src/host/source-notes.ts'
import { FixtureTable,sample } from './source-fixtures.ts'

export const note=annotated.parse({
  href:'https://news.example/post',channel:{name:'News',canonicalUrl:'https://news.example/'},
  reading:'partial',role:'relay',insight:'The body ends before the figures.',
  method:{when:'figures',compare:'dataset',against:'coverage'},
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
