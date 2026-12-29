import assert from 'node:assert/strict'
import test from 'node:test'
import type { EventSnapshot } from '../src/events.ts'
import { EventService } from '../src/host/events.ts'
import { trackingPrompt } from '../src/host/tracking-prompt.ts'
import { issues } from './fixtures.ts'
import { defaults } from '../src/settings.ts'

const day=86_400_000
const sources=[{href:'https://news.example.org/announcement'}]
const more={href:'https://news.example.org/doc'}

async function fixture() {
  let data:EventSnapshot={version:0,events:[]}
  const clock={now:day*100}
  const open=()=>new EventService({global:{get:()=>structuredClone(data),async set(next) {
    assert.deepEqual(JSON.parse(JSON.stringify(next)),next)
    data=structuredClone(next)
  }},async close(){}},()=>clock.now)
  const service=open()
  for(const condition of ['发售日期','中文支持','平台','价格','未分派']) {
    await service.action({action:'add',condition,name:'游戏',priority:condition==='发售日期'?'high':'normal'})
  }
  const {id:eventId,follows}=service.snapshot().events[0]
  const [date,language,platform,price,other]=follows.map(f=>f.id)
  const check=(conditionId:string,summary:string,kind='met')=>({conditionIds:[conditionId],kind,summary,sources})
  const first=check(date,'九月发行')
  const second=check(language,'中文已确认')
  return {service,clock,open,eventId,date,language,platform,price,other,check,first,second}
}

test('晚到的同事件条件独立保存，重放原条件与新增条件可混批，重启仍按原分派补核',async()=>{
  const {service:s,open,eventId,date,language,platform,other,first,second,check}=await fixture()
  s.plan('r',undefined,defaults)
  const a=await s.check('r',{eventId,results:[first]})
  const before=s.snapshot().events[0]
  const b=await s.check('r',{eventId,results:[second,first]})
  assert.equal(b.results?.length,2)
  assert.equal(b.results![0].conditionIds[0],language)
  assert.equal(b.results![1].checkId,a.results![0].checkId)
  assert.equal(b.results![1].duplicate,true)
  assert(!b.duplicate)
  assert.deepEqual(s.snapshot().events[0].follows[0],before.follows[0])
  const next=open()
  const plan=next.plan('r',undefined,defaults)
  assert.deepEqual(plan.checks[0].conditions.map(f=>f.conditionId),before.follows.slice(2,4).map(f=>f.id))
  assert.deepEqual(plan.checks[0].recorded?.map(c=>c.conditionIds[0]).sort(),[date,language].sort())
  assert(!(await next.check('r',{eventId,results:[check(other,'不得扩容')]})).ok)
  const result=await next.check('r',{eventId,results:[{conditionIds:[platform],kind:'failed',summary:'待核实'}]})
  assert(result.results?.[0].checkId)
  assert.equal(result.results[0].changeId,undefined)
  assert.equal(next.snapshot().events[0].checks.length,3)
  assert.deepEqual(next.snapshot().events[0].follows.slice(3),before.follows.slice(3))
})

test('不同结论、来源或渠道注解不能冒充重放，批内冲突不产生部分写入',async()=>{
  const {service:s,eventId,first,second}=await fixture()
  s.plan('r',undefined,defaults)
  const note={...sources[0],insight:'原始公告'}
  const row={...first,sources:[note]}
  const saved=await s.check('r',{eventId,results:[row]})
  const before=s.snapshot()
  for(const patch of [{summary:'延期'},{sources:[...sources,more]},{sources:[{...note,insight:'二手转述'}]}]) {
    const result=await s.check('r',{eventId,results:[second,{...row,...patch}]})
    assert(!result.ok)
    assert.equal(result.status,'conflict')
    assert.equal(result.results?.[0].checkId,saved.changeId)
    assert.deepEqual(s.snapshot(),before)
  }
  assert((await s.check('r',{eventId,results:[{...row,summary:' 九月发行 '}]})).duplicate)
  assert.deepEqual(s.snapshot(),before)
})

test('分派先于核查持久化，重启后不扩充名额或悄悄采用读者的新条件',async()=>{
  const {service:s,open,clock,eventId,date,other,first,second}=await fixture()
  for(const name of ['乙','丙','丁']) await s.action({action:'add',name})
  await s.reserve('r',undefined,defaults)
  const assigned=s.plan('r',undefined,defaults).checks
  assert.equal(assigned.length,3)
  await s.action({action:'update',followId:other,priority:'high'})
  await s.action({action:'add',name:'新的头条',priority:'high'})
  clock.now+=day
  const retry=open()
  assert.deepEqual(retry.plan('r',undefined,defaults).checks,assigned)
  assert((await retry.check('r',{eventId,results:[first]})).ok)
  await retry.action({action:'update',followId:date,condition:'只看主机版'})
  const after=open()
  const plan=after.plan('r',undefined,defaults)
  assert.equal(plan.checks.length,3)
  assert(!plan.checks[0].conditions.some(c=>c.conditionId===date || c.conditionId===other))
  assert(!(await after.check('r',{eventId,results:[first]})).ok)
  assert((await after.check('r',{eventId,results:[second]})).ok)
})

test('失败、确定、补证再撤回按原始退避重算一次，保存完整链条和有效回执',async()=>{
  const {service:s,open,clock,eventId,date,first,check}=await fixture()
  s.plan('earlier',undefined,defaults)
  await s.check('earlier',{eventId,results:[check(date,'仍未公布','unchanged')]})
  clock.now+=day
  s.plan('r',undefined,defaults)
  const failed=await s.check('r',{eventId,results:[{conditionIds:[date],kind:'failed',summary:'暂时无法读取'}]})
  assert(failed.checkId && !failed.changeId)
  assert.equal(s.snapshot().events[0].follows[0].nextAt,clock.now+day/4)
  const met={...first,replaces:failed.checkId}
  const a=await s.check('r',{eventId,results:[met]})
  assert(a.changeId)
  assert.equal(s.snapshot().events[0].follows[0].unchangedCount,0)
  const reloaded=open()
  assert.match(trackingPrompt(reloaded.plan('r',undefined,defaults)),new RegExp(a.changeId))
  const proof={...first,sources:[more,...sources],replaces:a.checkId}
  const b=await reloaded.check('r',{eventId,results:[proof]})
  assert(b.changeId && b.changeId!==a.changeId)
  assert((await reloaded.check('r',{eventId,results:[{...proof,sources:[...sources,more]}]})).duplicate)
  assert(!reloaded.hasPending(eventId,a.changeId,undefined))
  assert(!reloaded.hasCheck(eventId,'r',a.checkId))
  assert(reloaded.hasCheck(eventId,'r',b.checkId))
  const stale=await reloaded.check('r',{eventId,results:[met]})
  assert(!stale.ok)
  assert.equal(stale.checkId,b.checkId)
  clock.now+=100
  const final={...check(date,'核对原文，仍未公布','unchanged'),replaces:b.checkId}
  const c=await reloaded.check('r',{eventId,results:[final]})
  assert(c.checkId && !c.changeId)
  const event=open().snapshot().events[0]
  assert.deepEqual(event.checks.slice(0,4).map(item=>item.replaces),[b.checkId,a.checkId,failed.checkId,undefined])
  assert.deepEqual(event.checks[1].sources,[more,...sources])
  assert(event.checks.every(item=>!item.pending))
  assert.equal(event.follows[0].unchangedCount,2)
  assert.equal(event.follows[0].nextAt,clock.now+3*day)
  assert(!trackingPrompt(open().plan('r',undefined,defaults)).includes(first.summary))
  const story={...issues[0].stories[0],eventId,changeIds:[b.changeId]}
  assert.throws(()=>reloaded.validate([story]),/待刊/)
  const latest=(await reloaded.action({action:'get',eventId})).event!.follows[0]
  assert.equal(latest.latestCheck?.id,c.checkId)
  assert.equal(latest.pendingCount,0)
  assert.deepEqual((await reloaded.action({action:'list'})).events![0].checks.map(c=>c.id),[c.checkId])
})

test('共享进展可以按条件修订，另一项原结论、待刊和调度不受影响',async()=>{
  const {service:s,open,clock,eventId,date,language,first,second}=await fixture()
  await s.action({action:'update',followId:language,priority:'high'})
  s.plan('r',undefined,defaults)
  const original=await s.check('r',{eventId,results:[{conditionIds:[date,language],kind:'progress',summary:'官方预告',sources}]})
  const before=s.snapshot().events[0].follows[1]
  const revised=await s.check('r',{eventId,results:[{...first,replaces:original.checkId}]})
  assert(revised.changeId)
  const again=open()
  const {pending,checks}=again.plan('r',undefined,defaults)
  assert.deepEqual(pending.map(p=>[p.changeId,p.conditionIds]),[[revised.changeId,[date]],[original.changeId,[language]]])
  assert.deepEqual(checks[0].recorded?.map(r=>r.conditionIds),[[date],[language]])
  assert.deepEqual(again.snapshot().events[0].follows[1],before)
  assert(again.hasCheck(eventId,'r',original.checkId))
  clock.now+=day
  const next=open().plan('next',undefined,defaults).checks[0]
  assert.deepEqual(next.shared,[{conditionIds:[language],latest:'官方预告'}])
  assert.equal(next.conditions.find(c=>c.conditionId===date)?.latest,first.summary)
  const last=await again.check('r',{eventId,results:[{...second,replaces:original.checkId}]})
  assert(last.ok)
  assert(!again.hasCheck(eventId,'r',original.checkId))
  assert(!again.hasPending(eventId,original.changeId!,undefined))
  assert.deepEqual(again.snapshot().events[0].checks[2].conditionIds,[date,language])
})

test('不同共同结论分别保留，后续失败只更新受影响条件的未决问题，不抹去可靠事实',async()=>{
  const {service:s,clock,eventId,date,language,platform,price,other}=await fixture()
  await s.action({action:'pause',followId:other})
  s.plan('a',undefined,defaults)
  const grouped=await s.check('a',{eventId,results:[
    {kind:'baseline',conditionIds:[date,language],summary:'九月发售并支持中文',unresolved:'各地差异',sources},
    {kind:'baseline',conditionIds:[platform,price],summary:'掌机版定价 50 元',sources},
  ]})
  assert(grouped.ok)
  clock.now+=day
  s.plan('b',undefined,defaults)
  const failed=await s.check('b',{eventId,results:[
    {kind:'failed',conditionIds:[date],summary:'公告不可读',unresolved:'各地解锁时间'},
  ]})
  assert(failed.ok)
  clock.now+=day/4
  const next=s.plan('c',undefined,defaults).checks[0]
  assert.deepEqual(next.shared,[
    {conditionIds:[date,language],latest:'九月发售并支持中文'},
    {conditionIds:[language],unresolved:'各地差异'},
    {conditionIds:[platform,price],latest:'掌机版定价 50 元'},
  ])
  assert.equal(next.conditions.find(c=>c.conditionId===date)?.unresolved,'各地解锁时间')
  assert.equal(next.conditions.find(c=>c.conditionId===language)?.unresolved,undefined)
  assert(next.conditions.every(c=>!c.latest))
})

test('审批从无变化修订到达成再撤回，里程碑和退避只按最终有效结果计算',async()=>{
  const {service:s,clock,date,eventId,check}=await fixture()
  const milestone=clock.now+day*2
  await s.action({action:'update',followId:date,condition:'批准后通知',milestone:new Date(milestone).toISOString(),intervalDays:14})
  s.plan('r',undefined,defaults)
  const initial=check(date,'仍待审批','unchanged')
  const old=await s.check('r',{eventId,results:[initial]})
  assert(old.checkId && !old.changeId)
  const approved=await s.check('r',{eventId,results:[{...check(date,'批准公告'),replaces:old.checkId}]})
  assert(approved.changeId)
  const withdrawn=await s.check('r',{eventId,results:[{...initial,replaces:approved.changeId}]})
  const proof=await s.check('r',{eventId,results:[{...initial,replaces:withdrawn.checkId,sources:[more]}]})
  assert(proof.checkId && !proof.changeId)
  const updated=s.snapshot().events[0].follows[0]
  assert.equal(updated.unchangedCount,1)
  assert.equal(updated.nextAt,milestone-day)
  assert.deepEqual(s.plan('next',undefined,defaults).pending,[])
})

test('单批拆开共享判断，冲突、越权、并发旧版本或用户改期不会覆盖当前记录',async()=>{
  const {service:s,eventId,date,language,first,second}=await fixture()
  s.plan('r',undefined,defaults)
  const original=await s.check('r',{eventId,results:[{conditionIds:[date,language],kind:'progress',summary:'预告',sources}]})
  const row={...first,replaces:original.checkId}
  const update={eventId,results:[row,{...second,replaces:original.checkId}]}
  const snapshot=s.snapshot()
  assert(!(await s.check('r',{...update,results:[row,{...second,replaces:'missing'}]})).ok)
  assert.deepEqual(s.snapshot(),snapshot)
  const [winner,loser]=await Promise.all([s.check('r',update),s.check('r',{eventId,results:[{...row,summary:'十月发行'}]})])
  assert(winner.ok && !loser.ok)
  assert.equal(loser.checkId,winner.results![0].checkId)
  assert.deepEqual(s.snapshot().events[0].checks[2].pendingFor,[])
  const proof={...row,replaces:loser.checkId,sources:[more]}
  await s.action({action:'update',followId:date,intervalDays:14})
  assert(!(await s.check('r',{eventId,results:[proof]})).ok)
  assert.equal(s.snapshot().events[0].follows[0].intervalDays,14)
  await s.action({action:'pause',followId:language})
  assert(!(await s.check('r',{eventId,results:[{...second,replaces:winner.results![1].checkId}]})).ok)
  assert(!(await s.check('another',{eventId,results:[proof]})).ok)
})

test('空分派重试不新增条件，即使初始没有追踪记录',async()=>{
  let data:EventSnapshot={version:0,events:[]}
  const open=()=>new EventService({global:{get:()=>data,async set(next){data=next}},async close(){}})
  const s=open()
  await s.reserve('empty',undefined,defaults)
  await s.action({action:'add',name:'电影'})
  assert.deepEqual(open().plan('empty',undefined,defaults).checks,[])
  assert.equal(open().plan('next',undefined,defaults).checks.length,1)
})

test('错误的修订目标不返回重复成功标记',async()=>{
  const {service:s,eventId,first}=await fixture()
  s.plan('r',undefined,defaults)
  const bad=await s.check('r',{eventId,results:[{...first,replaces:'missing'}]})
  assert(!bad.ok && !bad.duplicate && !bad.changeId)
})

test('暂停期间不可重放变化，混合批次整批不写入',async()=>{
  const {service:s,open,eventId,date,first,second}=await fixture()
  s.plan('r',undefined,defaults)
  const saved=await s.check('r',{eventId,results:[first]})
  assert(saved.changeId)
  await s.action({action:'pause',followId:date})
  for(const service of [s,open()]) {
    const before=service.snapshot()
    for(const results of [[first],[first,second]]) {
      const result=await service.check('r',{eventId,results})
      assert(!result.ok && !result.changeId)
      assert.deepEqual(service.snapshot(),before)
    }
  }
})
