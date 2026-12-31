import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { registerEditor } from '../src/host/editor.ts'

const source = { publisher:'观测站', title:'观测记录', href:'https://example.org/observation' }
const story = {
  topic:'科学', title:'这次观测看到了什么？', intro:'观测站刚发布了首批数据。',
  details:['第一轮观测持续了两小时。'], questions:['数据怎么查？','下次什么时候？'], sources:[source],
}
const draft = { runId:'run-1', stories:[story] }

function setup() {
  type Tool = { name:string; execute:(args:unknown,context:unknown)=>Promise<unknown> }
  const tools = new Map<string,Tool>()
  const writes:string[] = []
  const ctx = { get:()=>({register:(tool:Tool)=>tools.set(tool.name, tool)}) }
  registerEditor(ctx as unknown as Context,{
    getIssues:()=>[], current:id=>id==='editor'?draft.runId:undefined,
    async generate() { writes.push('generate'); return draft.runId },
    async publish(_session,_id,issue) { writes.push('publish'); return issue.id },
  })
  const call=(name:string,args:unknown,id='editor',origin?:string)=>
    tools.get('briefroom_'+name)!.execute(args,{
      agent:{session:{id,header:{origin}}},signal:new AbortController().signal,
    })
  return {call,writes}
}

test('普通会话和子代理不能冒充主编交稿，采编成员不能递归开刊',async()=>{
  const {call,writes}=setup()
  await assert.rejects(call('publish',draft,'reader'))
  await assert.rejects(call('publish',draft,'editor','subagent'))
  await assert.rejects(call('generate',{}))
  await assert.rejects(call('generate',{},'writer','subagent'))
  assert.deepEqual(writes,[])
  await call('publish',draft)
  assert.deepEqual(writes,['publish'])
})

test('带签名的来源链接不得写入刊物或在错误信息中泄漏',async()=>{
  const {call,writes}=setup()
  const sensitive={...source,href:source.href+'?X-Amz-Signature=PRIVATE'}
  await assert.rejects(call('publish',{...draft,stories:[{...story,sources:[sensitive]}]}),
    (error:Error)=>!error.message.includes('PRIVATE'))
  assert.deepEqual(writes,[])
})
