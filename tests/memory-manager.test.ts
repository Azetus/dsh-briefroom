import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { MemoryManager } from '../src/host/memory-manager.ts'
import type { ReviewTask } from '../src/host/memory-session.ts'
import { issues } from './fixtures.ts'
import { readerLibrary } from './personalization-fixtures.ts'

async function setup(t:TestContext) {
  const issue = {...issues[0],runId:'edition',sessionId:'editor',publishedAt:Date.now(),
    environment:{provider:'test',model:'test',board:false,delegate:false}}
  const {library} = readerLibrary(()=>[issue])
  await library.answered(0,issue.stories[0].id,{exchangeId:'question',origin:'manual',observation:'运输费用由谁负担'})
  let task!:ReviewTask
  let finish!:()=>void
  const runner = {
    ensure:async()=>'memory',
    onDetached:()=>()=>{},
    run(request:ReviewTask) {
      task=request
      return new Promise<'completed'|'stopped'>(resolve=>{
        finish=()=>resolve('completed')
        task.signal.addEventListener('abort',()=>resolve('stopped'),{once:true})
      })
    },
  }
  const manager = new MemoryManager(library,runner,()=>'zh',()=>[])
  t.after(()=>manager.close())
  manager.published(issue)
  await setImmediate()
  task.prompt()
  const runId = task.requestId
  const toolSignal = new AbortController().signal
  const review = (id=task.sessionId)=>manager.execute(id,{runId,action:'review',purpose:'learn'},toolSignal)
  const report = async(evidenceId:string)=>manager.execute(task.sessionId,{
    runId,action:'report',changes:[{action:'create',topic:'运费分担',evidenceIds:[evidenceId]}],
  },toolSignal)
  return {library,manager,task,review,report,finish}
}

test('只有认领归纳的会话能读取依据，用户插话后旧结果不得写入',async t=>{
  const {library,task,review,report} = await setup(t)
  assert.throws(()=>review())
  task.claimed()
  assert.throws(()=>review('editor'))
  const page = await review()
  assert('evidence' in page)
  const id = page.evidence[0].evidenceId
  task.interrupted(true)
  await assert.rejects(report(id))
  task.interrupted(false)
  await assert.rejects(report(id))
  assert.equal(library.lastReview(),undefined)
  await review()
  assert.equal((await report(id)).status,'saved')
  assert.equal(library.lastReview()?.requestId,task.requestId)
})

test('记忆清空后，进行中的归纳失去写入权，重新投递的旧结果仍被拒绝',async t=>{
  const {library,task,review,report} = await setup(t)
  task.claimed()
  const page = await review()
  assert('evidence' in page)
  await library.memory({action:'clear',version:0})
  assert(task.signal.aborted)
  await assert.rejects(report(page.evidence[0].evidenceId))
  assert.deepEqual(library.snapshot().interests,[])
  assert.equal(library.lastReview(),undefined)
})

test('归纳已提交后记录会话状态失败，恢复以持久化回执为准',async t=>{
  const {manager,library,task,review,report,finish} = await setup(t)
  task.claimed()
  const page = await review()
  assert('evidence' in page)
  await report(page.evidence[0].evidenceId)
  const fail = t.mock.method(library,'updateReviewer',async()=>{throw Error('metadata offline')})
  finish()
  await setImmediate()
  assert.equal(library.reviewer()?.status,'running')
  fail.mock.restore()
  await manager.restore()
  assert.equal(library.reviewer()?.status,'idle')
  assert.equal(library.reviewer()?.lastReviewedAt,library.lastReview()?.at)
})
