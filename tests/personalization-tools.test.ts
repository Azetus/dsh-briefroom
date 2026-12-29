import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { Newsroom } from '../src/host/newsroom.ts'
import { registerMemory } from '../src/host/memory.ts'
import { registerPersonalization,personalizationSchema } from '../src/host/personalization.ts'
import { readerLibrary } from './personalization-fixtures.ts'
import { issues } from './fixtures.ts'

const storyId=issues[0].stories[0].id
const issue={...issues[0],runId:'issue',sessionId:'lead',publishedAt:1}
const agent={id:'reader',session:{id:'reader',header:{origin:'user'}}}
type Tool={
  name:string
  output:{render:(args:object,result:object)=>{text:string}[]}
  execute:(args:object,exec:object)=>Promise<object>
}

// Capture registered tools, including the reader-inbox claim and approval gate.
function fixture(){
  const {library,stored}=readerLibrary(()=>[issue])
  const handlers=new Map<string,(...args:unknown[])=>unknown>()
  let tool!:Tool
  const tools={register(value:Tool){tool=value}}
  const ctx={
    on:(key:string,fn:(...args:unknown[])=>unknown)=>handlers.set(key,fn),
    inject(){},get:(key:string)=>key==='tools'?tools:undefined,tools,
  } as unknown as Context
  const room={
    settingsRequest:(_:string,__:string,text:string)=>text,
    isLearningQuestion:()=>true,
    async observeQuestion(_:string,exchangeId:string,id:string,observation:string,shortInterest?:string){
      await library.answered(0,id,{origin:'manual',exchangeId,observation,shortInterest})
      return {status:'pending_answer'}
    },
  } as unknown as Newsroom
  async function run(args:object,quote='get'){
    const exec={agent,name:tool.name,token:Symbol(),toolStep:{},signal:new AbortController().signal,arguments:args}
    handlers.get('agent/inbox/claimed')!({agent,message:{
      source:{kind:'user',rpcId:'one'},content:[{type:'text',text:quote}],
    }})
    await handlers.get('tools/pre-execute')?.(exec,async()=>({kind:'allow'}))
    const value=await tool.execute(args,exec)
    const [{text}]=tool.output.render(args,value)
    return {value,text}
  }
  return {ctx,room,library,stored,run}
}

test('追问允许单独给观察、只给短期兴趣或分开填写，单问不重复计入',async()=>{
  const angle='如果发射延期，额外费用由谁承担'
  const base={action:'observe',storyId}
  assert(!personalizationSchema.safeParse(base).success)
  assert(!personalizationSchema.safeParse({...base,shortInterest:'若'.repeat(65)}).success)
  for(const [observation,shortInterest] of [[angle,undefined],[undefined,angle],['发射延误的费用分配',angle]]){
    const f=fixture()
    registerPersonalization(f.ctx,f.room)
    const args={...base,observation,shortInterest}
    const {text}=await f.run(args)
    await f.run(args)
    assert.match(text,/completed answer/)
    assert(!text.includes(angle))
    const data=f.stored()!
    assert.equal(data.signals.length,1)
    assert.equal(data.signals[0].observation,observation ?? shortInterest)
    assert.deepEqual(data.items.map(i=>[i.topic,i.stage]),shortInterest?[[angle,'short']]:[])
  }
})

test('记忆查询解释嵌套字段，写操作只确认操作和版本，关闭后不再返回依据',async()=>{
  const f=fixture()
  registerMemory(f.ctx,f.library,f.room)
  const topic='发射延期风险'
  await f.library.answered(0,storyId,{origin:'manual',exchangeId:'one',observation:'任务窗口',shortInterest:topic})
  await f.library.updateReviewer(()=>({status:'idle',sessionId:'memory',lastReviewedAt:1}))
  const read=await f.run({action:'get'})
  assert.match(read.text,/interests\[\]\.reasons\[\]\.storyId \(string\)/)
  assert.match(read.text,/reviewer\.sessionId \(string\)/)
  assert.deepEqual(JSON.parse(read.text.split('\n').at(-1)!),read.value)
  assert.equal(read.text.split(topic).length,2)
  const quote='关闭个性化记忆'
  const write=await f.run({action:'update',enabled:false,version:0,quote},quote)
  assert.deepEqual(write.value,{version:1})
  assert.match(write.text,/Library version 1/)
  const hidden=await f.run({action:'get'})
  assert.match(hidden.text,/hidden/)
  assert(!hidden.text.includes(topic))
  assert(!write.text.includes(topic))
  await assert.rejects(f.run({action:'update',version:0,enabled:false,quote},quote),{status:409})
})
