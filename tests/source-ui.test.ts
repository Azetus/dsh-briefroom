import assert from 'node:assert/strict'
import test from 'node:test'
import { evidenceLabel, requestSources, sourceCorrection, visibleMethods } from '../src/client/source-settings.ts'
import { dictionaries, type Translate } from '../src/client/dictionaries.ts'

test('渠道修正保留版本和主页路径，清空发布主体、去重别名并停用',()=>{
  const form=new FormData()
  form.set('name','  Open Studio  ')
  form.set('publisher','')
  form.set('identifiers','https://example.org/Channel?id=2\n https://example.org/Channel?id=3 \n')
  form.set('aliases','甲，乙\r\n\n Open Studio JP\n甲，乙')
  assert.deepEqual(sourceCorrection('channel-1',4,form,false),{
    action:'correct',id:'channel-1',version:4,inactive:true,name:'Open Studio',publisher:'',
    identifiers:['https://example.org/Channel?id=2','https://example.org/Channel?id=3'],aliases:['甲，乙','Open Studio JP'],
  })
  for(const invalid of ['javascript:alert(0)','https://a:b@example.org/', 'https://example.org/#memo',
    Array.from({length:9},(_,i)=>'https://example.org/'+i).join('\n')]){
    form.set('identifiers',invalid)
    assert.equal(sourceCorrection('channel-1',4,form,true),undefined)
  }
  form.set('identifiers','')
  form.set('aliases',Array.from({length:13},(_,i)=>'alias-'+i).join('\n'))
  assert.equal(sourceCorrection('channel-1',4,form,true),undefined)
})

test('管理页只按当前版本提交操作，版本冲突和未确认的写入不自动重发',async t=>{
  const requests:{url:string;init:RequestInit}[]=[]
  const mock={version:0,enabled:false,channels:[],methods:[],unassigned:3}
  const responses=[Response.json(mock),new Response(null,{status:204}),new Response(null,{status:409}),
    new Response(null,{status:204}),new Response(null,{status:400}),new Response(null,{status:403})]
  t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
    requests.push({url,init})
    return responses.shift()!
  })
  assert.deepEqual(await requestSources(),mock)
  assert.equal(await requestSources(undefined,0),undefined)
  const command={action:'clear',version:0} as const
  await assert.rejects(requestSources(command),/sources\.conflict/)
  assert.equal(requests.length,3)
  assert.equal(requests[1].url,'briefroom/sources?since=0')
  assert.equal(requests[2].url,'briefroom/sources')
  assert.equal(requests[2].init.method,'POST')
  assert.equal(requests[2].init.credentials,'same-origin')
  assert.equal(new Headers(requests[2].init.headers).get('X-Briefroom'),'1')
  assert.deepEqual(JSON.parse(requests[2].init.body as string),command)
  await assert.rejects(requestSources(command),/sources\.unavailable/)
  await assert.rejects(requestSources(command),/sources\.invalid/)
  await assert.rejects(requestSources(),/settings\.login/)
  assert.equal(requests.length,6)
})

test('工具观察结果与身份操作的动态标签在八种语言下均可显示',()=>{
  for(const [locale,dict] of Object.entries(dictionaries)){
    for(const key of ['channels','methods','hit','success','tool_error','forgetHint','mergeHint','conflict']){
      assert.ok((dict as Record<string,string>)['sources.'+key]?.trim(),locale+' '+key)
    }
    assert.ok(dict['settings.sources'])
  }
})

test('新调查方法使用 Agent 原文，支持搜索适用情境、做法、限制及修订原因',()=>{
  const technique={when:'買収の発表',approach:'Check SEC filings. 签署不代表完成'}
  const original={id:'i',at:123,groups:[],technique,revision:2,reason:'补充例外'}
  for(const dict of Object.values(dictionaries)){
    const t:Translate=key=>dict[key as keyof typeof dict]
    for(const query of ['買収','sEc','签署','例外','']){
      assert.deepEqual(visibleMethods([original],query),[original])
    }
    assert.deepEqual(visibleMethods([original],'summary'),[])
    for(const key of ['when','approach','reason']) assert.ok(t('sources.'+key)?.trim())
    assert.match(t('sources.revision'),/\{n\}/)
    assert.match(t('sources.investigation'),/\{n\}/)
  }
})

test('取页、搜索命中、空结果及失败原因分别展示',()=>{
  const search={at:1,host:'',tool:'web_search'} as const
  for(const dict of Object.values(dictionaries)){
    const t:Translate=key=>dict[key as keyof typeof dict]
    const labels=[
      evidenceLabel({...search,outcome:'success'},t),
      evidenceLabel({...search,tool:'web_fetch',outcome:'success'},t),
      evidenceLabel({...search,outcome:'empty'},t),
      evidenceLabel({...search,tool:'web_fetch',outcome:'http_error'},t),
      evidenceLabel({...search,outcome:'tool_error'},t),
    ]
    assert.deepEqual(labels,[dict['sources.hit'],dict['sources.success'],dict['sources.empty'],
      dict['sources.http_error'],dict['sources.tool_error']])
    assert.ok(labels.every(label=>label?.trim()))
    assert.equal(new Set(labels).size,labels.length)
  }
})
