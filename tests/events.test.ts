import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventService } from '../src/host/events.ts'
import type { EventSnapshot } from '../src/events.ts'
import type { Published } from '../src/shared.ts'
import { defaults } from '../src/settings.ts'
import { issues } from './fixtures.ts'

const sources = [{href:'https://news.example.org/announcement'}]
const now = Date.UTC(2026,11,1)

async function fixture() {
  let state: EventSnapshot = {version:0, events:[]}
  let offline = false
  const open = () => new EventService({
    global:{
      get: () => structuredClone(state),
      async set(next) {
        if (offline) throw new Error('offline')
        state = structuredClone(next)
      },
    },
    async close() {},
  }, () => now)
  const service = open()
  await service.action({action:'add', name:'新作', condition:'售价'})
  await service.action({action:'add', name:'新作', condition:'发售日期'})
  const {id:eventId, follows} = service.snapshot().events[0]
  const [price,date] = follows.map(follow => follow.id)
  const result = (id:string, summary:string) => ({conditionIds:[id], kind:'met', summary, sources})
  const results = [result(price,'公布价格'),result(date,'九月发行')]
  const plan = (run:string) => service.plan(run,undefined,defaults)
  plan('editor')
  return {service,open,eventId,price,date,results,plan,offline(value:boolean){offline=value}}
}

function edition(eventId:string, changeIds:string[]):Published {
  return {...issues[0], id:'issue', runId:'editor', sessionId:'lead', publishedAt:now,
    stories:[{...issues[0].stories[0], id:'article', eventId, changeIds}]}
}

test('同一核查的重复提交不产生新进展，并发旧分派不能覆盖已核查的条件',async()=>{
  const {service, eventId, results, plan} = await fixture()
  plan('other')
  const input = {eventId,results:[results[0]]}
  const [first, replay, stale] = await Promise.all([
    service.check('editor',input), service.check('editor',input), service.check('other',input),
  ])
  assert(first.changeId)
  assert.equal(replay.changeId,first.changeId)
  assert(!stale.ok)
  assert.equal(service.snapshot().events[0].checks.length,1)
  assert.deepEqual(plan('next').pending.map(item=>item.changeId),[first.changeId])
})

test('修订共同核查时，只替换对应条件的结论，批内冲突不落盘',async()=>{
  const {service,open,eventId,price,date,results} = await fixture()
  const prior = await service.check('editor',{eventId,results:[
    {conditionIds:[price,date],kind:'progress',summary:'联合发布预告',sources},
  ]})
  assert(prior.changeId)
  const revise = {...results[0],replaces:prior.checkId}
  const invalid = await service.check('editor',{eventId,results:[revise,{...results[1],replaces:'missing'}]})
  assert(!invalid.ok)
  assert.equal(service.snapshot().events[0].checks.length,1)
  const next = await service.check('editor',{eventId,results:[revise]})
  assert(next.changeId)
  const {pending} = open().plan('next',undefined,defaults)
  assert.deepEqual(new Map(pending.map(item=>[item.changeId,item.conditionIds])),
    new Map([[next.changeId,[price]],[prior.changeId,[date]]]))
})

test('跨事件或重复认领不能消耗进展，成功出刊只核销已落盘的变化',async()=>{
  const {service,open,eventId,results,plan} = await fixture()
  const checked = await service.check('editor',{eventId,results})
  const [price,date] = checked.results!.map(item=>item.changeId!)
  const draft = edition(eventId,[price])
  const duplicate = {...draft, stories:[...draft.stories,{...draft.stories[0],id:'another'}]}
  let writes = 0
  const save = async()=>{writes++}
  const other = await service.action({action:'add',name:'另一款游戏'})
  assert(other.event && other.event.id!==eventId)
  await assert.rejects(service.transactPublication(edition(other.event.id,[price]),save))
  await assert.rejects(service.transactPublication(duplicate,save))
  assert.equal(writes,0)
  await assert.rejects(service.transactPublication(draft,async()=>{throw new Error('disk')}),/disk/)
  assert.deepEqual(new Set(plan('retry').pending.map(item=>item.changeId)),new Set([price,date]))
  await service.transactPublication(draft,save)
  assert.equal(writes,1)
  const restored = open()
  await restored.reconcile([draft,draft])
  assert.deepEqual(restored.plan('next',undefined,defaults).pending.map(item=>item.changeId),[date])
})

test('正式刊物保存后事件索引写入失败，重启按已刊事实修复',async()=>{
  const {service,open,eventId,results,offline} = await fixture()
  const {changeId} = await service.check('editor',{eventId,results:[results[0]]})
  assert(changeId)
  const published = edition(eventId,[changeId])
  offline(true)
  const saved:Published[] = []
  await service.transactPublication(published,async()=>{saved.push(published)})
  assert.equal(saved.length,1)
  offline(false)
  const restored = open()
  assert.equal(restored.plan('before',undefined,defaults).pending.length,1)
  await restored.reconcile(saved)
  assert.equal(open().plan('after',undefined,defaults).pending.length,0)
  assert.equal(restored.snapshot().events[0].checks[0].reportedStoryId,'article')
})
