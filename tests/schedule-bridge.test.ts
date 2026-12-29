import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsSlot } from '../src/settings.ts'
import { ScheduleBridge, schedulePrompt } from '../src/host/schedule-bridge.ts'
import type { ScheduleEntry } from '../src/host/schedule-bridge.ts'
import { directory, registryFixture } from './schedule-workspace.ts'
import { existsSync, mkdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'

const signal = new AbortController().signal
const draft: SettingsSlot = {
  id:'morning', name:'晨报', time:'07:30', timeZone:'Asia/Shanghai', days:[1,2,3,4,5,6,7],
  overrides:{team:false, instructions:'仅关注财经', topics:['游戏']},
}
const id = 'native-1'
const updatedAt = '2026-12-26T11:00:00.000Z'
const nextAt = '2099-01-01T23:30:00.000Z'
const target = {kind:'new',create:{workspaceId:'room',agentPreset:'standard'}}
const bound: SettingsSlot = {...draft,schedule:{id,workspaceId:'room',enabled:true,nextAt,updatedAt}}
const receipt = {
  messageId:'message', targetSessionId:'edition',
  scheduledAt:'2026-12-26T12:00:00.000Z', deliveredAt:'2026-12-26T12:00:03.000Z',
}

function fixture() {
  const entry: ScheduleEntry = {
    id,title:draft.name,prompt:schedulePrompt(draft.id),kind:'daily',time:'07:30:00.000',
    timeZone:draft.timeZone,target,status:'active',scheduledAt:nextAt,updatedAt,
  }
  const method = () => mock.fn(async (..._args:unknown[]):Promise<unknown> => structuredClone(entry))
  const schedule = {view:method(),edit:method(),create:method(),run:method()}
  const workspace = mock.fn(async ()=>'room')
  const registry=registryFixture('room')
  const services: Record<string,unknown> = {schedule,workspaceRegistry:registry}
  const ctx = {get:(name:string)=>services[name]} as unknown as Context
  const bridge = new ScheduleBridge(ctx,workspace)
  return {entry,schedule,workspace,registry,services,bridge}
}

test('草稿不查任务，启用时创建标准新会话的每日任务，提示只引用时段 ID', async () => {
  const {bridge,schedule,workspace} = fixture()
  assert.equal(bridge.available,true)
  assert.deepEqual(await bridge.inspect(draft),draft)
  await assert.rejects(bridge.apply(draft,'resume',signal),/先启用/)
  assert.equal(workspace.mock.callCount(),0)
  assert.deepEqual(await bridge.apply(draft,'enable',signal),bound)
  assert.equal(workspace.mock.callCount(),1)
  assert.deepEqual(schedule.view.mock.calls[0].arguments,[{id}])
  assert.deepEqual(schedule.create.mock.calls[0].arguments,[{
    title:'晨报',prompt:'Briefroom · morning\nFollow the Briefroom editorial instructions attached to this delivery. If the editing context is missing, stop without generating a briefing.',
    timing:{kind:'daily',daily:{time:'07:30:00',time_zone:'Asia/Shanghai'}},target,
  },undefined,signal])
})

test('旧中文任务按原绑定读取、编辑和执行，不另建任务或改写提醒内容',async()=>{
  const {bridge,schedule,entry}=fixture()
  entry.prompt='Briefroom · morning\n请按本次投递附带的简报室采编要求执行。若未收到本期采编上下文，请停止，不要自行生成。'
  assert.deepEqual(await bridge.inspect(bound),bound)
  await bridge.apply(bound,'update',signal)
  assert.deepEqual(schedule.edit.mock.calls[0].arguments[0],{
    id,action:'update',expectedUpdatedAt:updatedAt,
    patch:{title:draft.name,timing:{kind:'daily',daily:{time:entry.time,time_zone:draft.timeZone}}},
  })
  await bridge.apply(bound,'run',signal)
  assert.equal(schedule.run.mock.callCount(),1)
  assert.equal(schedule.create.mock.callCount(),0)
  entry.prompt+=' '
  assert.ok((await bridge.inspect(bound)).schedule?.problem)
})

test('每周时段使用排好序的 ISO 星期，按任务 ID 回读原生修改、暂停和投递回执', async () => {
  const {bridge,schedule,entry,workspace} = fixture()
  Object.assign(entry,{kind:'weekly',weekdays:[1,3,7]})
  const slot = await bridge.apply({...draft,days:[7,1,3]},'enable',signal)
  assert.deepEqual(slot.days,[1,3,7])
  assert.deepEqual(schedule.create.mock.calls[0].arguments[0],{
    title:draft.name,prompt:entry.prompt,target,
    timing:{kind:'weekly',weekly:{time:'07:30:00',time_zone:'Asia/Shanghai',weekdays:[1,3,7]}},
  })
  Object.assign(entry,{title:'晚报',time:'20:15:00.000',timeZone:'America/New_York',weekdays:[6],
    status:'paused',updatedAt:receipt.deliveredAt,lastDelivery:receipt})
  assert.deepEqual(await bridge.inspect(slot),{
    ...draft,name:'晚报',time:'20:15',timeZone:'America/New_York',days:[6],
    schedule:{id,workspaceId:'room',enabled:false,updatedAt:receipt.deliveredAt,lastAt:receipt.deliveredAt,lastOccurrence:receipt.scheduledAt},
  })
  assert.deepEqual(schedule.view.mock.calls[0].arguments,[{id}])
  assert.equal(workspace.mock.callCount(),1)
})

test('暂停、恢复和删除仅操作已绑定任务，原生编辑携带读取的版本', async () => {
  const {bridge,schedule,workspace} = fixture()
  const version = {id,expectedUpdatedAt:updatedAt}
  schedule.edit.mock.mockImplementationOnce(async ()=>({...fixture().entry,status:'paused'}))
  const paused = await bridge.apply(bound,'pause',signal)
  assert.deepEqual(paused.schedule,{id,workspaceId:'room',enabled:false,updatedAt})
  assert.deepEqual(await bridge.apply(paused,'resume',signal),bound)
  schedule.edit.mock.mockImplementationOnce(async ()=>({id,deleted:true}))
  assert.deepEqual(await bridge.apply(bound,'delete',signal),draft)
  assert.deepEqual(schedule.edit.mock.calls.map(call=>call.arguments),[
    [{...version,action:'update',patch:{active:false}},undefined,signal],
    [{...version,action:'update',patch:{active:true}},undefined,signal],
    [{...version,action:'delete'},undefined,signal],
  ])
  assert.equal(workspace.mock.callCount(),0)
})

test('改名和调整周期不改启停或提示，保留原生秒数，旧任务使用 null 比对版本', async () => {
  const {bridge,schedule,entry} = fixture()
  entry.time = '07:30:12.500'
  delete entry.updatedAt
  const slot = await bridge.inspect(bound)
  await bridge.apply({...slot,name:'周五',days:[5],timeZone:'UTC'},'update',signal)
  await bridge.apply({...slot,time:'09:10'},'update',signal)
  assert.deepEqual(schedule.edit.mock.calls.map(call=>call.arguments[0]),[
    {id,action:'update',expectedUpdatedAt:null,patch:{
      title:'周五',timing:{kind:'weekly',weekly:{time:'07:30:12.500',time_zone:'UTC',weekdays:[5]}},
    }},
    {id,action:'update',expectedUpdatedAt:null,patch:{
      title:draft.name,timing:{kind:'daily',daily:{time:'09:10:00',time_zone:'Asia/Shanghai'}},
    }},
  ])
})

test('立即执行仅调用原生 run，不消耗下一次定时投递，拒绝重复请求', async () => {
  const {bridge,schedule,entry} = fixture()
  schedule.run.mock.mockImplementationOnce(async ()=>({...entry,lastDelivery:receipt,updatedAt:receipt.deliveredAt}))
  const result = await bridge.apply(bound,'run',signal)
  assert.deepEqual(result.schedule,{id,workspaceId:'room',enabled:true,nextAt,lastAt:receipt.deliveredAt,lastOccurrence:receipt.scheduledAt,updatedAt:receipt.deliveredAt})
  assert.deepEqual(schedule.run.mock.calls[0].arguments,[{id},signal])
  schedule.run.mock.mockImplementationOnce(async ()=>({id,code:'schedule_execution_pending'}))
  await assert.rejects(bridge.apply(bound,'run',signal),/投递间隔/)
  assert.equal(schedule.create.mock.callCount()+schedule.edit.mock.callCount(),0)
})

test('编辑前已过期、原生事务冲突或任务刚被删都不重试覆写', async () => {
  const {bridge,schedule,entry} = fixture()
  entry.updatedAt = receipt.deliveredAt
  await assert.rejects(bridge.apply(bound,'update',signal),{status:409})
  await assert.rejects(bridge.apply(bound,'run',signal),{status:409})
  assert.equal(schedule.edit.mock.callCount()+schedule.run.mock.callCount(),0)
  const current = await bridge.inspect(bound)
  schedule.edit.mock.mockImplementationOnce(async ()=>({id,code:'schedule_conflict'}))
  await assert.rejects(bridge.apply(current,'update',signal),{status:409})
  schedule.edit.mock.mockImplementationOnce(async ()=>({id,code:'schedule_not_found'}))
  await assert.rejects(bridge.apply(current,'delete',signal),{status:409})
  assert.equal(schedule.edit.mock.callCount(),2)
})

test('原生删除后标失联，不能自动重建或误改换了提示、目标或周期的任务', async () => {
  for (const patch of [
    {code:'schedule_not_found'}, {prompt:schedulePrompt('other')}, {kind:'cron'},
    {target:{kind:'new_once',create:target.create}}, {target:{kind:'session',sessionId:'other'}},
    {target:{kind:'new',create:{workspaceId:'another',agentPreset:'standard'}}},
    {target:{kind:'new',create:{workspaceId:'room',agentPreset:'ptc'}}},
  ]) {
    const {bridge,schedule,entry} = fixture()
    schedule.view.mock.mockImplementation(async ()=>({...entry,...patch}))
    const slot = await bridge.inspect(bound)
    assert.ok(slot.schedule?.problem)
    assert.equal(!!slot.schedule.missing,'code' in patch)
    assert.equal(slot.schedule.enabled,false)
    assert.equal(slot.schedule.nextAt,undefined)
    for (const action of ['enable','resume','run','update','pause'] as const) {
      await assert.rejects(bridge.apply(slot,action,signal),{status:400})
    }
    await assert.rejects(bridge.apply(slot,'delete',signal))
    assert.equal(schedule.create.mock.callCount()+schedule.edit.mock.callCount()+schedule.run.mock.callCount(),0)
  }
})

test('只读检查先核对原生目标 ID，区分目录、工作区、改用、读取故障与旧版有效绑定',async()=>{
  const {bridge,schedule,workspace,registry,entry}=fixture()
  const legacy={...draft,schedule:{id,enabled:true,nextAt,updatedAt}}
  assert.deepEqual(await bridge.inspect(legacy),bound)
  const state=async()=> (await bridge.inspect(bound)).schedule?.failure
  const original=registry.spaces[0]
  registry.spaces.unshift({...original,id:'different'})
  assert.equal(await state(),undefined)
  entry.target={kind:'new',create:{workspaceId:'different',agentPreset:'standard'}}
  assert.equal(await state(),'detached')
  entry.target=target
  registry.environments.mainDirectory=()=>{throw new Error('transient')}
  assert.equal(await state(),'unreadable')
  registry.environments.mainDirectory=()=>process.cwd()
  assert.equal(await state(),'detached')
  registry.environments.mainDirectory=()=>directory
  rmdirSync(directory)
  try {
    assert.equal(await state(),'directory_missing')
    assert(!existsSync(directory))
    registry.spaces.pop()
    assert.equal(await state(),'workspace_missing')
    registry.spaces.push(original)
    writeFileSync(directory,'occupied')
    assert.equal(await state(),'directory_unavailable')
    unlinkSync(directory)
  } finally { if(!existsSync(directory)) mkdirSync(directory) }
  assert.equal(await state(),undefined)
  assert.equal(workspace.mock.callCount()+schedule.create.mock.callCount()+schedule.edit.mock.callCount(),0)
})

test('调度服务缺失、读取异常和取消都不会删除绑定或创建任务', async () => {
  const {bridge,schedule,services,workspace} = fixture()
  delete services.schedule
  assert.equal(bridge.available,false)
  await assert.rejects(bridge.apply(draft,'enable',signal),/不可用/)
  assert.equal(workspace.mock.callCount(),0)
  services.schedule = schedule
  schedule.view.mock.mockImplementation(async ()=>{throw new Error('offline')})
  const slot = await bridge.inspect(bound)
  assert.equal(slot.schedule?.missing,undefined)
  assert.equal(slot.schedule?.nextAt,nextAt)
  assert.match(slot.schedule!.problem!,/上次状态/)
  await assert.rejects(bridge.apply(slot,'delete',signal),/offline/)
  const cancel = new AbortController()
  workspace.mock.mockImplementation(async ()=>{cancel.abort();return 'room'})
  await assert.rejects(bridge.apply(draft,'enable',cancel.signal),{name:'AbortError'})
  assert.equal(schedule.create.mock.callCount()+schedule.edit.mock.callCount(),0)
})

test('过期未确认与正常等待分开，原生收到新投递回执后清除诊断', async () => {
  const {bridge,entry} = fixture()
  entry.scheduledAt = updatedAt
  entry.deliveryFloorEndsAt = nextAt
  assert.equal((await bridge.inspect(bound)).schedule?.deliveryError,undefined)
  delete entry.deliveryFloorEndsAt
  const overdue = await bridge.inspect(bound)
  assert.match(overdue.schedule!.deliveryError!,/尚未确认投递/)
  entry.scheduledAt = nextAt
  entry.lastDelivery = receipt
  const recovered = await bridge.inspect(overdue)
  assert.equal(recovered.schedule?.deliveryError,undefined)
  assert.equal(recovered.schedule?.lastAt,receipt.deliveredAt)
})

test('刚创建的原生任务读取失败也保留 ID，后续刷新恢复且不会重复创建',async()=>{
  const {bridge,schedule}=fixture()
  schedule.view.mock.mockImplementationOnce(async()=>{throw new Error('temporary')})
  const pending=await bridge.apply(draft,'enable',signal)
  assert.equal(pending.schedule?.id,id)
  assert.equal(pending.schedule?.failure,'unreadable')
  assert.equal(pending.schedule?.nextAt,undefined)
  assert.deepEqual(await bridge.inspect(pending),bound)
  assert.equal(schedule.create.mock.callCount(),1)
})
