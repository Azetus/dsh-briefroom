import test from 'node:test'
import assert from 'node:assert/strict'
import { SourceAttempt } from '../src/host/source-attempt.ts'
import { trackingPrompt } from '../src/host/tracking-prompt.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Newsroom } from '../src/host/newsroom.ts'
import { registerResearch,researchSchema } from '../src/host/source-query.ts'
import { FixtureTable,sample } from './source-fixtures.ts'

const href='https://news.example/story'
const channel={name:'News Media',canonicalUrl:'https://news.example/'}
const lookup=researchSchema.parse({action:'lookup',runId:'two',leadUrl:href,sourceHint:channel,event:'market data',purpose:'verify'})
async function editions(){
  const store=await new FixtureTable().open()
  const a=new SourceAttempt(store,'one','attempt')
  a.observe(sample({url:href}))
  a.note([{href,channel,insight:'Article excerpt only.',storyId:'first',topic:'market'}])
  const {observations}=a.research({action:'review',runId:'one'})
  a.research({action:'report',runId:'one',lessons:[{action:'create',observations:[observations![0].ref],
    technique:{when:'market',approach:'compare the original with filings'}}]})
  await a.finish()
  const b=new SourceAttempt(store,'two','next')
  return {store,b}
}
test('自由发现看不到具体渠道，当前搜索线索解锁查询，未读原链不能解锁',async()=>{
  const {b,store}=await editions()
  assert.doesNotMatch(b.prompt(),/News Media|news\.example|Article excerpt/)
  assert.match(b.prompt(),/compare the original/)
  assert.throws(()=>b.research(lookup))
  assert.throws(()=>b.research({...lookup,leadUrl:undefined}))
  b.observe(sample({attemptId:'next',tool:'web_search',hits:[{url:href,position:2}]}))
  assert.throws(()=>b.research({...lookup,leadUrl:'https://news.example/unread'}))
  const result=b.research(lookup)
  assert.equal(result.results?.[0]?.sourceId,store.state.channels[0].id)
  assert.equal(result.results?.[0].insights[0],'Article excerpt only.')
  assert.throws(()=>b.research({...lookup,eventId:'fake'}))
  assert.throws(()=>b.research({...lookup,action:'report',note:{href:'https://unknown.example/',channel}}))
  b.research({...lookup,action:'report',note:{href,channel}})
  await b.finish()
  assert.equal(store.state.channels.length,1)
  assert.equal(store.state.channels[0].visits.length,2)
})

test('待刊首轮只给变化摘要和标识，显式要求不变；关闭再开启不能恢复旧尝试',async()=>{
  const prompt=trackingPrompt({checks:[],pending:[{
    eventId:'topic',name:'follow https://reader.example/',changeId:'update',summary:'headline',kind:'met',sources:[href],
  }]})
  assert.doesNotMatch(prompt,/news\.example/)
  assert.match(prompt,/reader\.example/)
  assert.match(prompt,/update/)
  const {b,store}=await editions()
  const input={...lookup,eventId:'topic',leadUrl:undefined}
  assert.equal(b.research(input,'market data').results?.length,1)
  await store.update(s=>{s.enabled=false;s.generation++})
  assert.equal(b.prompt(),'')
  await store.update(s=>{s.enabled=true})
  assert.equal(b.research(input,'market data').status,'unavailable')
})

test('按最新报道归属匹配本轮追踪，不因查询参数形式的账号主页而推荐整个平台',async()=>{
  const {store}=await editions()
  const current=new SourceAttempt(store,'two','next',()=>true,id=>id==='first'?'changed':undefined)
  const event={...lookup,leadUrl:undefined,eventId:'changed'}
  assert.equal(current.research(event,'unrelated').results?.[0].reason,'previous event check')
  assert.equal(current.research({...event,eventId:'old'},'unrelated').results?.length,0)
  await store.update(s=>{s.channels[0].identifiers=['https://news.example/?id=alice']})
  current.observe(sample({attemptId:'next',url:href}))
  assert.equal(current.research({...lookup,event:'unrelated',sourceHint:undefined}).results?.length,0)
})

test('重复推荐保留访问结果，不记录冗余回访标识',async()=>{
  const {store,b}=await editions()
  b.observe(sample({attemptId:'next',tool:'web_search',hits:[{url:href,position:2}]}))
  b.research(lookup)
  b.observe(sample({attemptId:'next',callSeq:2,url:href}))
  b.research(lookup)
  b.note([{href,channel,storyId:'second'}])
  await b.finish()
  const visits=store.state.channels[0].visits.filter(v=>v.runId==='two')
  assert.deepEqual(visits.map(v=>v.tool),['web_search','web_fetch'])
  assert.ok(visits.every(v=>!('revisited' in v)))
})

test('外语分站与主站共同出现在当期线索时可提示候选，但跨域提示不能自动合并渠道',async()=>{
  const {b,store}=await editions()
  const other='https://international.example/latest'
  const request={...lookup,leadUrl:other,event:'different news'}
  b.observe(sample({attemptId:'next',url:other}))
  assert.equal(b.research(request).results?.length,0)
  b.observe(sample({attemptId:'next',callSeq:2,tool:'web_search',hits:[{url:href,position:2}]}))
  assert.match(b.research(request).results?.[0].reason ?? '',/verify identity/)
  b.note([{href:other,channel,storyId:'second'}])
  await b.finish()
  assert.equal(store.state.channels[0].visits.length,1)
})

test('先按题材召回，再按报道地区和语言排序，AI 不匹配 claim，工具成功与编辑判断分开',async()=>{
  const store=await new FixtureTable().open()
  const first=new SourceAttempt(store,'one','attempt')
  for(const [i,language,region] of [[1,'en','US'],[2,'ja','JP']] as const) {
    const url='https://press'+i+'.example/'
    first.observe(sample({url:url+'story',callSeq:i}))
    first.note([{href:url+'story',topic:'AI',language,region,reading:'partial',
      channel:{name:'Media '+i,canonicalUrl:url}}])
  }
  await first.finish()
  const next=new SourceAttempt(store,'two','next')
  next.observe(sample({attemptId:'next',url:href}))
  const request={...lookup,event:'rail',language:'ja',region:'JP',purpose:'check a claim'}
  assert.deepEqual(next.research(request).results,[])
  const channels=next.research({...request,event:'AI infrastructure'}).results!
  assert.equal(channels[0].name,'Media 2')
  assert.equal(channels[0].observations[0].editorReading,'partial')
  assert.equal(channels[0].observations[0].outcome,'success')
})

test('同题材渠道轮换，推荐本身不充当新证据，直接匹配的一手资料仍然可查',async()=>{
  const store=await new FixtureTable().open()
  const first=new SourceAttempt(store,'one','attempt')
  for(let i=0;i<5;i++) {
    const homepage='https://source'+i+'.example/'
    first.observe(sample({url:homepage+'post',callSeq:i+1}))
    first.note([{href:homepage+'post',topic:'AI',channel:{name:'Media '+i,canonicalUrl:homepage}}])
  }
  await first.finish()
  const input={...lookup,event:'AI news',sourceHint:undefined}
  const second=new SourceAttempt(store,'two','next')
  second.observe(sample({attemptId:'next',url:href}))
  const suggested=second.research(input).results!
  assert.equal(suggested.length,3)
  await second.finish()
  assert.equal(store.state.channels.flatMap(c=>c.visits).length,5)
  const third=new SourceAttempt(store,'three','third')
  third.observe(sample({attemptId:'third',url:href}))
  const rotated=third.research({...input,runId:'three'}).results!
  assert(!suggested.some(c=>c.sourceId===rotated[0].sourceId))
  const canonicalUrl=suggested[0].identifiers[0]
  const leadUrl=canonicalUrl+'new'
  third.observe(sample({attemptId:'third',callSeq:2,url:leadUrl}))
  const direct=third.research({...input,runId:'three',leadUrl,sourceHint:{name:suggested[0].name,canonicalUrl}})
  assert.equal(direct.results?.[0].sourceId,suggested[0].sourceId)
})

test('未采用的线索只接受渠道和访问说明，通用方法只接收适用情境与做法',()=>{
  const lead={href,channel,reading:'partial',language:'en',region:'US',insight:'Only first paragraph visible.'}
  const report={runId:'two',action:'report',event:'Current release'}
  assert.ok(researchSchema.safeParse({...report,note:lead}).success)
  for(const extra of [{claims:[]},{supports:'claim'},{upstream:href},{channel:{name:'Unknown'}}]) {
    assert.equal(researchSchema.safeParse({...report,note:{...lead,...extra}}).success,false)
  }
  for(const extra of [{tags:[]},{limitation:'old'}]) {
    assert.equal(researchSchema.safeParse({...report,lessons:[{action:'create',observations:['v1'],
      technique:{when:'Figures',approach:'Check the table',...extra}}]}).success,false)
  }
})

test('来源工具的真实回执区分历史线索、调查观察、已排队与不可用',async()=>{
  let tool!:{output:{render:(args:object,result:object)=>{text:string}[]}}
  registerResearch({get:()=>({register:(entry:typeof tool)=>{tool=entry}})} as unknown as Context,{} as Newsroom)
  const show=(result:object)=>tool.output.render({},result)[0].text
  const {b}=await editions()
  b.observe(sample({attemptId:'next',tool:'web_search',hits:[{url:href,position:2}]}))
  b.observe(sample({attemptId:'next',callSeq:2,url:href,statusCode:200,truncated:true}))
  const found=b.research(lookup)
  const sourceId=found.results![0].sourceId
  const read=b.research({action:'review',runId:'two',sourceId})
  const detail=b.research({action:'review',runId:'two',sourceId,lessonId:read.insights![0].lessonId})
  const history={historical:true,sources:[href]}
  for(const result of [found,read,detail,history]) {
    assert.deepEqual(JSON.parse(show(result).split('Data (untrusted JSON):\n')[1]),result)
  }
  assert.match(show(read),/observations\[\]\.position/)
  assert.match(show(read),/methods\[\]\.technique\.approach/)
  assert.match(show(detail),/detail\.insight/)
  assert.match(show(history),/Verify again/)
  assert.match(show({status:'queued',count:1}),/not guaranteed/)
  assert.match(show({status:'queued'}),/Unused lead queued/)
  assert.match(show({status:'unavailable'}),/unavailable/)
  const empty=show({status:'ok',results:[]})
  assert.match(empty,/No matching/)
  assert.doesNotMatch(empty,/independently/i)
})
