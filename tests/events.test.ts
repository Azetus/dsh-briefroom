import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { EventService, eventActionSchema, eventCheckSchema } from '../src/host/events.ts'
import { trackingPrompt } from '../src/host/tracking-prompt.ts'
import type { EventAction, EventSnapshot } from '../src/events.ts'
import type { Story } from '../src/client/issues.ts'
import type { Published } from '../src/shared.ts'
import { defaults } from '../src/settings.ts'

const day=86_400_000
const start=Date.parse('2026-12-01T00:00:00.000Z')
const date=(offset:number)=>new Date(start+offset*day).toISOString()
const sources=[{href:'https://news.example.org/story'}]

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
    sources:[{...sources[0],title:'原始公告',publisher:'官网'}],questions:['何时？','为何？'],...patch}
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
  const {id:eventId,follows}=await add(s,'新游戏',{condition:'官方确认发售日才报'})
  const verify=async(runId:string,kind:string,summary:string)=>{
    assert.equal(s.plan(runId,undefined,defaults).checks[0].eventId,eventId)
    const result=await s.check(runId,{eventId,results:[{conditionIds:[follows[0].id],kind,summary,sources}]})
    assert(result.ok,result.message)
    return result
  }
  await verify('first','baseline','尚未公布')
  db.advance(1)
  await verify('second','repost','转载旧采访')
  db.advance(1)
  const repeated=await verify('third','repost','尚未公布。')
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
  const initial=issue(story('first',{eventId,changeIds:[changeId]}),db.now)
  assert.doesNotThrow(()=>s.validate([story('independent',{eventId})]))
  await assert.rejects(s.transactPublication(initial,async()=>{throw new Error('未刊出')}),/未刊出/)
  assert.equal(s.plan('next',undefined,defaults).pending.length,1)
  await s.transactPublication(initial,async()=>{})
  assert.equal(s.plan('later',undefined,defaults).pending.length,0)
  assert.equal(s.eventFor('first'),eventId)
  assert.throws(()=>s.validate([story('repeat',{eventId,changeIds:[changeId],link:{id:'first',label:'前情'}})]),/待刊/)
  db.advance(1)
  const correction=await verify('correction','correction','更正为十二月二十一日')
  assert(correction.changeId)
  const report=story('new',{eventId,changeIds:[correction.changeId],link:{id:'first',label:'前情'}})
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
    assert.deepEqual(plan.checks[0].conditions.map(f=>f.conditionId),[track])
    const result=await s.check(runId,{eventId:id,results:[{conditionIds:[track],kind,summary:'核查结果',sources:kind==='failed'?[]:sources}]})
    assert(result.ok,result.message)
    const [a,b]=s.snapshot().events[0].follows
    assert.equal(a.nextAt,db.now+interval*day)
    assert.equal(b.lastCheckedAt,undefined)
    assert.equal(s.plan(runId+'-too-early','morning',defaults).checks.length,0)
    db.advance(interval)
  }
  const other=s.plan('joint',['morning','evening'],defaults)
  assert.equal(other.checks[0].conditions.length,2)
  assert.equal(other.checks[0].conditions[1].conditionId,second.follows[1].id)
  await verify('missed','failed',1/4)
  assert.equal(s.snapshot().events[0].follows[0].unchangedCount,0)
  for (const days of [1,3,7,14,14]) await verify('same-'+db.now,'unchanged',days)
  const fresh=host()
  const a=fresh.create()
  const due=await add(a,'节点',{intervalDays:10,milestone:date(2.5),until:date(5)})
  a.plan('now',undefined,defaults)
  await a.check('now',{eventId:due.id,results:[{conditionIds:[due.follows[0].id],kind:'baseline',summary:'尚在筹备',sources}]})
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
  assert.doesNotThrow(()=>restored.validate([update,{...update,id:'d',title:'独立进展'}]))
  assert.throws(()=>restored.validate([story('e',{eventId:'unknown'})]),/找不到/)
  assert.throws(()=>restored.validate([story('f',{eventId:id})]),/previousId/)
  assert.equal(second.stories[0].eventId,'a')
})

test('并发时段和旧尝试不会重复记核查，陌生候选或失效条件不可写入',async()=>{
  const s=host().create()
  const {id:eventId,follows}=await add(s,'测试')
  const input={eventId,results:[{conditionIds:[follows[0].id],kind:'progress',summary:'已发布草案',sources}]}
  assert(!(await s.check('fake',input)).ok)
  s.plan('morning',undefined,defaults)
  s.plan('noon',undefined,defaults)
  assert(!(await s.check('morning',{eventId,results:[{...input.results[0],sources:[]}]})).ok)
  assert(!(await s.check('morning',{eventId,results:[{...input.results[0],conditionIds:['unknown']}]})).ok)
  const [original,replay,other]=await Promise.all([
    s.check('morning',input),s.check('morning',input),s.check('noon',input),
  ])
  assert.equal(original.changeId,replay.changeId)
  assert(!other.ok)
  assert.equal(s.snapshot().events[0].checks.length,1)
  assert.equal(s.plan('next',undefined,defaults).pending.length,1)
  await s.action({action:'pause',eventId})
  assert.equal(s.plan('paused',undefined,defaults).pending.length,0)
  const changeIds=[original.changeId!]
  assert.throws(()=>s.validate([story('publish',{eventId,changeIds})]),/暂停/)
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
  const {id:eventId,follows}=await add(s,'海外公告',{slotId:'weekly'})
  s.plan('run','weekly',defaults)
  const {changeId}=await s.check('run',{eventId,results:[{conditionIds:[follows[0].id],kind:'progress',summary:'有新公告',sources}]})
  assert(changeId)
  const follow=s.snapshot().events[0].follows[0]
  db.advance(0.25)
  await s.action({action:'update',eventId,priority:'high',intervalDays:null,milestone:null})
  assert.equal(s.snapshot().events[0].follows[0].nextAt,follow.nextAt)
  const draft=story('draft',{eventId,changeIds:[changeId]})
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
  assert(!(await s.check('three',{eventId:first.checks[1].eventId,results:[{conditionIds:[first.checks[1].conditions[0].conditionId],kind:'failed',summary:'外部'}]})).ok)
})

test('审批核查只有基线、转载、无变化或未核实时，仍可单独报道同一收购案的报价变化',async()=>{
  for (const kind of ['baseline','repost','unchanged','failed']) {
    const s=host().create()
    await s.reconcile([issue(story('original'))])
    const tracking=await s.action({action:'add',storyId:'original',condition:'监管审批'})
    const article=story('bid',{eventId:'original',title:'收购报价提高',link:{id:'original',label:'收购案'}})
    const draft=issue(article)
    s.plan(draft.runId,undefined,defaults)
    const result=await s.check(draft.runId,{eventId:'original',results:[{conditionIds:[tracking.event!.follows[0].id],kind,summary:'审批进度',sources}]})
    assert(result.ok)
    const before=s.snapshot().events[0]
    await s.transactPublication(draft,async()=>{})
    assert.equal(s.eventFor('bid'),'original')
    const after=s.snapshot().events[0]
    assert.deepEqual(after.checks,before.checks)
    assert.deepEqual(after.follows,before.follows)
  }
})

test('独立报道不认领无关待刊，可明确补刊有效进展，不能伪造 changeId',async()=>{
  const db=host()
  const s=db.create()
  const {id:eventId,follows}=await add(s,'待刊事件')
  s.plan('previous',undefined,defaults)
  const {changeId}=await s.check('previous',{eventId,results:[{conditionIds:[follows[0].id],kind:'met',summary:'发售日确定',sources}]})
  assert(changeId)
  db.advance(1)
  const draft=issue(story('price',{eventId,title:'首次公布价格'}),db.now)
  s.plan(draft.runId,undefined,defaults)
  assert((await s.check(draft.runId,{eventId,results:[{conditionIds:[follows[0].id],kind:'unchanged',summary:'上次公告仍有效',sources}]})).ok)
  await s.transactPublication(draft,async()=>{})
  assert.deepEqual(s.plan('defer',undefined,defaults).pending.map(c=>c.changeId),[changeId])
  const next=issue(story('date',{eventId,title:'发售日确定',link:{id:'price',label:'前情'},changeIds:['not-a-receipt']}),db.now+1)
  await assert.rejects(s.transactPublication(next,async()=>{}),/changeId/)
  next.stories[0].changeIds=[changeId]
  await s.transactPublication(next,async()=>{})
  assert.equal(s.plan('next',undefined,defaults).pending.length,0)
  assert.equal(s.snapshot().events[0].checks[1].reportedStoryId,'date')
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
  const {id:eventId,follows}=await add(s,'草案')
  s.plan('run',undefined,defaults)
  const {changeId}=await s.check('run',{eventId,results:[{conditionIds:[follows[0].id],kind:'met',summary:'已定稿',sources}]})
  assert(changeId)
  const pub=issue(story('published',{eventId,changeIds:[changeId]}))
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

async function game(s:EventService) {
  for (const condition of ['售价','发售日期','中文支持','登陆平台']) await add(s,'新作',{condition})
  const {id:eventId,follows}=s.snapshot().events[0]
  const [price,date,language,platform]=follows.map(f=>f.id)
  return {eventId,price,date,language,platform}
}

test('同一次提交分别核查售价、发售日和语言，未查平台的调度与历史不变',async()=>{
  const db=host()
  const s=db.create()
  const {eventId,price,date,language,platform}=await game(s)
  s.plan('initial',undefined,defaults)
  const input={eventId,results:[
    {conditionIds:[price],kind:'met',summary:'首度公布售价 50 元',sources},
    {conditionIds:[date],kind:'unchanged',summary:'按原计划发售',sources},
    {conditionIds:[language],kind:'failed',summary:'官方资料不全',unresolved:'简体中文支持情况'},
  ]}
  const first=await s.check('initial',input)
  assert(first.ok)
  assert.equal(first.results?.length,3)
  const changeId=first.results![0].changeId
  assert(changeId)
  assert.deepEqual(first.results?.map(r=>r.changeId),[changeId,undefined,undefined])
  const writes=db.writes
  const restart=db.create()
  const replay=await restart.check('initial',input)
  assert(replay.duplicate)
  assert.deepEqual(replay.results,first.results)
  assert.equal(db.writes,writes)
  assert.deepEqual((await restart.action({action:'list'})).events?.[0].checks.map(c=>c.kind),['met','unchanged','failed'])
  const event=restart.snapshot().events[0]
  assert.deepEqual(event.checks.map(c=>c.conditionLabels),[['售价'],['发售日期'],['中文支持']])
  assert.deepEqual(event.follows.map(f=>f.nextAt),[start+day,start+day,start+day/4,start])
  assert.deepEqual(event.follows.map(f=>f.unchangedCount),[0,1,0,0])
  assert.equal(event.follows.at(-1)!.lastCheckedAt,undefined)
  const plan=restart.plan('after',undefined,defaults)
  assert.deepEqual(plan.checks[0].conditions.map(f=>f.conditionId),[platform])
  assert.deepEqual(plan.pending.map(c=>c.changeId),[changeId])
  db.advance(1)
  const next=restart.plan('new-day',undefined,defaults)
  assert.equal(next.checks[0].conditions.find(f=>f.conditionId===price)?.latest,'首度公布售价 50 元')
  assert.equal(next.checks[0].conditions.find(f=>f.conditionId===date)?.latest,'按原计划发售')
  assert.equal(next.checks[0].conditions.find(f=>f.conditionId===language)?.unresolved,'简体中文支持情况')
  const prompt=trackingPrompt(next)
  assert.match(prompt,/首度公布/)
  assert.match(prompt,/简体中文支持情况/)
  assert.doesNotMatch(prompt,/news\.example/)
})

test('逐项核查先验证整个批次，错误的单项、重复条件和期间修改均不产生部分写入',async()=>{
  const db=host()
  const s=db.create()
  const {eventId,price,date}=await game(s)
  s.plan('daily',undefined,defaults)
  const a={conditionIds:[price],kind:'met',summary:'正式公布售价',sources}
  const b={conditionIds:[date],kind:'progress',summary:'延期',sources}
  const before=s.snapshot()
  for (const input of [
    {results:[]},{kind:'progress',summary:'额外',results:[a]},
    {conditionIds:[price],results:[a]},{results:[a,a]},
    {results:[a,{...b,conditionIds:['invalid']}]},
    {results:[a,{...b,sources:[]}]},
    {results:[a,{...b,sources:[sources[0],{href:sources[0].href+'#duplicate'}]}]},
    {results:[a,{...b,sources:[{...sources[0],reading:'title'}]}]},
    {results:[a,{...b,sources:[{href:'https://user:secret@other.example/'}]}]},
    {results:[a,{...b,kind:'correction'}]},
  ]) {
    const result=await s.check('daily',{eventId,...input})
    assert(!result.ok)
    assert.deepEqual(s.snapshot(),before)
  }
  await s.action({action:'update',followId:date,condition:'只关注新发售日'})
  const amended=s.snapshot()
  assert(!(await s.check('daily',{eventId,results:[a,b]})).ok)
  assert.deepEqual(s.snapshot(),amended)
  assert((await s.check('daily',{eventId,results:[a]})).ok)
})

test('同事件同期分稿逐篇认领进展，跨稿重复整批拒绝，重启回放和读者拆分按报道 ID 生效',async()=>{
  const db=host()
  const s=db.create()
  const {eventId,price,date,language}=await game(s)
  const draft=issue(story('price',{eventId}))
  s.plan(draft.runId,undefined,defaults)
  const changes=await s.check(draft.runId,{eventId,results:[price,date,language].map((conditionId,i)=>({
    conditionIds:[conditionId],kind:'met',summary:['公布售价','公布发售日','确认中文支持'][i],sources,
  }))})
  const [a,b,c]=changes.results!.map(r=>r.changeId!)
  draft.stories[0].changeIds=[a]
  draft.stories.push(story('launch',{eventId,changeIds:[b,a]}))
  let writes=0
  const save=async()=>{writes++}
  await assert.rejects(s.transactPublication(draft,save),/changeId/)
  assert.equal(writes,0)
  assert.equal(s.eventFor('price'),undefined)
  assert.deepEqual(s.plan('retry',undefined,defaults).pending.map(p=>p.changeId),[a,b,c])
  draft.stories[1].changeIds=[b,c]
  await s.transactPublication(draft,save)
  assert.equal(writes,1)
  const restored=db.create()
  await restored.reconcile([draft,draft])
  const event=restored.snapshot().events[0]
  assert.deepEqual(event.stories.map(r=>r.storyId),['price','launch'])
  assert.deepEqual(event.checks.map(c=>c.reportedStoryId),['price','launch','launch'])
  const split=await restored.action({action:'split',storyId:'price',name:'另一项目的价格'})
  assert(split.ok)
  await restored.reconcile([draft])
  assert.notEqual(restored.eventFor('price'),eventId)
  assert.equal(restored.eventFor('launch'),eventId)
  assert.deepEqual(restored.plan('after',undefined,defaults).pending.map(p=>p.changeId),[a])
})

test('同一事件可只刊部分进展，其余保留；重启、再核与补刊均不会更改无关条件的间隔',async()=>{
  const db=host()
  const s=db.create()
  const {eventId,price,date,language,platform}=await game(s)
  for (const runId of ['one','two']) {
    s.plan(runId,undefined,defaults)
    assert((await s.check(runId,{eventId,results:[{conditionIds:[platform],kind:'unchanged',summary:'仍只登陆原平台',sources}]})).ok)
    db.advance(1)
  }
  s.plan('three',undefined,defaults)
  const changes=await s.check('three',{eventId,results:[price,date,language].map((conditionId,i)=>({
    conditionIds:[conditionId],kind:'met',summary:['发布售价','发售日期确定','确认中文'][i],sources,
  }))})
  assert(changes.ok)
  const [a,b,c]=changes.results!.map(r=>r.changeId!)
  assert.deepEqual(s.plan('after',undefined,defaults).pending.map(c=>c.changeId),[a,b,c])
  for(const changeIds of [[a,a],[a,'fake'],[],Array.from({length:9},(_,i)=>String(i))]) {
    assert.throws(()=>s.validate([story('bad',{eventId,changeIds})]),/changeId/)
  }
  const first=issue(story('price',{eventId,changeIds:[a]}),db.now)
  await assert.rejects(s.transactPublication(first,async()=>{throw new Error('存稿失败')}),/存稿失败/)
  assert.equal(s.plan('again',undefined,defaults).pending.length,3)
  await s.transactPublication(first,async()=>{})
  const restarted=db.create()
  const deferred=restarted.plan('defer',undefined,defaults)
  assert.deepEqual(deferred.pending.map(c=>c.changeId),[b,c])
  assert.equal(restarted.snapshot().events[0].follows[3].nextAt,start+4*day)
  db.advance(1)
  const next=restarted.plan('new',undefined,defaults)
  assert.deepEqual(next.checks[0].conditions.find(f=>f.conditionId===price)?.reported,{storyId:'price',summary:'发布售价'})
  assert.equal(next.checks[0].conditions.find(f=>f.conditionId===date)?.reported,undefined)
  const combined=issue(story('release',{eventId,changeIds:[b,c],link:{id:'price',label:'前情'}}),db.now)
  await restarted.action({action:'pause',followId:language})
  await assert.rejects(restarted.transactPublication(combined,async()=>{}),/暂停/)
  await restarted.action({action:'resume',followId:language})
  db.offline(true)
  await restarted.transactPublication(combined,async()=>{})
  db.offline(false)
  const recovered=db.create()
  await recovered.reconcile([first,combined,combined])
  assert.deepEqual(recovered.snapshot().events[0].checks.slice(0,3).map(c=>c.reportedStoryId),['price','release','release'])
  assert.deepEqual(recovered.plan('after-repair',undefined,defaults).pending,[])
})

test('Agent 决定跨语言转载和真实回退，文本匹配只提醒，不覆盖另一条件的核查结果',async()=>{
  const db=host()
  const s=db.create()
  const {eventId,price,date}=await game(s)
  const check=async(runId:string,id:string,kind:string,summary:string)=>{
    s.plan(runId,undefined,defaults)
    const result=await s.check(runId,{eventId,results:[{conditionIds:[id],kind,summary,sources}]})
    assert(result.ok,result.message)
    db.advance(1)
    return result
  }
  await check('a',date,'baseline','5 月 1 日')
  const repeat=await check('translation',date,'repost','May 1')
  assert.equal(repeat.changeId,undefined)
  await check('b',date,'progress','6 月 1 日')
  const rollback=await check('a2',date,'progress','5 月 1 日。')
  assert(rollback.changeId)
  assert.match(rollback.message,/相同摘要/)
  const other=await check('c',price,'met','5 月 1 日')
  assert(other.changeId)
  assert.doesNotMatch(other.message,/相同摘要/)
  await s.action({action:'update',followId:date,condition:'发售时间对应哪个时区'})
  assert.deepEqual(s.plan('current',undefined,defaults).pending.map(c=>c.changeId),[other.changeId])
  assert.equal(s.plan('current',undefined,defaults).checks[0].conditions.find(f=>f.conditionId===date)?.latest,undefined)
  await s.action({action:'stop',followId:price})
  assert(!s.snapshot().events[0].checks.some(c=>c.pending))
  assert.deepEqual(s.snapshot().events[0].checks[1].conditionLabels,['发售日期'])
})

test('多条件共同结果作为整体读取，部分修改不会抹去其他条件的待刊进展',async()=>{
  const db=host()
  const s=db.create()
  const {eventId,price,date}=await game(s)
  s.plan('batch',undefined,defaults)
  const {changeId}=await s.check('batch',{eventId,results:[{conditionIds:[price,date],kind:'progress',summary:'联合发布预告',sources}]})
  db.advance(1)
  const restart=db.create()
  const candidate=restart.plan('next',undefined,defaults).checks[0]
  assert.deepEqual(candidate.shared,[{conditionIds:[price,date],latest:'联合发布预告'}])
  assert(candidate.conditions.every(c=>!c.latest))
  await restart.action({action:'update',followId:price,condition:'打折时通知'})
  const updated=restart.plan('new',undefined,defaults).pending
  assert.deepEqual(updated.map(c=>c.changeId),[changeId])
  assert.deepEqual(updated[0].conditionIds,[date])
  assert.deepEqual(restart.snapshot().events[0].checks[0].conditionLabels,['售价','发售日期'])
})

test('待刊最多四条，先覆盖不同事件，轮换同一事件的多项达成，重取计划保留有效项',async()=>{
  const db=host()
  const s=db.create()
  const {eventId,price,date,language,platform}=await game(s)
  const other=await add(s,'另一事件')
  s.plan('collect',undefined,defaults)
  const first=await s.check('collect',{eventId,results:[price,date,language,platform].map(conditionId=>({
    conditionIds:[conditionId],kind:'met',summary:'条件达成',sources,
  }))})
  const second=await s.check('collect',{eventId:other.id,results:[{conditionIds:[other.follows[0].id],kind:'progress',summary:'另有进展',sources}]})
  const [a,b,c,d]=first.results!.map(r=>r.changeId!)
  const ids=(run:string)=>s.plan(run,undefined,defaults).pending.map(p=>p.changeId)
  const one=ids('one')
  assert.deepEqual(one,[a,second.changeId,b,c])
  const writes=db.writes
  db.advance(1/24)
  assert.deepEqual(ids('one'),one)
  assert.deepEqual(ids('two'),[d,second.changeId,a,b])
  assert.deepEqual(ids('one'),one)
  assert.equal(db.writes,writes)
  await s.action({action:'pause',followId:price})
  assert.deepEqual(ids('one'),[second.changeId,b,c,d])
  assert.equal(s.snapshot().events.flatMap(e=>e.checks).filter(c=>c.pending).length,5)
})

test('长期搁置的高优先级待刊不会永久挡住普通进展，新更正仍可及时出现',async()=>{
  const db=host()
  const writer=db.create()
  const low:string[]=[]
  for(let i=0;i<8;i++) {
    const event=await add(writer,'主题'+i)
    writer.plan('run'+i,undefined,defaults)
    const result=await writer.check('run'+i,{eventId:event.id,results:[{conditionIds:[event.follows[0].id],kind:i<4?'met':'progress',summary:'进展'+i,sources}]})
    assert.ok(result.changeId)
    if(i>=4) low.push(result.changeId)
  }
  await writer.reconcile([issue(story('original'))])
  const tracking=await writer.action({action:'add',storyId:'original'})
  const s=db.create()
  const first=s.plan('one',undefined,defaults)
  assert.deepEqual(first.pending.map(c=>c.kind),['met','met','met','met'])
  const correction=await s.check('one',{eventId:'original',results:[{conditionIds:[tracking.event!.follows[0].id],kind:'correction',summary:'旧稿有误',sources}]})
  assert.ok(correction.changeId)
  const second=s.plan('two',undefined,defaults).pending
  assert.equal(second.length,4)
  assert.equal(second[0].changeId,correction.changeId)
  const shown=new Set([...second,...s.plan('three',undefined,defaults).pending].map(c=>c.changeId))
  assert.ok(low.every(id=>shown.has(id)))
})

test('同一分钟内过期的追踪条件不再保留待刊或核查资格',async()=>{
  const db=host()
  const s=db.create()
  const until=new Date(start+30_000).toISOString()
  const event=await add(s,'临时活动',{until})
  s.plan('now',undefined,defaults)
  await s.check('now',{eventId:event.id,results:[{conditionIds:[event.follows[0].id],kind:'met',summary:'活动开始',sources}]})
  await add(s,'另一临时活动',{until})
  const now=s.plan('next',undefined,defaults)
  assert.equal(now.pending.length,1)
  assert.equal(now.checks.length,1)
  db.advance(31_000/day)
  assert.deepEqual(s.plan('next',undefined,defaults),{pending:[],checks:[]})
})

test('普通会话能看到低频条件的末次结果和更早的待刊摘要，既不展开全部历史也不改持久化状态',async()=>{
  const db=host()
  const s=db.create()
  const {eventId,price,date,language}=await game(s)
  for(let i=0;i<12;i++) {
    const run='round'+i
    s.plan(run,undefined,defaults)
    const result=await s.check(run,{eventId,results:[i<2
      ? {conditionIds:[price],kind:'met',summary:'公布售价'+i+'🎮'.repeat(200),sources:[{href:'https://private.example/old'}]}
      : {conditionIds:[i===2?price:date],kind:'failed',summary:i===2?'无法核实价格':'仍无法确认日期'+i},
    ]})
    assert(result.ok)
    db.advance(1)
  }
  const saved=s.snapshot()
  for(const response of [await s.action({action:'list'}),await s.action({action:'get',eventId})]) {
    assert.deepEqual(JSON.parse(JSON.stringify(response)),response)
    const item=response.event ?? response.events![0]
    assert.ok(item.checks.length<=8)
    const old=item.follows.find(f=>f.id===price)!
    assert.equal(old.latestCheck?.kind,'failed')
    assert.equal(old.latestCheck?.summary,'无法核实价格')
    assert.equal(old.pendingCount,2)
    assert.equal(old.latestPending?.kind,'met')
    assert.match(old.latestPending!.summary,/^公布售价1🎮+…$/u)
    assert.equal(Array.from(old.latestPending!.summary).length,140)
    assert.equal(item.follows.find(f=>f.id===language)?.latestCheck,undefined)
    assert.doesNotMatch(JSON.stringify(item),/private\.example|公布售价0/)
  }
  assert.deepEqual(s.snapshot(),saved)
  await s.action({action:'update',followId:price,condition:'等打折'})
  const updated=(await s.action({action:'get',eventId})).event!.follows[0]
  assert.equal(updated.pendingCount,0)
  assert.equal(updated.latestCheck,undefined)
  assert.equal(updated.latestPending,undefined)
})

test('普通会话保留共同核查的范围，不将多项条件共用的结论拆成逐项判断',async()=>{
  const db=host()
  const s=db.create()
  const {eventId,price,date}=await game(s)
  s.plan('old',undefined,defaults)
  const {changeId}=await s.check('old',{eventId,results:[{conditionIds:[price,date],kind:'progress',summary:'公告已发布',sources}]})
  db.advance(1)
  const restart=db.create()
  await restart.action({action:'update',followId:price,condition:'新的条件'})
  const follows=(await restart.action({action:'list'})).events![0].follows
  assert.equal(follows[0].latestCheck,undefined)
  assert.equal(follows[1].latestCheck?.id,changeId)
  assert.deepEqual(follows[1].latestCheck?.sharedConditionIds,[price,date])
  assert.equal(follows[1].pendingCount,1)
  assert.equal(follows[1].latestPending,undefined)
})
