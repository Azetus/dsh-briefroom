import assert from 'node:assert/strict'
import test from 'node:test'
import { sourceCall, sourceResult, type CallEvent, type ResultEvent } from '../src/host/source-observations.ts'

const owner={attemptId:'attempt',sessionId:'editor',activationId:'attempt'}
const base={...owner,callSeq:10,at:130,elapsedMs:30}
const requestUrl='https://news.test/request'
const url='https://news.test/article'
const date='2026-01-01T00:00:00+08:00'

// Synthetic DSH append envelopes, independent of a local profile or transcript.
function sample(search=false) {
  const turn=1, step=2, callId='C'
  const call:CallEvent={type:'tool/call',seq:10,time:100,data:{
    turn,step,callId,name:search?'web_search':'web_fetch',
    arguments:JSON.stringify(search?{queries:['secret terms','second topic']}:{url:requestUrl}),
  }}
  const result:ResultEvent={type:'tool/result',seq:11,time:130,surfaceOp:'append',sourceEventSeqs:[10],data:{
    turn,step,message:{
      source:{kind:'tool',callId},toolCallId:callId,isError:false,
      content:[{type:'text',text:'first'},{type:'image'},{type:'text',text:'last'}],
    },
    meta:search?{sources:[],truncated:false}:{url,statusCode:200,truncated:true},
  }}
  function read() {
    const start=sourceCall(call)
    return start && sourceResult(start,result,owner)
  }
  return {call,result,read}
}

test('获取分别记录请求与回执网址、原生状态和文本长度，不推断正文或记录提供方',()=>{
  const {read,result}=sample()
  const expected={...base,tool:'web_fetch',requestUrl,url,statusCode:200,truncated:true,textLength:9,outcome:'success'}
  assert.deepEqual(read(),expected)
  Object.assign(result.data.meta!,{provider:'unknown',content:'private',answer:'hidden'})
  assert.deepEqual(read(),expected)
  result.data.meta!.statusCode=403
  assert.deepEqual(read(),{...expected,statusCode:403,outcome:'http_error'})
  result.time=99 // A clock correction must not produce a negative duration.
  result.data.meta={url,statusCode:404}
  delete result.data.message.content
  const minimal=read()!
  assert.equal(minimal.at,99)
  for (const key of ['truncated','textLength','elapsedMs']) assert.ok(!(key in minimal))
})

test('多词搜索只保留合并展示位置、链接及可用日期，区分空列表与不可识别列表',()=>{
  const {read,result}=sample(true)
  Object.assign(result.data.meta!,{answer:'hidden'})
  assert.deepEqual(read(),{...base,tool:'web_search',outcome:'empty',truncated:false,hits:[]})
  const sources=[{url:'file:///x'},{url,publishedAt:date,snippet:'hidden',title:'private'},
    {url:requestUrl,publishedAt:'not a date'}]
  result.data.meta={sources,truncated:true}
  assert.deepEqual(read(),{...base,tool:'web_search',outcome:'success',truncated:true,
    hits:[{url,position:2,publishedAt:date},{url:requestUrl,position:3}]})
  result.data.meta={sources:[sources[0]]}
  assert.equal(read(),undefined)
  result.data.meta={url,statusCode:200}
  assert.equal(read(),undefined)
})

test('网页工具错误不记成原站的 HTTP 状态，未派发、恢复、审批及取消不学习',()=>{
  for (const search of [false,true]) {
    const {read,result}=sample(search)
    const data=result.data
    data.message.isError=true
    for (const code of ['TOOL_ABORTED_BEFORE_DISPATCH','TOOL_NOT_STARTED','TOOL_OUTCOME_UNKNOWN',
      'TOOL_ABORTED','WEB_ABORTED','PERMISSION_DENIED','WEB_PROVIDER_CREDENTIAL_MISSING']) {
      data.error={code}
      assert.equal(read(),undefined,code)
    }
    data.error={code:'WEB_PROVIDER_ERROR'}
    assert.deepEqual(read(),{...base,tool:search?'web_search':'web_fetch',outcome:'tool_error',
      errorCode:'WEB_PROVIDER_ERROR',...(!search&&{requestUrl})})
    delete data.meta
    assert.equal(read()?.outcome,'tool_error')
    delete data.error
    assert.equal(read(),undefined)
  }
})

test('仅接受可配对的原生调用，跳过非法地址、未知工具或伪造锚点',()=>{
  const invalid:Array<(p:ReturnType<typeof sample>)=>void>=[
    p=>{p.call.data.name='browser_snapshot'},
    p=>{p.call.data.arguments='malformed'},
    p=>{p.call.data.arguments='{"url":"https://user:pass@news.test/"}'},
    p=>{delete p.call.seq},
    p=>{delete p.result.time},
    p=>{delete p.result.surfaceOp},
    p=>{p.result.surfaceOp='replace'},
    p=>{p.result.seq=10},
    p=>{delete p.result.sourceEventSeqs},
    p=>{p.result.sourceEventSeqs=[10,20]},
    p=>{p.result.sourceEventSeqs=[9]},
    p=>{p.result.data.message.toolCallId='other'},
    p=>{p.result.data.message.source!.callId='other'},
    p=>{p.result.data.message.source!.kind='user'},
    p=>{delete p.result.data.message.source},
    p=>{p.result.data.meta!.url='javascript:void(0)'},
    p=>{p.result.data.meta!.statusCode=0},
    p=>{delete p.result.data.meta},
  ]
  for (const edit of invalid) {
    const p=sample()
    edit(p)
    assert.equal(p.read(),undefined,edit.toString())
  }
  const search=sample(true)
  search.call.data.arguments='{"queries":[]}'
  assert.equal(search.read(),undefined)
})
