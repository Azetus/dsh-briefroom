import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { EventService, eventActionSchema, eventCheckSchema } from '../src/host/events.ts'
import type { EventAction, EventSnapshot } from '../src/events.ts'
import type { Story } from '../src/client/issues.ts'
import type { Published } from '../src/shared.ts'
import { defaults } from '../src/settings.ts'

const day=86_400_000
const start=Date.parse('2026-12-01T00:00:00.000Z')
const date=(offset:number)=>new Date(start+offset*day).toISOString()
const sources=['https://news.example.org/story']

function host() {
  let state:EventSnapshot={version:0,events:[]}
  let now=start
  let writes=0
  let fail=false
  const create=()=>new EventService({
    global:{
      get:()=>structuredClone(state),
      async set(next){
        if (fail) throw new Error('存储不可用')
        assert.deepEqual(JSON.parse(JSON.stringify(next)),next)
        state=structuredClone(next)
        writes++
      },
    },async close(){},
  },()=>now)
  return {create,get now(){return now},get writes(){return writes},
    advance(days:number){now+=days*day},offline(value:boolean){fail=value}}
}

function story(id:string,patch:Partial<Story>={}):Story {
  return {id,title:'报道 '+id,topic:'游戏',label:'发布',intro:'发布进度',
    chat:{opener:'消息',follow:'影响',details:['来源']},paragraphs:['详情'],cover:'city',
    sources:[{href:sources[0],title:'原始公告',publisher:'官网'}],questions:['何时？','为何？'],...patch}
}
function issue(article:Story,publishedAt=start):Published {
  const id='issue-'+article.id
  return {id,runId:id,sessionId:'editor',publishedAt,date:'12 月 1 日',day:'星期二',edition:'晚报',minutes:1,stories:[article]}
}

async function add(service:EventService,name:string,options:Partial<EventAction>={}) {
  const result=await service.action({action:'add',name,...options})
  assert(result.ok && result.event,result.message)
  assert.deepEqual(JSON.parse(JSON.stringify(result)),result)
  return result.event
}

test('零期刊追踪可按别名、规范化链接和 ID 查询，重复写入不多建，重启保留独立条件',async()=>{
  const db=host()
  const store=db.create()
  const event=await add(store,'LeWM',{aliases:['世界模型','https://EXAMPLE.org/project#intro'],condition:'有新论文'})
  const version=store.version
  assert.equal((await add(store,' 世界模型 ',{condition:'有新论文'})).id,event.id)
  assert.equal(db.writes,1)
  assert.equal(store.version,version)
  const second=await add(store,'https://example.org/project',{condition:'在游戏里复现'})
  assert.equal(second.id,event.id)
  assert.equal(second.follows.length,2)
  assert.equal(second.stories.length,0)
  const ambiguous=await store.action({action:'pause',eventId:event.id})
  assert.equal(ambiguous.status,'ambiguous')
  assert.equal(ambiguous.matches?.length,2)
  const followId=second.follows[0].id
  assert.equal((await store.action({action:'stop',followId,version})).status,'conflict')
  await store.action({action:'update',followId,condition:'出现正式论文时',priority:'high'})
  await store.action({action:'pause',followId})
  await store.close()
  const restart=db.create()
  const restored=await restart.action({action:'get',name:'LEWM'})
  assert.equal(restored.event?.follows[0].condition,'出现正式论文时')
  assert.deepEqual(restored.event?.follows.map(f=>f.status),['paused','active'])
  await restart.action({action:'resume',followId})
  assert.equal(restart.plan('a',undefined,defaults).checks[0].conditions.length,2)
  assert.equal((await restart.action({action:'list'})).events?.length,1)
})

test('同名歧义不猜测，未知目标、非公开链接和持久化失败不改动正式状态',async()=>{
  const db=host()
  const s=db.create()
  await add(s,'同名项目 A',{aliases:['同名']})
  const b=await add(s,'同名项目 B')
  await s.action({action:'update',eventId:b.id,aliases:['同名']})
  const duplicate=await s.action({action:'add',name:'同名'})
  assert.equal(duplicate.status,'ambiguous')
  assert.equal(duplicate.matches?.length,2)
  const before=s.snapshot()
  for (const command of [
    {action:'add',eventId:'fake',name:'不存在'},{action:'add',storyId:'demo'},
    {action:'add',name:'https://name:password@example.org'},
    {action:'add',name:'file:///private/key'},{action:'add',name:'无关内容',quote:'private'},
    {action:'add',name:'过期活动',until:date(-1)},
  ]) assert(!(await s.action(command)).ok)
  db.offline(true)
  await assert.rejects(s.action({action:'add',name:'不会保存'}),/存储不可用/)
  assert.deepEqual(s.snapshot(),before)
  assert.doesNotThrow(()=>z.toJSONSchema(eventActionSchema,{io:'input',target:'draft-7'}))
  assert.doesNotThrow(()=>z.toJSONSchema(eventCheckSchema,{io:'input',target:'draft-7'}))
})

test('未报道 → 基线 → 转载 → 达成但版面已满 → 重启刊登 → 后续更正 → 停止保留历史',async()=>{
  const db=host()
  let s=db.create()
  const {id:eventId}=await add(s,'新游戏',{condition:'官方确认发售日才报'})
  const verify=async(runId:string,kind:string,summary:string)=>{
    assert.equal(s.plan(runId,undefined,defaults).checks[0].eventId,eventId)
    const result=await s.check(runId,{eventId,kind,summary,sources})
    assert(result.ok,result.message)
    return result
  }
  await verify('first','baseline','尚未公布')
  db.advance(1)
  await verify('second','repost','转载旧采访')
  db.advance(1)
  const repeated=await verify('third','progress','尚未公布。')
  assert.equal(repeated.status,'repost')
  assert.equal(s.plan('full',undefined,defaults).pending.length,0)
  db.advance(3)
  const {changeId}=await verify('full','met','定于十二月二十日发售')
  assert(changeId)
  const unrelated=issue(story('other'),db.now)
  await s.transactPublication(unrelated,async()=>{})
  assert.equal(s.plan('next',undefined,defaults).pending[0].changeId,changeId)
  await s.close()
  s=db.create()
  const {pending,checks}=s.plan('next',undefined,defaults)
  assert.equal(checks.length,0)
  assert.equal(pending[0].previousId,undefined)
  const initial=issue(story('first',{eventId,changeId}),db.now)
  assert.throws(()=>s.validate([story('forgot',{eventId})]),/changeId/)
  await assert.rejects(s.transactPublication(initial,async()=>{throw new Error('未刊出')}),/未刊出/)
  assert.equal(s.plan('next',undefined,defaults).pending.length,1)
  await s.transactPublication(initial,async()=>{})
  assert.equal(s.plan('later',undefined,defaults).pending.length,0)
  assert.equal(s.eventFor('first'),eventId)
  assert.throws(()=>s.validate([story('repeat',{eventId,changeId,link:{id:'first',label:'前情'}})]),/待刊/)
  db.advance(1)
  const correction=await verify('correction','correction','更正为十二月二十一日')
  const report=story('new',{eventId,changeId:correction.changeId,link:{id:'first',label:'前情'}})
  assert.throws(()=>s.validate([report]),/correction/)
  report.correction='前次公告日期有误'
  await s.transactPublication(issue(report,db.now),async()=>{})
  await s.action({action:'stop',eventId})
  const {event}=await s.action({action:'get',eventId})
  assert.equal(event?.stories[0].previousId,'first')
  assert.equal(event?.stories[0].correction,report.correction)
  assert.equal(event?.checks[0].reportedStoryId,report.id)
  assert.equal(event?.checks[0].pending,false)
  assert.deepEqual(event?.checks[0].sources,sources)
  assert.equal(event?.follows[0].status,'stopped')
  db.advance(90)
  assert.deepEqual(s.plan('quiet',undefined,defaults),{pending:[],checks:[]})
})

test('按条件回报，失败不等于无变化，长期无变化逐步延长间隔，指定节点可提前复查',async()=>{
  const db=host()
  const s=db.create()
  const event=await add(s,'活动',{condition:'有正式日期'})
  const id=event.id
  const track=event.follows[0].id
  const second=await add(s,'活动',{condition:'有预售',slotId:'evening',intervalDays:2,milestone:date(2.5)})
  const verify=async(runId:string,kind:string,interval:number)=>{
    const plan=s.plan(runId,'morning',defaults)
    assert.deepEqual(plan.checks[0].conditions.map(f=>f.id),[track])
    const result=await s.check(runId,{eventId:id,kind,summary:'核查结果',sources:kind==='failed'?[]:sources})
    assert(result.ok,result.message)
    const [a,b]=s.snapshot().events[0].follows
    assert.equal(a.nextAt,db.now+interval*day)
    assert.equal(b.lastCheckedAt,undefined)
    assert.equal(s.plan(runId+'-too-early','morning',defaults).checks.length,0)
    db.advance(interval)
  }
  const other=s.plan('joint',['morning','evening'],defaults)
  assert.equal(other.checks[0].conditions.length,2)
  assert.equal(other.checks[0].conditions[1].id,second.follows[1].id)
  await verify('missed','failed',1/4)
  assert.equal(s.snapshot().events[0].follows[0].unchangedCount,0)
  for (const days of [1,3,7,14,14]) await verify('same-'+db.now,'unchanged',days)
  const fresh=host()
  const a=fresh.create()
  const due=await add(a,'节点',{intervalDays:10,milestone:date(2.5),until:date(5)})
  a.plan('now',undefined,defaults)
  await a.check('now',{eventId:due.id,kind:'baseline',summary:'尚在筹备',sources})
  assert.equal(a.snapshot().events[0].follows[0].nextAt,start+day*1.5)
  fresh.advance(6)
  assert.equal(a.plan('expired',undefined,defaults).checks.length,0)
})

test('旧刊按首篇或真实前情恢复，人工拆分持久化，纠正关联后拒绝混淆的前情',async()=>{
  const db=host()
  const s=db.create()
  const first=issue(story('a'))
  const second=issue(story('b',{eventId:'a',link:{id:'a',label:'过去'}}),start+day)
  await s.reconcile([second,first])
  assert.equal(s.eventFor('a'),'a')
  assert.equal(s.eventFor('b'),'a')
  await s.action({action:'add',storyId:'a'})
  const split=await s.action({action:'split',storyId:'b',name:'另一件事'})
  assert(split.ok && split.event)
  const id=split.event.id
  assert.notEqual(id,'a')
  const restored=db.create()
  await restored.reconcile([first,second])
  assert.equal(restored.eventFor('b'),id)
  assert.equal(restored.eventFor('a'),'a')
  const update=story('c',{eventId:'a',link:{id:'b',label:'前情'}})
  assert.throws(()=>restored.validate([update]),/其他事件/)
  update.eventId=id
  assert.doesNotThrow(()=>restored.validate([update]))
  assert.throws(()=>restored.validate([update,{...update,id:'d'}]),/一次/)
  assert.throws(()=>restored.validate([story('e',{eventId:'unknown'})]),/找不到/)
  assert.throws(()=>restored.validate([story('f',{eventId:id})]),/previousId/)
  assert.equal(second.stories[0].eventId,'a')
})

test('并发时段和旧尝试不会重复记核查，陌生候选或失效条件不可写入',async()=>{
  const s=host().create()
  const {id:eventId}=await add(s,'测试')
  const input={eventId,kind:'progress',summary:'已发布草案',sources}
  assert(!(await s.check('fake',input)).ok)
  s.plan('morning',undefined,defaults)
  s.plan('noon',undefined,defaults)
  assert(!(await s.check('morning',{...input,sources:[]})).ok)
  assert(!(await s.check('morning',{...input,conditionIds:['unknown']})).ok)
  const [original,replay,other]=await Promise.all([
    s.check('morning',input),s.check('morning',input),s.check('noon',input),
  ])
  assert.equal(original.changeId,replay.changeId)
  assert(!other.ok)
  assert.equal(s.snapshot().events[0].checks.length,1)
  assert.equal(s.plan('next',undefined,defaults).pending.length,1)
  await s.action({action:'pause',eventId})
  assert.equal(s.plan('paused',undefined,defaults).pending.length,0)
  assert.throws(()=>s.validate([story('publish',{eventId,changeId:original.changeId})]),/暂停/)
  await s.action({action:'resume',eventId})
  s.plan('stale',undefined,defaults)
  await s.action({action:'update',eventId,condition:'需确认新节点'})
  assert(!(await s.check('stale',input)).ok)
  assert.equal(s.plan('new-condition',undefined,defaults).pending.length,0)
})

test('写请求排队时复核读者授权，拒绝时不泄漏状态或保存操作',async()=>{
  const db=host()
  const s=db.create()
  let permitted=true
  const call=s.action({action:'add',name:'授权变更'},undefined,()=>{
    if (!permitted) throw new Error('已失效')
  })
  permitted=false
  await assert.rejects(call,/已失效/)
  assert.equal(db.writes,0)
  assert.equal(s.snapshot().events.length,0)
})

test('表单回传空默认值不重置退避。时段限定的待刊变化不会越界关联',async()=>{
  const db=host()
  const s=db.create()
  const {id:eventId}=await add(s,'海外公告',{slotId:'weekly'})
  s.plan('run','weekly',defaults)
  const {changeId}=await s.check('run',{eventId,kind:'progress',summary:'有新公告',sources})
  assert(changeId)
  const follow=s.snapshot().events[0].follows[0]
  db.advance(0.25)
  await s.action({action:'update',eventId,priority:'high',intervalDays:null,milestone:null})
  assert.equal(s.snapshot().events[0].follows[0].nextAt,follow.nextAt)
  const draft=story('draft',{eventId,changeId})
  assert.throws(()=>s.validate([draft],'morning'),/时段/)
  assert.doesNotThrow(()=>s.validate([draft],['morning','weekly']))
  assert(!s.plan('other','morning',defaults).pending.length)
})

test('版面与核查量独立，逾期轮换不把未查计为无变化，严格范围隔离，同次重算稳定',async()=>{
  const db=host()
  const s=db.create()
  const fields={...defaults,maxStories:1,minStories:1}
  const old=await add(s,'老游戏')
  db.advance(20)
  for(let i=0;i<10;i++) await add(s,'电影 '+i,{priority:'high',condition:'首映'})
  const first=s.plan('one',undefined,fields)
  assert.equal(first.checks.length,3)
  assert.equal(first.checks[0].eventId,old.id)
  assert.deepEqual(first,s.plan('one',undefined,fields))
  const second=s.plan('two',undefined,fields)
  assert(!first.checks.slice(1).some(c=>second.checks.some(d=>c.eventId===d.eventId)))
  assert(s.snapshot().events.every(e=>!e.follows[0].lastCheckedAt))
  const scoped=s.plan('three',undefined,{...fields,scope:'only',topics:['游戏']})
  assert.deepEqual(scoped.checks.map(c=>c.eventId),[old.id])
  assert(!(await s.check('three',{eventId:first.checks[1].eventId,kind:'failed',summary:'外部'})).ok)
})

test('本期只查到基线、转载、无变化或无法核实时，不允许把同一事件包装成新报道',async()=>{
  for (const kind of ['baseline','repost','unchanged','failed']) {
    const s=host().create()
    await s.reconcile([issue(story('original'))])
    await s.action({action:'add',storyId:'original'})
    const article=story('reprint',{eventId:'original',link:{id:'original',label:'原话'}})
    const draft=issue(article)
    s.plan(draft.runId,undefined,defaults)
    const result=await s.check(draft.runId,{eventId:'original',kind,summary:'没有新变化',sources})
    assert(result.ok)
    let writes=0
    await assert.rejects(s.transactPublication(draft,async()=>{writes++}),/本期核查/)
    assert.equal(writes,0)
    assert.equal(s.eventFor('reprint'),undefined)
    // The negative check concerns this run and event, not unrelated discoveries.
    await s.transactPublication({...draft,stories:[story('other')]},async()=>{writes++})
    assert.equal(writes,1)
  }
})

test('本期无新变化时可明确补刊上期积压的有效进展，不能漏填或伪造 changeId',async()=>{
  const db=host()
  const s=db.create()
  const {id:eventId}=await add(s,'待刊事件')
  s.plan('previous',undefined,defaults)
  const {changeId}=await s.check('previous',{eventId,kind:'met',summary:'发售日确定',sources})
  assert(changeId)
  db.advance(1)
  const draft=issue(story('first',{eventId}),db.now)
  s.plan(draft.runId,undefined,defaults)
  assert((await s.check(draft.runId,{eventId,kind:'unchanged',summary:'上次公告仍有效',sources})).ok)
  await assert.rejects(s.transactPublication(draft,async()=>{}),/changeId/)
  draft.stories[0].changeId='not-a-receipt'
  await assert.rejects(s.transactPublication(draft,async()=>{}),/changeId/)
  draft.stories[0].changeId=changeId
  await s.transactPublication(draft,async()=>{})
  assert.equal(s.plan('next',undefined,defaults).pending.length,0)
  assert.equal(s.snapshot().events[0].checks[1].reportedStoryId,'first')
})

test('重启回填旧刊时索引暂不可写，仍可按刊物读取，恢复后重存索引',async()=>{
  const db=host()
  const s=db.create()
  const pub=issue(story('old'))
  db.offline(true)
  await s.reconcile([pub])
  assert.equal(s.eventFor('old'),'old')
  assert.equal(db.writes,0)
  db.offline(false)
  await s.reconcile([pub])
  assert.equal(db.writes,1)
  assert.equal(db.create().eventFor('old'),'old')
})

test('发布后事件索引写入中断，重启按已刊事实幂等修复，未保存的原稿不会消费进展',async()=>{
  const db=host()
  const s=db.create()
  const {id:eventId}=await add(s,'草案')
  s.plan('run',undefined,defaults)
  const {changeId}=await s.check('run',{eventId,kind:'met',summary:'已定稿',sources})
  const pub=issue(story('published',{eventId,changeId}))
  db.offline(true)
  let saved=false
  await s.transactPublication(pub,async()=>{saved=true})
  assert(saved)
  assert.equal(s.plan('another',undefined,defaults).pending.length,0)
  db.offline(false)
  const next=db.create()
  assert.equal(next.plan('before',undefined,defaults).pending.length,1)
  await next.reconcile([pub])
  const writes=db.writes
  await next.reconcile([pub,pub])
  assert.equal(db.writes,writes)
  assert.equal(next.plan('after',undefined,defaults).pending.length,0)
  assert.equal(next.snapshot().events[0].checks[0].reportedStoryId,'published')
})

test('发布和人工拆分不会穿插。先持久化的报道使用原事件，拆分后旧链接需要重新核对',async()=>{
  const s=host().create()
  await s.reconcile([issue(story('a')),issue(story('b',{eventId:'a'}),start+day)])
  const eventId='a'
  const update=issue(story('c',{eventId,link:{id:'b',label:'前情'}}),start+2*day)
  const order:string[]=[]
  const written=s.transactPublication(update,async()=>{
    order.push('writing')
    await new Promise<void>(resolve=>setImmediate(resolve))
    order.push('issued')
  })
  const split=s.action({action:'split',storyId:'b',name:'拆分'}).then(()=>order.push('split'))
  await Promise.all([written,split])
  assert.deepEqual(order,['writing','issued','split'])
  assert.equal(s.eventFor('c'),eventId)
  assert.notEqual(s.eventFor('b'),eventId)
})

test('历史和关注数量增长不放大主编输入，仅附加有限窗口',async()=>{
  const s=host().create()
  const history=Array.from({length:300},(_,i)=>issue(story('s'+i)))
  await s.reconcile(history)
  for(let i=0;i<60;i++) await add(s,'公开事件'+String(i).padStart(3,'0'))
  const first=s.plan('one',undefined,defaults)
  await s.reconcile(Array.from({length:300},(_,i)=>issue(story('new'+i))))
  const next=s.plan('two',undefined,defaults)
  assert.equal(next.checks.length,3)
  assert.equal(JSON.stringify(next).length,JSON.stringify(first).length)
  assert(!JSON.stringify(next).includes('报道 '))
  assert.equal((await s.action({action:'list'})).events?.length,20)
  assert.equal((await s.action({action:'list',offset:59})).events?.length,1)
})
