import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { Context } from '@deepseek-ai/cordis'
import { editorRetry } from '../src/host/editor-retry.ts'

const closed={code:'STREAM_CLOSED',message:'DeepSeek Messages stream ended before message_stop'}
const duplicate={code:'MALFORMED_RESPONSE',message:'DeepSeek Messages stream: duplicate message_start'}
const retryPolicy={mode:'normal',maxRetries:5,initialDelayMs:500,maxDelayMs:10000,jitterRatio:0.1,
  retryableCodes:['EMPTY_RESPONSE','INVALID_TOOL_ARGUMENTS','RATE_LIMIT','SERVER','TIMEOUT','TRANSPORT']}

function fixture() {
  const bus=new EventEmitter()
  const agent={id:'editor',session:{id:'editor',seq:1},status:'running' as const,whenIdle:async()=>{},
    inbox:{nextTurn:[],remove:()=>false}}
  const stop=new AbortController()
  const host={on:(name:string,fn:()=>void)=>{bus.on(name,fn);return ()=>bus.off(name,fn)}}
  let eligible=true
  const off=editorRetry(host as unknown as Context,agent,stop.signal,turn=>eligible && turn===1)
  const request=(patch:object={},result?:object)=>bus.listeners('agent/request-finish')[0]({
    agent,turn:1,step:1,config:{provider:'deepseek-official'},signal:new AbortController().signal,
    retryPolicy,reason:{kind:'error',failure:closed},...patch},async()=>result)
  const event=(type:string,data={})=>bus.emit('session/event',agent.session,{type,data})
  return {bus,request,stop,off,event,end:()=>{eligible=false}}
}

test('两类 DeepSeek 断流每步合计只补一次，宿主接管、耗尽和自定义策略优先',async()=>{
  const f=fixture()
  const alternate={reason:{kind:'error',failure:duplicate}}
  for(const patch of [{agent:{}},{turn:2},{config:{provider:'custom'}},{retryPolicy:undefined},
    ...[{maxRetries:0},{maxRetries:2},{mode:'always'},{retryableCodes:['SERVER']}].map(p=>({retryPolicy:{...retryPolicy,...p}})),
    {reason:{kind:'aborted',failure:closed}},{reason:{kind:'error',failure:{...duplicate,message:'malformed'}}}]) {
    assert.equal(await f.request(patch),undefined)
  }
  assert.deepEqual(await f.request({},{kind:'retry'}),{kind:'retry'})
  assert.deepEqual(await f.request(),{kind:'retry'})
  assert.equal(await f.request(alternate),undefined)
  assert.deepEqual(await f.request({...alternate,step:2}),{kind:'retry'})
  f.event('llm/retry',{turn:1,step:3,retry:5})
  assert.equal(await f.request({step:3}),undefined)
  f.off()
  assert.deepEqual(f.bus.eventNames(),[])
})

test('退避期间取消、权限变化、卸载、进入交稿和原生中止均不续发',async()=>{
  await Promise.all(['cancel','permission','close','writing','native'].map(async action=>{
    const f=fixture()
    const controller=new AbortController()
    const result=f.request({signal:controller.signal})
    await new Promise<void>(resolve=>setImmediate(resolve))
    if(action==='cancel') f.stop.abort()
    if(action==='permission') f.event('permission/preset')
    if(action==='close') f.off()
    if(action==='writing') f.end()
    if(action==='native') controller.abort()
    assert.equal(await result,undefined)
    f.off()
  }))
})
