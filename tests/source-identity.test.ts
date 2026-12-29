import test from 'node:test'
import assert from 'node:assert/strict'
import { ChannelIndex,identifier,manageSources,sourceCommand } from '../src/host/source-identity.ts'
import { emptyState,project } from '../src/host/source-store.ts'
import { FixtureTable,sample,clock } from './source-fixtures.ts'

const hint={name:'新消息',publisher:'Press',canonicalUrl:'https://news.example/alice',accountId:'87'}
const alt={name:'Press',publisher:'Press',canonicalUrl:'https://news.example/desk'}
const host='news.example'

test('稳定账号和主页跨会话匹配，别名只作候选，同名同域不能自动合并',()=>{
  const state=emptyState()
  const index=new ChannelIndex(state.channels)
  const first=index.resolve(state,hint,host,clock)!
  const other=index.resolve(state,alt,host,clock)!
  assert.notEqual(first.id,other.id)
  assert.equal(index.resolve(state,{name:hint.name},host,clock),undefined)
  assert.equal(index.resolve(state,hint,'a.example',clock),undefined)
  const rebuilt=new ChannelIndex(state.channels)
  const renamed=rebuilt.resolve(state,{...hint,name:'Press',canonicalUrl:'https://news.example/bob'},host,clock)!
  assert.equal(renamed.id,first.id)
  assert.deepEqual(new Set(rebuilt.candidates({name:'Press'}).map(c=>c.id)),new Set([first.id,other.id]))
  assert.equal(rebuilt.resolve(state,{...hint,accountId:'15'},host,clock),undefined)
  assert.equal(rebuilt.resolve(state,{...alt,sourceId:first.id},host,clock),undefined)
  assert.equal(rebuilt.resolve(state,{...alt,accountId:hint.accountId},host,clock),undefined)
  assert.equal(state.channels.length,2)
  assert.equal(identifier('https://NEWS.example:443/?user=A'),'https://news.example/?user=A')
  assert.equal(identifier('https://news.example/?token=secret'),undefined)
  assert.equal(identifier('https://news.example/#/a'),undefined)
})

test('失效、删除、过时 ID 和批次、新发现，以及失败写入后的有效索引',async()=>{
  const table=new FixtureTable(),store=await table.open()
  const add=()=>store.update(s=>{new ChannelIndex(s.channels).resolve(s,hint,host,clock)})
  await add()
  const id=store.state.channels[0].id
  await store.update(s=>manageSources(s,{action:'correct',version:1,id,identifiers:[hint.canonicalUrl],name:'Press',aliases:[],inactive:true}))
  assert.equal(new ChannelIndex(store.state.channels).candidates(hint).length,0)
  table.fail=true
  await assert.rejects(store.update(s=>manageSources(s,{action:'forget',id,version:2})))
  table.fail=false
  assert.equal((await table.open()).state.channels[0].id,id)
  await store.update(s=>manageSources(s,{action:'forget',id,version:2}))
  assert.equal(await store.learn(0,'old',()=>assert.fail()),false)
  assert.equal(new ChannelIndex([]).resolve(emptyState(),{...hint,sourceId:id},host,clock),undefined)
  await add()
  assert.notEqual(store.state.channels[0].id,id)
  assert.throws(()=>sourceCommand({action:'forget',id}))
  await assert.rejects(store.update(s=>manageSources(s,{action:'forget',id,version:0})),{status:409})
})

test('合并渠道保留各自依据，删除时仅清理归属该渠道的方法依据',async()=>{
  const table=new FixtureTable(),store=await table.open()
  await store.update(s=>{
    const index=new ChannelIndex(s.channels)
    for(const [i,h] of [hint,alt,{...alt,canonicalUrl:'https://news.example/blog'}].entries()) {
      const c=index.resolve(s,h,host,clock)!
      c.visits.push(project('run',sample({callSeq:i+1}))[0].visit)
      c.insights.push({id:String(i),revision:1,text:'Shared',groups:[[c.visits[0].id]]})
    }
    s.methods.push({id:'one',revision:1,technique:{when:'when',approach:'method'},groups:s.channels.map(c=>[c.visits[0].id])})
  })
  const [first,second,third]=store.state.channels
  await store.update(s=>manageSources(s,{action:'merge',id:first.id,duplicateId:second.id,version:1}))
  assert.equal(store.state.channels[0].insights.length,1)
  assert.equal(store.state.channels[0].visits.length,2)
  assert.equal(store.state.methods[0].groups.flat().length,3)
  await store.update(s=>manageSources(s,{action:'forget',id:first.id,version:2}))
  assert.deepEqual(store.state.methods[0].groups.flat(),[third.visits[0].id])
  await store.update(s=>manageSources(s,{action:'forget',id:third.id,version:3}))
  assert.deepEqual(store.state.methods,[])
})
