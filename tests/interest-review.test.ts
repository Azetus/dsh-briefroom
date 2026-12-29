import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults } from '../src/settings.ts'
import { InterestReview,type Change } from '../src/host/interest-review.ts'
import { day } from '../src/host/interests.ts'
import type { Published } from '../src/shared.ts'
import { readerLibrary } from './personalization-fixtures.ts'
import { issues } from './fixtures.ts'

const topic='本地部署的硬件门槛'
const hit={attemptId:'new',sessionId:'editor',activationId:'r',callSeq:1,at:1,tool:'web_search',
  outcome:'success',hits:[{url:'https://example.org/news',position:1}]} as const
function fixture(count=6,media='地方日报') {
  const clock={at:day*100}
  const days:Published[]=Array.from({length:count},(_,i)=>({...issues[0],id:'day'+i,runId:'run'+i,
    sessionId:'editor',publishedAt:clock.at,stories:[{...issues[0].stories[0],id:'s'+i,eventId:'e'+i,topic:'科技',
      title:'发布模型'+i,sources:[{title:'媒体报道',publisher:media,href:'https://example.org/news/'+i}]}]}))
  const {library,stored}=readerLibrary(()=>days,()=>clock.at)
  function editor(){
    const review=library.beginReview('new')!
    review.observe({...hit,hits:[...hit.hits]})
    return review
  }
  let sequence=0
  const attempt=()=>library.beginReview('review-'+(++sequence),true)!
  const save=(review:InterestReview,changes:Change[],reviewed?:string[])=>
    library.saveReview(review,{changes,...(reviewed && {reviewed})},()=>{})
  const read=(review:InterestReview,offset=0)=>library.review(review,offset,[])
  const ask=(i:number,exchangeId='q'+i,origin:'manual'|'edited'|'suggestion'|'unknown'='manual')=>
    library.answered(library.ticket()!,'s'+i,{exchangeId,origin,observation:'个人设备的内存需求'})
  const submit=async(changes:(readout:ReturnType<typeof read>)=>Change[])=>{
    const review=attempt()
    return save(review,changes(read(review)))
  }
  const create=()=>submit(({evidence})=>[{action:'create',topic,evidenceIds:evidence.map(s=>s.evidenceId)}])
  return {days,library,stored,clock,ask,attempt,editor,read,save,submit,create}
}

test('本次发现只认有效非空搜索，空结果、失败、旧尝试与单独取页均不放行',()=>{
  const review=new InterestReview('new',0)
  const {library}=fixture()
  for(const partial of [{hits:[]},{attemptId:'old'},{outcome:'tool_error' as const},{tool:'web_fetch' as const}]) {
    review.observe({...hit,hits:[...hit.hits],...partial})
    assert.equal(review.ready,false)
    assert.throws(()=>library.review(review,0,[]))
  }
  review.observe({...hit,hits:[...hit.hits]})
  assert.equal(review.ready,true)
})

test('跨期独立观察待成功归纳才可推荐，换媒体不换角度，回顾与提示不暴露渠道',async()=>{
  for(const publisher of ['甲媒体','乙媒体']) {
    const f=fixture(3,publisher)
    await f.ask(0)
    await f.ask(1,'changed','edited')
    const review=f.attempt()
    const page=f.read(review)
    assert.equal(page.evidence.length,2)
    assert.doesNotMatch(JSON.stringify(page),/日报|媒体|example|发布模型|publisher|href|exchangeId/)
    const changes:Change[]=[{action:'create',topic,evidenceIds:page.evidence.map(s=>s.evidenceId)}]
    await assert.rejects(f.save(f.attempt(),changes),/unassigned/)
    const editor=f.editor()
    f.read(editor)
    await assert.rejects(f.save(editor,changes),/memory session/)
    assert.equal(f.library.hints(defaults),'')
    assert.equal((await f.save(review,changes)).status,'saved')
    assert.equal((await f.save(review,changes)).status,'already_saved')
    const hint=f.library.hints(defaults)
    assert.match(hint,/硬件门槛/)
    assert(!hint.includes(publisher))
    assert.equal(f.library.hints({...defaults,scope:'only',topics:['游戏']}),'')
    assert.match(f.library.hints({...defaults,scope:'only',topics:['Technology']}),/硬件门槛/)
    const before=f.stored()
    assert.equal(f.read(f.attempt()).interests.length,1)
    assert.deepEqual(f.stored(),before)
  }
})

test('同一事件或同稿下的明确追问可形成短期兴趣，原样建议与来源不明的提问仍为观察',async()=>{
  for(const mode of ['event','duplicate','same article','unknown','edition','suggested','weak']) {
    const f=fixture(10)
    for(let i=0;i<10;i++) {
      const story=f.days[i].stories[0]
      if(mode==='event') story.eventId='single'
      if(mode==='duplicate') story.title='同稿'
      if(mode==='same article') story.sources=f.days[0].stories[0].sources
      if(mode==='unknown') delete story.eventId
      await f.ask(mode==='edition'?0:i,'q'+i,mode==='suggested'?'suggestion':mode==='weak'?'unknown':'manual')
    }
    await f.create()
    const active=!['suggested','weak'].includes(mode)
    assert.equal(!!f.library.hints(defaults),active,mode)
    assert.equal(f.library.snapshot().interests[0].stage,active?'short':'observation')
  }
})

test('同一事件独立报道与实际覆盖追踪变化的报道分开回顾',async()=>{
  const f=fixture(2)
  const [first,second]=f.days.map(i=>i.stories[0])
  second.eventId=first.eventId
  second.changeIds=['approval']
  await f.ask(0)
  await f.ask(1)
  const {evidence}=f.library.review(f.attempt(),0,[first.eventId!])
  assert.deepEqual(evidence.map(e=>e.context).sort(),['tracked','unknown'])
  assert(evidence.every(e=>e.eventHasFollows))
})

test('整期建议不证明单篇选题归属，明确的收藏或追踪展开仍不能自证',async()=>{
  for(const mode of ['independent','tracked','suggestions_seen','saved_lead']) {
    const f=fixture(3)
    for(const issue of f.days) {
      const story=issue.stories[0]
      if(mode==='tracked') story.changeIds=['change']
      if(mode==='suggestions_seen' || mode==='saved_lead') {
        const review=f.editor()
        review.offered(mode==='saved_lead'?[{eventId:story.eventId!}]:[])
        await f.library.commitReview(review,issue)
      }
      await f.library.action({action:'progress',version:0,progress:{
        place:{issueId:issue.id,index:0,view:'story'},thread:[{kind:'story',index:0},{kind:'more',index:0}],
      }})
    }
    const rows=f.read(f.attempt()).evidence
    assert.equal(rows.length,3)
    assert(rows.every(r=>r.context===(mode==='independent'?'unknown':mode)))
    await f.create()
    assert.equal(!!f.library.hints(defaults),mode==='independent' || mode==='suggestions_seen',mode)
    await f.library.memory({action:'clear',version:0})
    assert.deepEqual(f.stored(),{items:[],signals:[]})
  }
})

test('仅提示其他收藏时跨事件展开能补证及归档，单篇重复操作不会产生新依据',async()=>{
  const f=fixture()
  const open=async(n:number,expand:boolean)=>{
    const issue=f.days[n]
    const review=f.editor()
    review.offered([{eventId:'other'}])
    await f.library.commitReview(review,issue)
    const progress={place:{issueId:issue.id,index:0,view:'story' as const},thread:[
      {kind:'story' as const,index:0},...(expand?[{kind:'more' as const,index:0}]:[]),
    ]}
    await f.library.action({action:'progress',version:0,progress})
    await f.library.action({action:'progress',version:0,progress})
  }
  await open(0,false)
  assert.equal(f.read(f.attempt()).evidence.length,0)
  await open(1,true)
  await open(2,true)
  assert.equal(f.read(f.attempt()).evidence.length,2)
  await f.create()
  assert.equal(f.library.snapshot().interests[0].stage,'short')
  for(const [n,action] of ['support','rename','promote'].entries()){
    f.clock.at+=day
    await open(n+3,true)
    await f.submit(({interests:[a],evidence:[s]})=>[{
      action:'update',...(action==='promote' && {stage:'long'}),interestId:a.interestId,version:a.version,
      ...(action==='rename' && {topic:'部署成本'}),evidenceIds:[s.evidenceId],
    }])
    assert.equal(f.library.snapshot().interests[0].lastSupportedAt,f.clock.at)
  }
  const last=f.clock.at
  f.clock.at+=31*day
  const [item]=f.library.snapshot().interests
  assert.equal(item.stage,'long')
  assert.equal(item.lastSupportedAt,last)
  assert.match(f.library.hints(defaults),/部署成本/)
})

test('只有待核对的跳过时也提示本期范围内的事件，不记作整期推荐，核对后停止提示',async()=>{
  const f=fixture()
  await f.library.action({action:'signal',kind:'skip',storyIds:['s0'],version:0})
  const editor=f.editor()
  assert.equal(f.library.hints({...defaults,scope:'only',topics:['游戏']},[],editor),'')
  assert.equal(f.library.hints(defaults,['e0'],editor),'')
  assert.match(f.library.hints(defaults,[],editor),/skipped events.*"e0"/)
  assert.equal(editor.pending,false)
  const review=f.attempt()
  await f.save(review,[],[f.read(review).evidence[0].evidenceId])
  assert.equal(f.library.hints(defaults),'')
})

test('跳过先减少同一事件的收藏推荐，核对为单篇后不会反复否决长期兴趣',async()=>{
  const f=fixture()
  await f.ask(0)
  await f.create()
  await f.ask(1)
  await f.submit(({interests:[a],evidence:[s]})=>[{action:'update',stage:'long',interestId:a.interestId,version:a.version,evidenceIds:[s.evidenceId]}])
  f.days[2].stories[0].eventId='e0'
  await f.library.action({action:'save',storyId:'s2',value:true,version:0})
  const before=f.editor()
  assert.match(f.library.hints(defaults,[],before),/Saved leads/)
  f.clock.at+=day
  await f.library.action({action:'signal',kind:'skip',storyIds:['s0'],version:0})
  assert.match(f.library.hints(defaults,[],before),/Saved leads/)
  const hint=f.library.hints(defaults)
  assert.match(hint,/硬件门槛/)
  assert.doesNotMatch(hint,/Saved leads/)
  const r=f.attempt()
  const {evidence:[skip],interests:[item]}=f.read(r)
  assert.deepEqual(skip.sameStoryInterests,[item.interestId])
  await f.save(r,[],[skip.evidenceId])
  assert.match(f.library.hints(defaults),/硬件门槛/)
  assert.equal(f.read(f.attempt()).interests[0].contested,false)
  assert.equal(f.library.snapshot().interests.find(i=>i.topic===topic)?.lastSupportedAt,f.clock.at-day)
})

test('反例需后续新支持才能显式解除，普通确认不解除，解除保留历史且允许再度削弱',async()=>{
  const f=fixture()
  f.days[2].stories[0].topic='游戏'
  await f.ask(0)
  await f.create()
  const skip=async(i:number)=>{
    f.clock.at+=day
    await f.library.action({action:'signal',kind:'skip',storyIds:['s'+i],version:0})
    await f.submit(({interests:[a],evidence:[s]})=>[{action:'weaken',interestId:a.interestId,version:a.version,evidenceIds:[s.evidenceId]}])
    assert.equal(f.library.hints(defaults),'')
  }
  await f.ask(1)
  await skip(2)
  const change=(action:'update'|'promote'|'resolve')=>f.submit(({interests:[a],evidence:[s]})=>[
    {action:action==='resolve'?'resolve':'update',...(action==='promote' && {stage:'long'}),interestId:a.interestId,version:a.version,evidenceIds:[s.evidenceId]},
  ])
  await assert.rejects(change('resolve'),/later/)
  f.clock.at+=day
  await f.ask(3)
  await change('update')
  assert.equal(f.library.hints(defaults),'')
  await f.ask(4)
  await assert.rejects(change('promote'),/Promote/)
  const result=await change('resolve')
  assert.equal(result.status,'saved')
  assert.equal(result.changes[0].action,'resolve')
  assert.match(f.library.hints(defaults),/硬件门槛/)
  assert.equal(f.library.hints({...defaults,scope:'only',topics:['游戏']}),'')
  const page=f.read(f.attempt())
  assert.equal(page.interests[0].contested,false)
  assert(page.history.some(s=>s.counter && s.resolved))
  assert(f.library.snapshot().interests.find(i=>i.topic===topic)?.reasons.some(s=>s.resolved))
  await skip(5)
  await f.library.memory({action:'exclude',version:0,topic})
  assert.deepEqual(f.read(f.attempt()).interests,[])
})

test('跨题材兴趣按有效依据选取，早期的支持不受设置页最近四条展示数量限制',async()=>{
  const f=fixture()
  f.days[0].stories[0].topic='游戏'
  for(let n=0;n<5;n++) {
    await f.ask(n)
    f.clock.at++
  }
  await f.create()
  assert.equal(f.library.snapshot().interests[0].reasons.length,4)
  assert.match(f.library.hints({...defaults,scope:'only',topics:['游戏']}),/硬件门槛/)
  assert.equal(f.library.hints({...defaults,scope:'only',topics:['财经']}),'')
})

test('较新的反例不能延长支持，最后一条正面依据失效时反例不会重新变成可用支持',async()=>{
  const f=fixture(3)
  await f.ask(0)
  await f.ask(1)
  await f.create()
  const expires=f.library.snapshot().interests[0].expiresAt
  f.clock.at+=day
  await f.ask(2)
  await f.submit(({interests:[a],evidence:[s]})=>[{action:'weaken',interestId:a.interestId,version:a.version,evidenceIds:[s.evidenceId]}])
  assert.equal(f.library.snapshot().interests[0].expiresAt,expires)
  f.clock.at=expires
  assert.deepEqual(f.read(f.attempt()).evidence,[])
  assert.deepEqual(f.library.snapshot().interests,[])
})

test('用户排除覆盖归纳和原题材，纠正锁定，不用旧依据重新推断',async()=>{
  const f=fixture()
  await f.ask(0)
  await f.ask(1)
  await f.create()
  await f.library.memory({action:'exclude',version:0,topic:'科技'})
  assert.equal(f.library.hints(defaults),'')
  assert.deepEqual(f.read(f.attempt()).evidence,[])
  assert.equal(f.library.snapshot().interests[0].eligible,false)
  await f.library.memory({action:'restore',version:1,topic:'科技'})
  assert.match(f.library.hints(defaults),/硬件门槛/)
  await f.library.memory({action:'correct',topic,replacement:'运行成本',version:2})
  assert.deepEqual(f.read(f.attempt()).interests,[])
  assert.match(f.library.hints(defaults),/运行成本/)
  await f.library.memory({action:'forget',version:3,topic:'运行成本'})
  assert.deepEqual(f.read(f.attempt()).evidence,[])
})

test('修改或忘记同题材的未归纳观察不影响另一项已归纳兴趣',async()=>{
  for(const action of ['forget','correct']) {
    const f=fixture()
    await f.ask(0)
    await f.ask(1)
    await f.create()
    await f.ask(2)
    await f.library.memory({action,version:0,topic:'科技',...(action==='correct' && {replacement:'游戏'})})
    const interest=f.library.snapshot().interests.find(i=>i.topic===topic)
    assert(interest?.eligible)
    assert(!interest.corrected)
    assert.equal(interest.reasons.length,2)
    assert.equal(f.read(f.attempt()).interests.length,1)
  }
})

test('不复用已分配的证据，跨语言合并先核对 ID 和版本，反例削弱且不为旧支持续期',async()=>{
  const f=fixture()
  await f.ask(0)
  await f.ask(1)
  await f.submit(({evidence})=>evidence.map(({evidenceId:id},n)=>({action:'create',topic:n?topic:'Local inference requirements',evidenceIds:[id]})))
  assert.match(f.library.hints(defaults),/硬件门槛/)
  const earlier=f.stored()
  const review=f.attempt()
  const {interests,evidence,history}=f.read(review)
  assert.deepEqual(evidence,[])
  await assert.rejects(f.save(review,[{action:'update',interestId:interests[0].interestId,version:1,evidenceIds:[history[0].evidenceId]}]),/unassigned/)
  assert.deepEqual(f.stored(),earlier)
  await f.ask(2)
  await f.submit(({interests:[a,b],evidence:[s]})=>[{action:'merge',interestId:a.interestId,version:a.version,topic,
    mergeId:b.interestId,mergeVersion:b.version,evidenceIds:[s.evidenceId]}])
  assert.match(f.library.hints(defaults),/硬件门槛/)
  assert.equal(f.library.snapshot().interests.length,1)
  f.clock.at+=day
  await f.ask(3)
  await f.submit(({interests:[a],evidence:[s]})=>[{action:'update',interestId:a.interestId,version:a.version,evidenceIds:[s.evidenceId]}])
  const strong=f.library.snapshot().interests[0]
  assert.equal(strong.stage,'short')
  f.clock.at+=day
  await f.library.action({action:'signal',kind:'skip',storyIds:['s4'],version:0})
  await f.submit(({interests:[a],evidence:[s]})=>[{action:'weaken',interestId:a.interestId,version:a.version,evidenceIds:[s.evidenceId]}])
  assert.equal(f.library.snapshot().interests[0].expiresAt,strong.expiresAt)
  assert.equal(f.library.hints(defaults),'')
  f.clock.at+=30*day
  assert.deepEqual(f.library.snapshot().interests,[])
})

test('在途报告遇到清空、关闭后重开、修正或证据过期均不能落盘',async()=>{
  for(const action of ['clear','update','correct','expire']){
    const f=fixture()
    await f.ask(0)
    await f.ask(1)
    const review=f.attempt()
    const {evidence}=f.read(review)
    const changes:Change[]=[{action:'create',topic,evidenceIds:evidence.map(s=>s.evidenceId)}]
    if(action==='expire') {
      f.clock.at+=day*30
    } else {
      if(action==='update') {
        await f.library.memory({action,version:0,enabled:false})
        await f.library.memory({action,version:1,enabled:true})
      } else if(action==='clear') await f.library.memory({action,version:0})
      else await f.library.memory({action,version:0,topic:'科技',replacement:'航天'})
    }
    await assert.rejects(f.save(review,changes))
    assert(!f.library.hints(defaults).includes(topic))
  }
})

test('一次最多 32 条，旧版本和批内冲突整批拒绝，300 条裁剪后不保留空引用',async()=>{
  const f=fixture(302)
  await f.ask(0)
  await f.ask(1)
  await f.create()
  for(let n=2;n<301;n++)await f.ask(n)
  const review=f.attempt()
  const first=f.read(review)
  assert.equal(first.evidence.length,32)
  assert.equal(first.nextOffset,32)
  const latest=f.read(review,32)
  assert(!latest.evidence.some(item=>first.evidence.some(other=>other.evidenceId===item.evidenceId)))
  const a=first.interests[0]
  const confirm:Change={action:'update',interestId:a.interestId,version:a.version,evidenceIds:[first.evidence[0].evidenceId]}
  const before=f.stored()
  await assert.rejects(f.save(review,[{...confirm,version:a.version-1}]),/stale/)
  await assert.rejects(f.save(review,[confirm,{...confirm,evidenceIds:[latest.evidence[0].evidenceId]}]),/stale/)
  assert.deepEqual(f.stored(),before)
  await f.ask(301)
  const raw=f.stored()
  assert(raw && !Array.isArray(raw))
  assert.equal(raw.signals.length,300)
  assert.equal(raw.items.length,0)
})
test('一次明确追问可以即时建立短期兴趣，同刻已开始的采编不能看见，过期后旧证据不复活',async()=>{
  const f=fixture()
  const started=f.library.beginReview('new')!
  const note={exchangeId:'a',origin:'manual' as const,observation:'询问显存要求',shortInterest:'显存需求'}
  for(const origin of ['manual','edited'] as const){
    await f.library.answered(0,'s0',{...note,exchangeId:origin,origin})
    await f.library.answered(0,'s0',{...note,exchangeId:origin,origin})
  }
  started.observe({...hit,hits:[...hit.hits]})
  assert.equal(f.library.hints(defaults,[],started),'')
  assert.deepEqual(f.read(started).interests,[])
  const next=f.library.beginReview('new')!
  assert(!next.ready)
  next.observe({...hit,hits:[...hit.hits]})
  assert.match(f.library.hints(defaults,[],next),/显存需求/)
  const page=f.read(next)
  assert.equal(page.interests.length,1)
  assert.equal(page.history.length,2)
  assert.equal(page.evidence.length,0)
  f.clock.at+=7*day
  assert.equal(f.library.hints(defaults),'')
  assert.deepEqual(f.read(f.attempt()).evidence,[])
  assert.deepEqual(f.library.snapshot().interests,[])
})

test('原样建议、未知来源、没有语义观察或排除主题均不能当轮建立兴趣',async()=>{
  for(const kind of ['suggestion','unknown','empty','excluded'] as const) {
    const f=fixture()
    if(kind==='excluded')await f.library.memory({action:'exclude',version:0,topic:'航天'})
    await f.library.answered(f.library.ticket()!,'s0',{exchangeId:'q',shortInterest:'航天',
      origin:kind==='empty'||kind==='excluded'?'manual':kind,...(kind!=='empty' && {observation:'发射成本'})})
    assert.equal(f.library.hints(defaults),'')
    assert.deepEqual(f.read(f.attempt()).interests,[])
  }
})
test('显式处理按页记录，暂缓仍提示，回顾不为短期兴趣续期',async()=>{
  const f=fixture(40)
  for(let n=0;n<35;n++) {
    if(n%2) f.days[n].stories[0].topic='财经'
    await f.ask(n)
  }
  const a=f.attempt()
  const {evidence,nextOffset}=f.read(a)
  const pending=()=>f.library.notice(f.attempt())
  assert.deepEqual(pending(),{observations:35,interests:0})
  assert.equal(nextOffset,32)
  assert.deepEqual(f.read(a,nextOffset).evidence.map(row=>row.topic),['科技','财经','科技'])
  const result=await f.save(a,[],evidence.slice(0,30).map(s=>s.evidenceId))
  assert.equal(result.status,'saved')
  assert.deepEqual(result.remaining,{observations:5,interests:0})
  assert.equal(pending().observations,5)
  const b=f.attempt()
  const page=f.read(b)
  assert.equal(page.evidence.length,5)
  await assert.rejects(f.save(b,[],[page.history[0].evidenceId]))
  await f.save(b,[{action:'create',topic,evidenceIds:page.evidence.map(s=>s.evidenceId)}])
  const before=f.library.snapshot().interests.find(i=>i.topic===topic)!
  assert.deepEqual(pending(),{observations:0,interests:0})
  f.clock.at+=day
  assert.deepEqual(pending(),{observations:0,interests:1})
  const c=f.attempt()
  await f.save(c,[],[f.read(c).interests[0].interestId])
  assert.equal(pending().interests,0)
  const after=f.library.snapshot().interests.find(i=>i.topic===topic)!
  assert.equal(after.expiresAt,before.expiresAt)
  assert.equal(after.lastReviewedAt,f.clock.at)
})

test('已关联的短期兴趣仍能首次复核，不能用自身或旧历史重复晋级',async()=>{
  const f=fixture()
  const note={origin:'manual' as const,observation:'询问消费设备上的显存要求',shortInterest:topic}
  await f.library.answered(0,'s0',{...note,exchangeId:'q0'})
  const a=f.attempt()
  const {interests:[i],history:[s],pending}=f.read(a)
  assert.deepEqual(pending,{observations:1,interests:1})
  await assert.rejects(f.save(a,[{action:'update',stage:'long',interestId:i.interestId,version:i.version,evidenceIds:[s.evidenceId]}]))
  await f.save(a,[],[i.interestId,s.evidenceId])
  f.clock.at+=day
  await f.library.answered(0,'s1',{...note,exchangeId:'q1'})
  const b=f.attempt()
  const {interests:[active],history}=f.read(b)
  const promote={action:'update' as const,stage:'long' as const,interestId:i.interestId,version:active.version}
  await assert.rejects(f.save(b,[{...promote,evidenceIds:[s.evidenceId]}]))
  const fresh=history.find(x=>x.pending)!
  await f.save(b,[{...promote,evidenceIds:[fresh.evidenceId]}])
  assert.equal(f.library.snapshot().interests[0].stage,'long')
  assert.equal(f.library.snapshot().interests[0].reasons.length,2)
  assert.deepEqual(f.library.notice(f.attempt()),{observations:0,interests:0})
})
test('跨题材补证与遗忘独立进行，旧事件退出时保留长期角度和修正权',async()=>{
  const f=fixture(5)
  const notes=['加勒比海航运险上涨由谁承担','吉达港绕行费用能否转嫁给货主','服务器若闲置，算力客户承担费用吗','游戏发售争议的后续']
  for(const [n,observation] of notes.entries()){
    f.days[n].stories[0].topic=['航运','贸易','科技','游戏'][n]
    await f.library.answered(0,'s'+n,{exchangeId:'q'+n,origin:'manual',observation,
      ...(n===3 && {shortInterest:'游戏发售争议'})})
  }
  const angle='额外成本最终由谁承担'
  const a=f.attempt()
  const page=f.read(a)
  const [server,...shipping]=page.evidence
  await f.save(a,[{action:'create',topic:angle,evidenceIds:shipping.map(s=>s.evidenceId)}])
  const b=f.attempt()
  const {interests}=f.read(b)
  const cost=interests.find(i=>i.topic===angle)!
  const game=interests.find(i=>i.topic==='游戏发售争议')!
  const receipt=await f.save(b,[{action:'update',stage:'long',interestId:cost.interestId,version:cost.version,evidenceIds:[server.evidenceId]},
    {action:'remove',interestId:game.interestId,version:game.version}])
  assert.equal(receipt.status,'saved')
  assert.deepEqual(receipt.changes[1],{action:'remove',topic:game.topic,state:'removed'})
  const [long]=f.library.snapshot().interests
  assert.equal(long.topic,angle)
  assert.equal(long.stage,'long')
  assert.equal(long.reasons.length,3)
  assert.doesNotMatch(JSON.stringify(f.read(f.attempt())),/游戏发售/)
  f.clock.at+=31*day
  const c=f.attempt()
  assert.equal(f.library.notice(c).interests,1)
  const archived=f.read(c).interests[0]
  assert(archived.earlierAngle)
  assert.deepEqual(f.library.snapshot().interests[0].reasons,[])
  await f.library.answered(0,'s4',{exchangeId:'repeat',origin:'edited',observation:'新费用由谁承担',shortInterest:angle})
  assert.equal(f.library.snapshot().interests.find(i=>i.topic===angle)?.lastSupportedAt,long.lastSupportedAt)
  await f.library.memory({action:'forget',topic:angle,version:0})
  assert.equal(f.library.snapshot().interests.length,0)
  assert.deepEqual(f.read(f.attempt()).evidence,[])
})

test('来源、同稿和阅读机会只提供必要上下文，跳转补齐的报道与速览不算已读',async()=>{
  const f=fixture(4)
  const [a,b,c]=f.days
  const clone={...b.stories[0],id:'related',eventId:a.stories[0].eventId}
  b.stories.unshift(clone)
  c.stories[0].eventId=a.stories[0].eventId
  c.stories[0].title=a.stories[0].title
  c.stories[0].sources=a.stories[0].sources
  await f.ask(0)
  await f.ask(2)
  await f.library.action({action:'progress',version:0,progress:{
    place:{issueId:b.id,index:1,view:'story'},thread:[{kind:'story',index:0},{kind:'story',index:1}],
  }})
  await f.library.action({action:'progress',version:0,progress:{
    place:{issueId:c.id,index:0,view:'overview'},thread:[{kind:'story',index:0}],
  }})
  const review=f.library.beginReview('new')!
  review.observe({...hit,hits:[...hit.hits]})
  const page=f.read(review)
  assert.equal(page.evidence[0].presentation,'unknown')
  assert.equal(page.evidence[0].headlineGroup,page.evidence[1].headlineGroup)
  assert.deepEqual(page.evidence[0].articleGroups,page.evidence[1].articleGroups)
  assert.doesNotMatch(JSON.stringify(page),/example|日报|https|媒体/)
  assert.equal(page.coverage[0].presentation,'unknown')
  await f.library.action({action:'progress',version:0,progress:{
    place:{issueId:b.id,index:0,view:'story'},thread:[{kind:'story',index:0},{kind:'story',index:1}],
  }})
  assert.equal(f.read(review).coverage[0].presentation,'unknown')
  assert.equal(f.read(f.attempt()).coverage[0].presentation,'chat_cursor')
  assert.equal(f.read(f.attempt()).evidence.length,2)
  assert.equal(f.library.hints(defaults),'')
})

test('旧主动提问搭配新建议不能续期，账号和网址不得从报道题材进入回顾',async()=>{
  const f=fixture()
  await f.ask(0)
  f.clock.at+=10*day
  await f.ask(1,'suggested','suggestion')
  await f.create()
  assert.equal(f.library.hints(defaults),'')
  f.days[2].stories[0].topic='@reader'
  f.days[3].stories[0].topic='https://example.org/path'
  await f.ask(2)
  await f.ask(3)
  assert.deepEqual(f.read(f.attempt()).evidence,[])
})

test('降级无需新依据，旧证据合并后不重复，纠正和范围限制优先',async()=>{
  const f=fixture()
  for(const n of [0,1,2])await f.ask(n)
  await f.submit(({evidence:[a,b]})=>[
    {action:'create',topic,evidenceIds:[a.evidenceId]},
    {action:'create',topic:'个人设备部署门槛',evidenceIds:[b.evidenceId]},
  ])
  await f.submit(({interests:[a,b]})=>[{action:'merge',interestId:a.interestId,version:a.version,mergeId:b.interestId,mergeVersion:b.version}])
  assert.equal(f.library.snapshot().interests.find(i=>i.topic===topic)?.reasons.length,2)
  await f.submit(({evidence:[s],interests:[a]})=>[{action:'update',stage:'long',interestId:a.interestId,version:a.version,evidenceIds:[s.evidenceId]}])
  assert.equal(f.library.snapshot().interests[0].stage,'long')
  await f.submit(({interests:[a]})=>[{action:'update',stage:'short',interestId:a.interestId,version:a.version}])
  assert.equal(f.library.snapshot().interests[0].stage,'short')
  await f.submit(({interests:[a]})=>[{action:'update',stage:'observation',interestId:a.interestId,version:a.version}])
  assert.equal(f.library.hints(defaults),'')
  await f.library.memory({action:'correct',version:0,topic,replacement:'硬件要求'})
  assert.match(f.library.hints(defaults),/硬件要求/)
  assert.deepEqual(f.read(f.attempt()).interests,[])
})

test('只回顾了兴趣本身时，仍可用未处理的关联观察跨期归纳，不重复计入依据',async()=>{
  const f=fixture()
  const ask=(n:number,angle:string)=>f.library.answered(0,'s'+n,{
    origin:'manual',exchangeId:'q'+n,observation:angle,shortInterest:angle,
  })
  await ask(0,'改道后的额外运费由谁承担')
  const first=f.attempt()
  const prior=f.read(first).interests[0]
  const firstReceipt=await f.save(first,[],[prior.interestId,prior.interestId])
  assert.equal(firstReceipt.status,'saved')
  assert.equal(firstReceipt.reviewed,1)
  assert.deepEqual(firstReceipt.remaining,{observations:1,interests:0})
  await ask(1,'临时安置增加的住宿费由谁承担')
  const next=f.attempt()
  const {pending,history,interests:[a,b]}=f.read(next)
  assert.deepEqual(pending,{observations:2,interests:1})
  assert.equal(a.version,prior.version+1)
  const merged='额外费用如何分担'
  assert.equal(f.library.snapshot().interests.length,2)
  const receipt=await f.save(next,[{action:'merge',interestId:a.interestId,version:a.version,topic:merged,
    mergeId:b.interestId,mergeVersion:b.version,evidenceIds:history.map(s=>s.evidenceId)}],[a.interestId,b.interestId,...history.map(s=>s.evidenceId)])
  assert.equal(receipt.status,'saved')
  assert.equal(receipt.reviewed,0)
  assert.deepEqual(receipt.changes,[{action:'merge',original:a.topic,merged:b.topic,topic:merged,state:'short'}])
  assert.deepEqual(receipt.remaining,{observations:0,interests:0})
  const {interests}=f.library.snapshot()
  assert.equal(interests.length,1)
  assert.equal(interests[0].topic,merged)
  assert.equal(interests[0].stage,'short')
  assert.equal(interests[0].reasons.length,2)
  assert.deepEqual(f.library.notice(f.attempt()),{observations:0,interests:0})
})

test('刊后跨范围回顾无需搜索，提交与回执同存，重复请求不再次计入支持',async()=>{
  const f=fixture()
  const {library}=f
  for(const [n,subject] of ['游戏','航天','影视'].entries()){
    f.days[n].stories[0].topic=subject
    await f.ask(n)
  }
  const run=library.beginReview('after',true)!
  assert.equal(library.notice(run).observations,3)
  const [a,b]=library.review(run,0,[]).evidence
  const report={changes:[{action:'create' as const,topic,evidenceIds:[a.evidenceId,b.evidenceId]}]}
  await assert.rejects(library.saveReview(run,report,()=>{throw Error('stopped')}),/stopped/)
  assert.equal(library.lastReview(),undefined)
  const result=await library.saveReview(run,report,()=>{})
  assert.equal(result.status,'saved')
  assert.deepEqual(result.remaining,{observations:1,interests:0})
  assert.equal(result.changes[0].topic,topic)
  assert.equal(result.changes[0].state,'short')
  assert.equal(library.lastReview()?.requestId,'after')
  await f.ask(3)
  assert.equal((await library.saveReview(run,report,()=>{})).status,'already_saved')
  assert.equal(library.snapshot().interests.find(i=>i.topic===topic)?.reasons.length,2)
  assert.equal(library.notice(f.attempt()).observations,2)
  await library.memory({action:'clear',version:0})
  assert.equal(library.lastReview(),undefined)
})

test('用户纠正后重取未处理项，不能带入运行中的新问答或覆盖用户意见',async()=>{
  const {library,ask}=fixture()
  await library.answered(0,'s0',{exchangeId:'one',origin:'manual',observation:'费用分担',shortInterest:'航运保险'})
  await ask(1)
  const review=library.beginReview('refresh',true)!
  const page=library.review(review,0,[])
  const [i]=page.interests
  const old={changes:[{action:'remove' as const,interestId:i.interestId,version:i.version}]}
  await library.memory({action:'correct',version:0,topic:i.topic,replacement:'成本由谁承担'})
  await ask(2)
  await assert.rejects(library.saveReview(review,old,()=>{}),/已更新/)
  review.refresh(library.ticket()!)
  const next=library.review(review,0,[])
  assert.deepEqual(next.interests,[])
  assert.deepEqual(next.evidence.map(e=>e.evidenceId),[page.evidence[0].evidenceId])
  await assert.rejects(library.saveReview(review,old,()=>{}))
  await assert.rejects(library.saveReview(review,{changes:[
    {action:'create',topic:'  航运保险  ',evidenceIds:[next.evidence[0].evidenceId]},
  ]},()=>{}),/corrected/)
  const result=await library.saveReview(review,{changes:[],reviewed:[page.evidence[0].evidenceId]},()=>{})
  assert.equal(result.status,'saved')
  assert.deepEqual(result.changes,[])
  assert.equal(library.snapshot().interests.find(i=>i.corrected)?.topic,'成本由谁承担')
  assert.equal(library.notice(library.beginReview('future',true)!).observations,1)
})

test('同一批次不得用改名恢复已遗忘的角度，新行为在下次回顾仍可独立支持',async()=>{
  const f=fixture()
  for(const [index,shortInterest] of ['运输险','额外成本'].entries()) {
    await f.library.answered(0,'s'+index,{exchangeId:'seed'+index,origin:'manual',observation:'价格变化',shortInterest})
  }
  await f.ask(2)
  const run=f.attempt()
  f.read(run)
  await f.library.memory({action:'forget',version:0,topic:'运输险'})
  run.refresh(f.library.ticket()!)
  const {interests:[item],evidence:[row]}=f.read(run)
  await assert.rejects(f.save(run,[{action:'update',interestId:item.interestId,version:item.version,topic:'运输险',evidenceIds:[row.evidenceId]}]),/forgotten/)
  await f.save(run,[],[row.evidenceId])
  await f.ask(3)
  await f.submit(({evidence:[s]})=>[{action:'create',topic:'运输险',evidenceIds:[s.evidenceId]}])
  assert.equal(f.library.snapshot().interests.find(i=>i.topic==='运输险')?.reasons.length,1)
})

async function reviewedCosts() {
  const f=fixture()
  for(const [i,angle] of ['航运绕行费用由谁承担','若服务器闲置费用由谁承担'].entries()){
    f.days[i].stories[0].topic=i?'科技':'航运'
    await f.library.answered(0,'s'+i,{origin:'manual',exchangeId:'cost'+i,observation:angle,shortInterest:angle})
  }
  const review=f.attempt()
  const {interests,history}=f.read(review)
  await f.save(review,[],[...interests.map(row=>row.interestId),...history.map(row=>row.evidenceId)])
  f.clock.at+=day
  return f
}

test('仅改文字保留假设与支持时间，无法重用历史，新支持可以与更名一起提交',async()=>{
  const f=await reviewedCosts()
  await f.ask(2)
  const review=f.attempt()
  const {interests:[,item],history,evidence:[fresh]}=f.read(review)
  const old=f.library.snapshot().interests.find(i=>i.topic===item.topic)!
  const edit={action:'update' as const,interestId:item.interestId,version:item.version,topic:'若服务器闲置，费用如何分摊'}
  await assert.rejects(f.save(review,[{...edit,topic:undefined}]))
  await assert.rejects(f.save(review,[{...edit,action:'update',evidenceIds:[history.find(s=>s.interestId===item.interestId)!.evidenceId]}]))
  const saved=await f.save(review,[edit])
  assert.equal(saved.status,'saved')
  assert.equal(saved.changes[0].action,'update')
  assert.deepEqual(saved.remaining,{observations:1,interests:1})
  const renamed=f.library.snapshot().interests.find(i=>i.topic===edit.topic)!
  assert.equal(renamed.lastSupportedAt,old.lastSupportedAt)
  assert.equal(renamed.expiresAt,old.expiresAt)
  assert.deepEqual(renamed.reasons,old.reasons)
  assert.equal(f.read(f.attempt()).evidence[0].evidenceId,fresh.evidenceId)
  f.clock.at+=day
  const revised='服务器闲置时由谁分摊运维与租金'
  await f.submit(({interests,evidence:[row]})=>{
    const current=interests.find(i=>i.interestId===item.interestId)!
    return [{...edit,version:current.version,topic:revised,evidenceIds:[row.evidenceId]}]
  })
  const updated=f.library.snapshot().interests.find(i=>i.topic===revised)!
  assert.equal(updated.lastSupportedAt,fresh.at)
  assert.notEqual(updated.lastSupportedAt,f.clock.at)
  assert.equal(updated.reasons.length,old.reasons.length+1)
})

test('目标阶段只有相邻变化，更新支持不自动升级，跳级和降级夹带新支持均整批拒绝',async()=>{
  const f=fixture()
  await f.ask(0,'unknown','unknown')
  await f.create()
  await f.ask(1)
  const first=f.attempt()
  const {interests:[initial],evidence:[support]}=f.read(first)
  assert.equal(initial.stage,'observation')
  const update={action:'update' as const,interestId:initial.interestId,version:initial.version}
  await assert.rejects(f.save(first,[{...update,stage:'short'}]),/Promote/)
  await assert.rejects(f.save(first,[{...update,stage:'long',evidenceIds:[support.evidenceId]}]),/one stage/)
  await f.save(first,[{...update,evidenceIds:[support.evidenceId]}])
  assert.equal(f.library.snapshot().interests[0].stage,'observation')
  await f.ask(2)
  await f.submit(({interests:[item],evidence:[s]})=>[
    {...update,version:item.version,stage:'short',evidenceIds:[s.evidenceId]},
  ])
  assert.equal(f.library.snapshot().interests[0].stage,'short')
  await f.ask(3)
  const before=f.stored()
  await assert.rejects(f.submit(({interests:[item],evidence:[s]})=>[
    {...update,version:item.version,stage:'observation',evidenceIds:[s.evidenceId]},
  ]),/lowering/)
  assert.deepEqual(f.stored(),before)
})

test('合并时可以直接给出共同名称，未点名的关联观察留给下一期单独核对',async()=>{
  const f=fixture()
  const ask=(n:number,angle:string)=>f.library.answered(0,'s'+n,{
    origin:'manual',exchangeId:'cost'+n,observation:angle,shortInterest:angle,
  })
  await ask(0,'进口关税下调的节省会传给消费者吗')
  const first=f.attempt()
  const prior=f.read(first)
  await f.save(first,[],[prior.interests[0].interestId,prior.history[0].evidenceId])
  f.clock.at+=day
  await ask(1,'日元贬值时进口食品成本由谁承担')
  const run=f.attempt()
  const {interests:[a,b],history}=f.read(run)
  const pending=history.find(s=>s.pending)!
  const edit:Change={action:'merge',interestId:a.interestId,version:a.version,mergeId:b.interestId,mergeVersion:b.version,
    topic:'进口成本如何传导给消费者'}
  const saved=await f.save(run,[edit])
  assert.equal(saved.status,'saved')
  assert.deepEqual(saved.changes,[{action:'merge',original:a.topic,merged:b.topic,topic:edit.topic,state:'short'}])
  assert.deepEqual(saved.remaining,{observations:1,interests:0})
  const before=f.library.snapshot().interests[0]
  assert.equal(before.reasons.length,2)
  f.clock.at+=day
  const next=f.attempt()
  const page=f.read(next)
  assert.deepEqual(page.evidence,[])
  assert.deepEqual(page.history.filter(s=>s.pending).map(s=>[s.evidenceId,s.interestId]),[[pending.evidenceId,a.interestId]])
  const done=await f.save(next,[],[pending.evidenceId,a.interestId])
  assert.equal(done.status,'saved')
  assert.deepEqual(done.remaining,{observations:0,interests:0})
  const after=f.library.snapshot().interests[0]
  assert.deepEqual(after.reasons,before.reasons)
  assert.equal(after.expiresAt,before.expiresAt)
  assert.equal(after.stage,'short')
})

test('整理已核对的共同角度无需新观察，合并后仍保留原依据和反例，重试不重复计入',async()=>{
  const f=await reviewedCosts()
  await f.library.action({action:'signal',kind:'skip',storyIds:['s3'],version:0})
  await f.submit(({interests:[,b],evidence:[s]})=>[{action:'weaken',interestId:b.interestId,version:b.version,evidenceIds:[s.evidenceId]}])
  const run=f.attempt()
  const {interests:[a,b],history,evidence}=f.read(run)
  assert.equal(evidence.length,0)
  const edit:Change={action:'merge',interestId:a.interestId,version:a.version,mergeId:b.interestId,mergeVersion:b.version,topic:'额外费用可能由谁承担'}
  const result=await f.save(run,[edit])
  assert.equal(result.status,'saved')
  assert.equal(result.changes[0].merged,b.topic)
  assert.equal((await f.save(run,[edit])).status,'already_saved')
  const after=f.read(f.attempt())
  assert.deepEqual(after.interests.map(i=>i.topic),[edit.topic])
  assert.deepEqual(after.history.map(s=>s.evidenceId).sort(),history.map(s=>s.evidenceId).sort())
  assert(after.history.every(s=>s.interestId===a.interestId && !s.pending))
  assert.equal(after.history.filter(s=>s.counter).length,1)
  assert.equal(after.interests[0].lastSupportedAt,a.lastSupportedAt)
  assert.equal(f.library.hints(defaults),'')
})

test('整理跨阶段兴趣时保留较高等级，普通合并也不能把较新的短期依据变成长期续期',async()=>{
  for(const rename of [false,true]){
    const f=fixture()
    await f.ask(0)
    await f.create()
    await f.ask(1)
    await f.submit(({interests:[i],evidence:[s]})=>[{action:'update',stage:'long',interestId:i.interestId,version:i.version,evidenceIds:[s.evidenceId]}])
    f.clock.at+=31*day
    const prior=f.library.snapshot().interests[0]
    assert(prior.summary)
    f.days[2].stories[0].topic='财经'
    await f.library.answered(0,'s2',{origin:'manual',exchangeId:'new',observation:'若本地运行需要多少显存',shortInterest:'显存门槛'})
    const first=f.attempt()
    const {interests:[,item],history:[row]}=f.read(first)
    await f.save(first,[],[item.interestId,row.evidenceId])
    const run=f.attempt()
    const {interests:[long,short]}=f.read(run)
    const change={action:'merge' as const,...(rename && {topic:'本地运行的硬件要求'})}
    await assert.rejects(f.save(run,[{...change,interestId:short.interestId,version:short.version,mergeId:long.interestId,mergeVersion:long.version}]))
    await f.save(run,[{...change,interestId:long.interestId,version:long.version,mergeId:short.interestId,mergeVersion:short.version}])
    assert.equal(f.read(f.attempt()).history[0].interestId,long.interestId)
    assert.equal(f.library.hints({...defaults,scope:'only',topics:['财经']}),'')
    await f.library.memory({action:'exclude',version:0,topic:'财经'})
    for(const elapsed of [0,31*day]){
      f.clock.at+=elapsed
      const {interests:[merged]}=f.library.snapshot()
      assert.equal(merged.stage,'long')
      assert.equal(merged.lastSupportedAt,prior.lastSupportedAt)
      assert.equal(merged.expiresAt,prior.expiresAt)
      assert.equal(merged.summary,prior.summary)
      assert.equal(f.library.hints(defaults),'')
      assert.deepEqual(f.read(f.attempt()).interests,[])
    }
    await f.library.memory({action:'restore',version:1,topic:'财经'})
    assert.equal(f.read(f.attempt()).interests[0].interestId,long.interestId)
  }
})

test('整理两项仅有单次展开的观察不能自动升为短期兴趣',async()=>{
  for(const rename of [false,true]){
    const f=fixture(2)
    for(const issue of f.days){
      await f.library.action({action:'progress',version:0,progress:{
        place:{issueId:issue.id,index:0,view:'story'},thread:[{kind:'story',index:0},{kind:'more',index:0}],
      }})
    }
    await f.submit(({evidence})=>evidence.map((s,i)=>({
      action:'create',topic:['本地推理内存','本地运行显存'][i],evidenceIds:[s.evidenceId],
    })))
    await f.submit(({interests:[a,b]})=>[{action:'merge',interestId:a.interestId,version:a.version,mergeId:b.interestId,mergeVersion:b.version,
      ...(rename && {topic:'本地部署硬件需求'})}])
    assert.deepEqual(f.read(f.attempt()).interests.map(i=>i.stage),['observation'])
    assert.equal(f.library.hints(defaults),'')
  }
})

test('整理提交前被纠正、遗忘、清空或过期的兴趣不可合并，刷新后仍可处理无关依据',async()=>{
  for(const action of ['correct','forget','clear','expire'] as const){
    const f=await reviewedCosts()
    await f.ask(2)
    const run=f.attempt()
    const {interests:[a,b],evidence:[s]}=f.read(run)
    const edit:Change={action:'merge',interestId:a.interestId,version:a.version,mergeId:b.interestId,mergeVersion:b.version,topic:'额外费用如何分担'}
    if(action==='expire') f.clock.at+=7*day
    else if(action==='clear') await f.library.memory({action,version:0})
    else await f.library.memory({action,version:0,topic:b.topic,...(action==='correct' && {replacement:'闲置的原因'})})
    await assert.rejects(f.save(run,[edit]))
    if(action==='correct' || action==='forget'){
      run.refresh(f.library.ticket()!)
      const page=f.read(run)
      assert.deepEqual(page.interests.map(i=>i.interestId),[a.interestId])
      await assert.rejects(f.save(run,[edit]))
      await f.save(run,[],[s.evidenceId])
      assert.equal(f.read(f.attempt()).evidence.length,0)
    }
    assert(!f.library.snapshot().interests.some(i=>i.topic===edit.topic))
  }
})
