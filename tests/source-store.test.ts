import test from 'node:test'
import assert from 'node:assert/strict'
import { limits,project,webKey,type Method } from '../src/host/source-store.ts'
import { technique } from '../src/host/source-experience.ts'
import { sourceView } from '../src/host/source-learning.ts'
import { FixtureTable,sample } from './source-fixtures.ts'
import { SourceAttempt } from '../src/host/source-attempt.ts'
import { ChannelIndex } from '../src/host/source-identity.ts'

test('空搜索和命中组成的对照只能作为整体保留',async()=>{
  const table=new FixtureTable(),store=await table.open()
  const entry=technique.parse({when:'游戏消息',approach:'改用原文专名搜索，注意不同地区译名'})
  const method:Method={id:'m1',revision:1,groups:[],technique:entry}
  const [empty,hit,other]=['empty','success','success'].map((outcome,i)=>project('run',
    sample({callSeq:i,tool:'web_search',url:undefined,outcome:outcome==='empty'?'empty':'success',
      hits:i?[{url:'https://press.example/'+i,position:1}]:[]}))[0].visit)
  method.groups=[[empty.id,hit.id],[other.id]]
  await store.update(s=>{
    s.unassigned.push(empty,hit,other)
    s.methods.push(method,{id:'other',revision:1,technique:{when:'games',approach:'compare reports'},groups:[[hit.id]]})
  })
  const view=sourceView(await table.open(),()=>true)
  assert.equal(view.methods[0].revision,1)
  assert.deepEqual(view.methods[0].technique,entry)
  assert.deepEqual(view.methods[0].groups?.map(g=>g.length),[2,1])
  assert.equal(view.methods[0].groups[0][0].outcome,'empty')
  table.now+=15*86400000
  await store.update(()=>{})
  assert.deepEqual(store.state.methods[0].groups.flat(),[other.id])
  assert.equal(store.state.methods[1].id,'other')
  await store.update(s=>{s.unassigned=s.unassigned.filter(v=>v.id!==other.id)})
  assert.deepEqual(store.state.methods.map(m=>m.id),['other'])
})

test('裁剪未归属观察后同步剔除不完整经验，失效刊物引用不得继续作为依据',async()=>{
  const store=await new FixtureTable().open()
  const [a,b]=[1,2].map(callSeq=>project('r',sample({callSeq}))[0].visit)
  a.refs=[{runId:'r',storyId:'story',candidates:[a.id]}]
  await store.update(state=>{
    state.unassigned.push(a,b)
    state.methods.push({id:'m',revision:1,technique:{when:'games',approach:'contrast'},groups:[[a.id,b.id]]})
  })
  assert.deepEqual(sourceView(store,()=>false).methods,[])
  assert.equal(store.state.methods.length,1)
  await store.update(state=>{state.unassigned[1].host='x'.repeat(limits.bytes)})
  assert.deepEqual(store.state.methods,[])
})

test('批次只记录当前尝试，迟到回执、重放和旧尝试不会重复入库',async()=>{
  const table=new FixtureTable(),store=await table.open()
  const attempt=new SourceAttempt(store,'run','attempt')
  attempt.observe(sample())
  attempt.observe(sample())
  attempt.observe(sample({attemptId:'other'}))
  await attempt.finish()
  attempt.observe(sample({callSeq:99}))
  await attempt.finish()
  assert.equal(store.state.unassigned.length,1)
  assert.equal(store.state.version,1)
  const retry=new SourceAttempt(store,'run','new')
  retry.observe(sample({attemptId:'new'}))
  await store.update(s=>{s.generation++;s.unassigned=[]})
  await retry.finish()
  assert.equal(store.state.unassigned.length,0)
})

test('搜索排序与带签名的请求和回执只在当次匹配中使用原始网址',()=>{
  const url='https://news.example/item?signature=private#private'
  const hits=project('run',sample({tool:'web_search',hits:[{url,position:3}]}))
  const [page]=project('run',sample({url,requestUrl:'https://news.example/go?to=private',truncated:true}))
  assert.equal(hits[0].position,3)
  assert.equal(hits[0].lead,page.lead)
  assert.equal(page.lead,webKey(url))
  assert.equal(page.statusCode,200)
  for(const key of ['position','statusCode','requested','url','publishedAt','textLength','elapsedMs','errorCode','revisited']) {
    assert.ok(!(key in hits[0].visit || key in page.visit))
  }
  assert.doesNotMatch(JSON.stringify([hits[0].visit,page.visit]),/private|signature/)
  assert.equal(webKey('https://private@news.example/'),undefined)
  assert.equal(project('run',sample({outcome:'http_error',statusCode:403}))[0].lead,undefined)
  assert.notEqual(page.visit.id,project('run',sample({sessionId:'member'}))[0].visit.id)
  assert(!('provider' in page.visit))
})

test('单记录初始化、批次幂等、重启、过期批次与写入失败',async()=>{
  const table=new FixtureTable(),store=await table.open()
  assert.equal(store.ticket(),0)
  assert(await store.learn(0,'batch',s=>s.unassigned.push(project('run',sample())[0].visit)))
  assert.equal(await store.learn(0,'batch',()=>assert.fail()),false)
  const again=await table.open()
  assert.equal(again.state.unassigned.length,1)
  await again.update(s=>{s.enabled=false;s.generation++})
  assert.equal(store.ticket(),undefined)
  await again.update(s=>{s.enabled=true})
  assert.equal(await store.learn(0,'other',()=>assert.fail()),false)
  assert.equal(again.state.version,3)
  table.fail=true
  await assert.rejects(again.update(s=>{s.unassigned=[]}),/disk/)
  assert.equal(again.state.unassigned.length,1)
  assert.equal(again.state.version,3)
})
test('自动观察数量受限，失败先于成功过期',async()=>{
  const table=new FixtureTable(),store=await table.open()
  await store.learn(0,'first',s=>{
    for(let i=0;i<500;i++) s.unassigned.push(project('r',sample({callSeq:i,outcome:i%2?'success':'tool_error'}))[0].visit)
  })
  assert.equal(store.state.unassigned.length,limits.unassigned)
  table.now+=20*86400000
  await store.update(()=>{})
  assert.equal(store.state.unassigned.length,limits.unassigned/2)
  assert(store.state.unassigned.every(v=>v.outcome==='success'))
})

test('整体字节上限淘汰渠道后重建索引，通用方法没有失效依据',async()=>{
  const table=new FixtureTable(),store=await table.open()
  await store.learn(0,'large',s=>{
    const index=new ChannelIndex([])
    for(let i=0;i<limits.channels+1;i++) {
      const c=index.resolve(s,{name:'News '+i,canonicalUrl:'https://news.example/'+i},'news.example',table.now+i)!
      for(let j=0;j<limits.visits;j++){
        const url='https://news.example/'+i+'/'+j+'a'.repeat(440)
        const [{visit}]=project('run',sample({url,requestUrl:url,callSeq:i*100+j}))
        c.visits.push({...visit,refs:[{runId:'run',storyId:'posted',title:'x'.repeat(160),candidates:Array.from({length:24},()=>visit.id)}]})
      }
      s.methods.push({id:'method'+i,revision:1,technique:{when:'games',approach:'method'},groups:[[c.visits[0].id]]})
    }
  })
  const {state}=await table.open()
  assert.ok(Buffer.byteLength(JSON.stringify(state))<=limits.bytes)
  assert.ok(state.channels.length>0 && state.channels.length<limits.channels)
  assert.equal(new ChannelIndex(state.channels).byId.size,state.channels.length)
  const live=new Set(state.channels.flatMap(c=>c.visits.map(v=>v.id)))
  assert.ok(state.methods.length>0 && state.methods.every(m=>m.groups.flat().every(v=>live.has(v))))
})
