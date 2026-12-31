import assert from 'node:assert/strict'
import test from 'node:test'
import { progressOf, resumeLibrary } from '../src/library.ts'
import { expand, restore, step } from '../src/client/reader.ts'
import { issues } from './fixtures.ts'
import { readerLibrary } from './personalization-fixtures.ts'

const catalog = issues.map(issue=>({...issue,runId:issue.id,sessionId:'editor',publishedAt:Date.now()}))
const storyId = catalog[0].stories[0].id
const note = {origin:'manual' as const,exchangeId:'question',observation:'谁承担成本'}

test('重启后保留阅读进度和收藏，未发送的草稿和引用不能上传',async()=>{
  const {library,open} = readerLibrary(()=>catalog)
  const reader = step(expand(restore(null,catalog),0),1,catalog)
  const progress = progressOf({...reader,selected:[storyId],draft:'私人问题'})
  assert(!('draft' in progress) && !('selected' in progress))
  await assert.rejects(library.action({action:'progress',progress:{...progress,draft:'隐私'}}),{status:400})
  await library.action({action:'progress',progress})
  await library.action({action:'save',storyId,value:true})
  await library.close()
  const snapshot = open().snapshot()
  assert.deepEqual(snapshot.saved,[storyId])
  const resumed = resumeLibrary(restore(null,catalog),snapshot,catalog,true)
  assert.deepEqual(resumed.place,reader.place)
  assert.deepEqual(resumed.threads[reader.place.issueId],reader.threads[reader.place.issueId])
})

test('停用个性化后，保留收藏且不再访问兴趣数据',async t=>{
  const {library,interests} = readerLibrary(()=>catalog)
  await library.answered(0,storyId,note)
  assert.equal(library.snapshot().interests.length,1)
  await library.memory({action:'update',enabled:false,version:0})
  const reads = t.mock.method(interests,'get')
  const writes = t.mock.method(interests,'put')
  await library.answered(0,storyId,{...note,exchangeId:'late'})
  await library.action({action:'save',storyId,value:true})
  const snapshot = library.snapshot()
  assert.deepEqual(snapshot.saved,[storyId])
  assert.deepEqual(snapshot.interests,[])
  assert.equal(reads.mock.callCount(),0)
  assert.equal(writes.mock.callCount(),0)
})

test('写入兴趣失败时不确认归纳，重试只保存一次，回执和兴趣同时持久化',async t=>{
  const {library,open,stored,interests} = readerLibrary(()=>catalog)
  await library.answered(0,storyId,note)
  const before = stored()
  const run = library.beginReview('review',true)!
  const [row] = library.review(run,0,[]).evidence
  const save = ()=>library.saveReview(run,{
    changes:[{action:'create',topic:'费用分担',evidenceIds:[row.evidenceId]}],
  },()=>{})
  const failed = t.mock.method(interests,'put',async()=>{throw new Error('disk')})
  await assert.rejects(save(),/disk/)
  assert.deepEqual(stored(),before)
  assert.equal(library.lastReview(),undefined)
  failed.mock.restore()
  assert.equal((await save()).status,'saved')
  assert.equal((await save()).status,'already_saved')
  const restored = open()
  assert.equal(restored.lastReview()?.requestId,'review')
  assert.deepEqual(restored.snapshot().interests.map(i=>i.topic),['费用分担'])
})
