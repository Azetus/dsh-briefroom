import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { schedulePrompt, type ScheduleEntry } from '../src/host/schedule-bridge.ts'
import { registerScheduleGate, type Delivery, type ScheduleCallbacks } from '../src/host/schedule-gate.ts'
import { workspace } from './workspace-fixture.ts'

const planned = '2026-12-28T00:00:00.000Z'
const model = { provider:'ds', model:'flash', reasoningEffort:'high' }
const prompt = schedulePrompt('morning')
// Synthetic input for testing ownership. Only the upgrade check exercises DSH's formatter.
const text = [
  '[SCHEDULE REMINDER]', 'This is a scheduled message from the user',
  'schedule_id_json: "task"', 'occurrence_at: '+planned, 'reminder_prompt_json: '+JSON.stringify(prompt),
].join('\n')
const reminder = {role:'user',source:{kind:'schedule'},id:'wake',content:[{type:'text',text}]}
const other = {...reminder,source:{kind:'user'},id:'other'}
type Message = typeof reminder
type Decision = {kind:'enter';messages:Message[]} | {kind:'reject'}

function fixture() {
  const record = {scheduledAt:planned,deliveredAt:planned,targetSessionId:'editor',messageId:'wake',prompt}
  const task: ScheduleEntry = {
    id:'task',title:'晨报',kind:'daily',timeZone:'UTC',time:'00:00:00.000',
    prompt,scheduledAt:'2026-12-29T00:00:00.000Z',status:'active',
    target:{kind:'new',create:{workspaceId:'desk',agentPreset:'standard'}},lastDelivery:{...record},
  }
  const calls: Delivery[] = []
  const errors: string[] = []
  const callbacks: ScheduleCallbacks = {
    identify:id=>id===task.id?'morning':undefined,
    workspaceId:id=>id===task.id?'desk':undefined,
    accept:async d=>{
      calls.push(d)
      return {prompt:'instructions',environment:{...model,effort:'high',board:true,delegate:true}}
    },
    fail:(_,error)=>errors.push(error),
  }
  const {workingDirectory,workspaceRegistry} = workspace(['editor'])
  const schedule = {
    view:async()=>structuredClone(task),
    history:async()=>({id:task.id,records:[record]}),
  }
  const signal = new AbortController().signal
  const nextTurn: Message[] = []
  let running: Promise<void> | undefined
  const agent = {
    id:'editor',session:{header:{agentPreset:'standard',origin:'user'}},
    inbox:{nextTurn,nextStep:[],remove(id:string){
      const i=nextTurn.findIndex(m=>m.id===id)
      if(i!==-1) nextTurn.splice(i,1)
      return i!==-1
    }},
    runMaintenance(job:(signal:AbortSignal)=>Promise<void>){ return running=job(signal) },
  }
  const events = new Map<string,(arg:unknown,next?:()=>Promise<Decision>)=>Promise<Decision>>()
  const host = {
    get:(key:string)=>key==='schedule'?schedule:key==='workingDirectory'?workingDirectory:undefined,
    workspaceRegistry,
    on(name:string,fn:Parameters<typeof events.set>[1]){
      events.set(name,fn)
      return ()=>events.delete(name)
    },
  }
  registerScheduleGate(host as unknown as Context, callbacks)
  function insert(message=reminder) {
    nextTurn.push(message)
    events.get('agent/inbox/inserted')!({agent,message})
    return running
  }
  const step = (messages=nextTurn)=>events.get('agent/pre-step')!(
    {agent,modelSelection:model,messages,signal},async()=>({kind:'enter',messages}))
  return {record,calls,errors,callbacks,nextTurn,insert,step}
}

test('绑定任务与原生回执一致时只接管首步一次', async()=>{
  const f=fixture()
  await f.insert()
  assert.deepEqual(f.calls,[{
    taskId:'task',slotId:'morning',messageId:'wake',sessionId:'editor',scheduledAt:planned,manual:false,
  }])
  const result=await f.step()
  assert.equal(result.kind,'enter')
  assert.deepEqual(result.messages.map(m=>m.source.kind),['schedule','briefroom-context'])
  assert.deepEqual(await f.step(),{kind:'enter',messages:[reminder]})
})

test('用户复制提醒或回执来自另一会话时不触发采编，不删除原始消息',async()=>{
  const copy=fixture()
  await copy.insert(other)
  assert.deepEqual(copy.calls,[])
  assert.deepEqual(copy.nextTurn,[other])
  const foreign=fixture()
  foreign.record.targetSessionId='elsewhere'
  await foreign.insert()
  assert.deepEqual(foreign.calls,[])
  assert.deepEqual(foreign.nextTurn,[reminder])
  assert.equal(foreign.errors.length,1)
})

test('入箱后失去工作区绑定，首步拒绝接管',async()=>{
  const f=fixture()
  await f.insert()
  assert.equal(f.calls.length,1)
  f.callbacks.workspaceId=()=>undefined
  assert.equal((await f.step()).kind,'reject')
  assert.equal(f.errors.length,1)
})

test('首步出现用户插话时只撤下定时提醒，保留用户输入',async()=>{
  const f=fixture()
  await f.insert()
  assert.deepEqual(await f.step([other, reminder]),{kind:'enter',messages:[other]})
  assert.equal(f.errors.length,1)
})
