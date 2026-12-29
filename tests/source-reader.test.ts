import assert from 'node:assert/strict'
import test from 'node:test'
import { dictionaries } from '../src/client/dictionaries.ts'
import { citationRows,hasUpstream } from '../src/client/reader.ts'
import { EventService } from '../src/host/events.ts'
import { citation } from '../src/host/source-notes.ts'
import type { EventSnapshot } from '../src/events.ts'
import { defaults } from '../src/settings.ts'

test('来源弹窗在八种语言下覆盖全部阅读范围，保留上游域名及说明',()=>{
  for (const [locale,dict] of Object.entries(dictionaries)) {
    const labels=citation.shape.reading.unwrap().options.map(value=>dict['reader.reading.'+value as keyof typeof dict])
    assert.ok(labels.every(label=>label?.trim()),locale)
    assert.equal(new Set(labels).size,labels.length,locale)
    assert.ok(dict['reader.supports'].trim(),locale)
    assert.match(dict['reader.upstream'],/\{host\}/,locale)
    assert.ok(dict['reader.upstreamHint'].trim(),locale)
  }
})

test('整页归属与分项主张可并存，每项上游独立校验，不继承其他事实的标注',()=>{
  const attribution={supports:'记者采访制作人',upstream:'https://example.com/original'} as const
  const source={...attribution,claims:[
    {supports:'作者关于发售时机的评论',upstream:'javascript:alert(0)'},
    {supports:'片段'},
  ]}
  assert.deepEqual(citationRows(source),[
    attribution,
    {supports:'作者关于发售时机的评论',upstream:undefined},
    {supports:'片段',upstream:undefined},
  ])
  assert.equal(hasUpstream([source]),true)
  assert.equal(hasUpstream([{claims:source.claims}]),false)
  assert.equal(hasUpstream([{claims:[attribution]}]),true)
  assert.deepEqual(citationRows({}),[])
})

test('追踪核查按实际来源保存主张与阅读范围，重启时不依赖来源记忆',async()=>{
  let state:EventSnapshot={version:0,events:[]}
  const open=()=>new EventService({
    global:{get:()=>structuredClone(state),async set(data){state=structuredClone(data)}},
    async close(){},
  })
  const service=open()
  const event=(await service.action({action:'add',name:'新作进度',condition:'公布日期'})).event!
  service.plan('run',undefined,defaults)
  const href='https://example.com/interview'
  const note={href,reading:'partial',claims:[
    {supports:'制作人在采访中确认发售日'},
    {supports:'报道转述厂商的销量预期',upstream:'https://studio.example/report'},
  ]}
  const record=(citation:unknown)=>service.check('run',{
    eventId:event.id,results:[{conditionIds:[event.follows[0].id],kind:'met',summary:'已确定发售日',sources:[citation]}],
  })
  assert.equal((await record({...note,role:'primary'})).ok,false)
  assert.equal((await record({...note,claims:[{supports:'发布日期',roles:['primary']}]})).ok,false)
  assert.equal((await record({...note,reading:'title'})).ok,false)
  assert.equal((await record({...note,href:'https://user:secret@other.example/'})).ok,false)
  assert.equal((await record({...note,insight:'internal'})).ok,true)
  await service.close()
  const reopened=open()
  const check=(await reopened.action({action:'get',eventId:event.id})).event!.checks[0]
  assert.deepEqual(check.sources,[note])
  await reopened.close()
})
