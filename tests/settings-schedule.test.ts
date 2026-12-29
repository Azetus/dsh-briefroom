import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsDocument, SettingsSlot } from '../src/settings.ts'
import { ScheduleBridge, type ScheduleEntry } from '../src/host/schedule-bridge.ts'
import { SettingsService } from '../src/host/settings.ts'
import { settingsAction } from '../src/host/settings-actions.ts'
import { directory, registryFixture } from './schedule-workspace.ts'
import { existsSync, mkdirSync, rmdirSync } from 'node:fs'

const morning:SettingsSlot = {
  id:'am',name:'晨报',time:'08:00',timeZone:'Asia/Shanghai',days:[1,2,3,4,5],overrides:{topics:['游戏']},
}
const evening:SettingsSlot = {...morning,id:'pm',name:'晚报',time:'20:30',overrides:{team:false}}
const nextAt = '2099-01-01T00:00:00.000Z'
const deliveredAt = '2026-12-26T00:00:02.000Z'
type Daily = {time:string;time_zone:string}
type Timing = {kind:'daily';daily:Daily} | {kind:'weekly';weekly:Daily & {weekdays:number[]}}
function rule(timing:Timing) {
  const local = timing.kind==='daily' ? timing.daily : timing.weekly
  return {kind:timing.kind,time:local.time,timeZone:local.time_zone,
    weekdays:timing.kind==='weekly' ? timing.weekly.weekdays : undefined}
}

// Use the real settings queue, schemas and ScheduleBridge. The two durable
// stores below can fail independently, or be edited outside Briefroom.
function fixture() {
  let doc:SettingsDocument = {version:0,global:{language:'简体中文'},slots:[morning,evening]}
  const tasks = new Map<string,ScheduleEntry>()
  const faults = {write:false,remove:false,conflict:false}
  const edits:string[] = []
  let revision = 0
  let created = 0
  function save(task:ScheduleEntry) {
    const entry = {...task,updatedAt:new Date(++revision).toISOString()}
    tasks.set(task.id,entry)
    return structuredClone(entry)
  }
  const schedule = {
    async view({id}:{id:string}) { return structuredClone(tasks.get(id) ?? {id,code:'schedule_not_found'}) },
    async create({timing,...request}:Pick<ScheduleEntry,'title'|'prompt'|'target'> & {timing:Timing}) {
      return save({...request,...rule(timing),id:'task-'+(++created),status:'active',scheduledAt:nextAt})
    },
    async edit({id,action,expectedUpdatedAt,patch}:{
      id:string;action:string;expectedUpdatedAt:string;patch:{active:boolean}|{title:string;timing:Timing}
    }) {
      const entry = tasks.get(id)!
      if (faults.conflict) {
        faults.conflict=false
        save({...entry,title:'原生抢先改名'})
      }
      if (tasks.get(id)!.updatedAt!==expectedUpdatedAt) return {id,code:'schedule_conflict'}
      edits.push(id)
      if (action==='delete') {
        if (faults.remove) throw new Error('remove failed')
        return {id,deleted:tasks.delete(id)}
      }
      return 'active' in patch ? save({...entry,status:patch.active?'active':'paused'})
        : save({...entry,title:patch.title,...rule(patch.timing)})
    },
    async run({id}:{id:string}) {
      return save({...tasks.get(id)!,lastDelivery:{messageId:'msg',targetSessionId:'editor',scheduledAt:deliveredAt,deliveredAt}})
    },
  }
  const registry = registryFixture('briefroom')
  const ctx = {get:(name:string)=>name==='schedule'?schedule:registry} as unknown as Context
  const bridge = new ScheduleBridge(ctx,async ()=>registry.spaces[0].id)
  const service = new SettingsService({
    global:{get:()=>doc,async set(value){if (faults.write) throw new Error('write failed'); doc=value}},
    async close(){},
  })
  const disconnect = service.connect(bridge,()=>({'task-1':{status:'published',scheduledAt:deliveredAt,read:false}}))
  const tool = (input:unknown)=>settingsAction(service,input,{timeZone:'UTC',models:[]},new AbortController().signal)
  return {service,tool,disconnect,tasks,save,edits,faults,registry}
}

test('工具和设置页共用多时段任务，改选题不动调度，改时间只影响对应任务', async () => {
  const {service,tool,tasks,edits} = fixture()
  const first = await tool({action:'enable',target:'晨报',version:0})
  assert.equal(first.slot?.state,'enabled')
  assert.equal(first.slot?.nextAt,nextAt)
  assert.equal(first.slot?.taskId,'task-1')
  const second = await service.manage({action:'enable',slotId:'pm',version:first.version})
  assert.equal(second.slots[1].schedule?.id,'task-2')
  const untouched = structuredClone(tasks.get('task-2'))
  const originalPrompt = tasks.get('task-1')?.prompt
  const updated = await tool({action:'update',target:'am',version:second.version,fields:{topics:['科技']}})
  assert.deepEqual(updated.effective?.topics,['科技'])
  assert.deepEqual(edits,[])
  const page = service.read()
  page.slots[0].time = '06:25'
  page.slots[0].days = [7,2]
  const saved = await service.update(page)
  assert.deepEqual(saved.slots[0].days,[2,7])
  assert.equal(tasks.get('task-1')?.time,'06:25:00')
  const modified = await tool({action:'update',target:'晨报',version:saved.version,slot:{name:'早刊',timeZone:'UTC'}})
  assert.equal(modified.slot?.time,'06:25')
  assert.equal(tasks.get('task-1')?.title,'早刊')
  assert.equal(tasks.get('task-1')?.timeZone,'UTC')
  assert.equal(tasks.get('task-1')?.prompt,originalPrompt)
  const paused = await tool({action:'pause',target:'早刊',version:modified.version})
  assert.equal(paused.slot?.state,'paused')
  assert.equal(paused.slot?.nextAt,null)
  const resumed = await service.manage({action:'resume',slotId:'am',version:paused.version})
  const ran = await tool({action:'run',target:'am',version:resumed.version})
  assert.equal(ran.slot?.lastAt,deliveredAt)
  assert.equal(ran.slot?.nextAt,nextAt)
  assert.deepEqual((await service.sync()).slots[1],second.slots[1])
  assert.deepEqual(tasks.get('task-2'),untouched)
  const deleted = await tool({action:'delete',target:'am',version:ran.version})
  assert.equal(deleted.status,'deleted')
  assert.deepEqual(deleted.slots?.map(slot=>slot.slotId),['pm'])
  assert.deepEqual([...tasks.keys()],['task-2'])
})

test('原生改名、暂停、切换时区让两端旧版本失效，重复读取不增加版本', async () => {
  const {service,tool,tasks,save,edits} = fixture()
  const original = await service.manage({action:'enable',slotId:'am',version:0})
  const title = '晨'.repeat(120)
  save({...tasks.get('task-1')!,title,time:'09:30:00.000',weekdays:[6,7],timeZone:'UTC',status:'paused'})
  await assert.rejects(service.update(original),{status:409})
  await assert.rejects(service.manage({action:'delete',slotId:'am',version:1}),{status:409})
  const stale = await tool({action:'resume',target:'am',version:1})
  assert.equal(stale.status,'conflict')
  assert.equal(stale.slot?.name,title)
  assert.equal(stale.slot?.time,'09:30')
  assert.equal(stale.slot?.timeZone,'UTC')
  assert.deepEqual(stale.slot?.days,[6,7])
  assert.equal(stale.slot?.state,'paused')
  assert.equal((await tool({action:'list'})).version,2)
  assert.deepEqual(edits,[])
})

test('有原生绑定和缺失任务时，普通会话的工具回执仍可无损转换为 JSON', async () => {
  const {tool,tasks}=fixture()
  const json=(value:unknown)=>assert.deepEqual(JSON.parse(JSON.stringify(value)),value)
  json(await tool({action:'enable',target:'am',version:0}))
  json(await tool({action:'list'}))
  json(await tool({action:'pause',target:'am',version:1}))
  json(await tool({action:'get',target:'am'}))
  tasks.clear()
  json(await tool({action:'list'}))
})

test('原生任务在写入时抢先编辑，工具冲突结果带回最新值且不覆盖', async () => {
  const {service,tool,faults,edits} = fixture()
  await service.manage({action:'enable',slotId:'am',version:0})
  faults.conflict = true
  const result = await tool({action:'update',target:'am',version:1,slot:{name:'新名字'}})
  assert.equal(result.status,'conflict')
  assert.equal(result.slot?.name,'原生抢先改名')
  assert.equal(result.version,2)
  assert.deepEqual(edits,[])
})

test('原生删除的时段只标失联，解除后保留草稿，再明确启用才创建新任务', async () => {
  const {service,tool,tasks,edits} = fixture()
  await service.manage({action:'enable',slotId:'am',version:0})
  tasks.delete('task-1')
  const missing = await tool({action:'get',target:'am'})
  assert.equal(missing.slot?.state,'missing')
  assert.equal((await tool({action:'enable',target:'am',version:missing.version})).ok,false)
  assert.equal(tasks.size,0)
  const detached = await tool({action:'unlink',target:'am',version:missing.version})
  assert.deepEqual(service.read().slots[0],morning)
  assert.deepEqual(edits,[])
  const again = await tool({action:'enable',target:'am',version:detached.version})
  assert.equal(again.slot?.taskId,'task-2')
  const removed = await service.manage({action:'unlink',slotId:'am',version:again.version})
  assert.equal(tasks.size,0)
  assert.deepEqual(removed.slots[0],morning)
})

test('绑定失败回滚刚创建的原生任务，清理也失败时返回需核对的任务 ID', async () => {
  const {service,tasks,faults} = fixture()
  faults.write = true
  const request = {action:'enable',slotId:'am',version:0}
  await assert.rejects(service.manage(request),/write failed/)
  assert.equal(tasks.size,0)
  assert.equal(service.version,0)
  faults.remove = true
  await assert.rejects(service.manage(request),/task-2/)
  assert.equal(tasks.size,1)
  assert.deepEqual(service.read().slots[0],morning)
})

test('工作区移除后同路径重建不接管旧任务，显式解除只保留本地草稿，再次启用回读新任务',async()=>{
  const {service,tool,tasks,registry,edits,save}=fixture()
  await service.manage({action:'enable',slotId:'am',version:0})
  const paused=save({...tasks.get('task-1')!,status:'paused',
    lastDelivery:{messageId:'msg',targetSessionId:'editor',scheduledAt:deliveredAt,deliveredAt}})
  await service.sync()
  registry.spaces[0].id='replacement'
  const broken=await tool({action:'get',target:'am'})
  assert.equal(broken.slot?.state,'workspace_missing')
  assert.equal(broken.slot?.nextAt,null)
  assert.equal(broken.slot?.taskId,paused.id)
  assert.equal(broken.slot?.lastAt,deliveredAt)
  assert.equal((await service.sync()).slots[0].schedule?.lastOccurrence,deliveredAt)
  assert.equal((await tool({action:'enable',target:'am',version:broken.version})).ok,false)
  assert.equal(tasks.size,1)
  const detached=await tool({action:'unlink',target:'am',version:broken.version})
  assert.equal(detached.slot?.state,'draft')
  assert.match(detached.message!,/task-1/)
  assert.deepEqual(service.read().slots[0],morning)
  const again=await tool({action:'enable',target:'am',version:detached.version})
  assert.equal(again.slot?.taskId,'task-2')
  assert.equal(again.slot?.nextAt,nextAt)
  assert.equal(tasks.get('task-2')?.target.create?.workspaceId,'replacement')
  assert.deepEqual(tasks.get('task-1'),paused)
  assert.deepEqual(edits,[])
  assert.equal(tasks.size,2)
})

test('暂时无法读取或仅目录故障时不得声称已启用、删除任务或静默改为草稿',async()=>{
  const {service,tool,tasks,registry,edits,disconnect}=fixture()
  await service.manage({action:'enable',slotId:'am',version:0})
  const original=structuredClone(tasks.get('task-1'))
  const broken=async(state:string)=>{
    const {slots,version}=await tool({action:'list'})
    assert.equal(slots?.[0].state,state)
    assert.equal(slots?.[0].nextAt,null)
    for(const action of ['delete','unlink','enable']) assert(!(await tool({action,target:'am',version})).ok)
    assert.deepEqual(tasks.get('task-1'),original)
    assert.deepEqual(edits,[])
    assert.equal(service.read().slots[0].schedule?.id,'task-1')
  }
  registry.environments.mainDirectory=()=>{throw new Error('temporary')}
  await broken('unreadable')
  registry.environments.mainDirectory=()=>directory
  rmdirSync(directory)
  try {
    await broken('directory_missing')
    assert(!existsSync(directory))
  } finally { mkdirSync(directory,{recursive:true}) }
  assert.equal((await tool({action:'get',target:'am'})).slot?.state,'enabled')
  disconnect()
  await broken('unreadable')
})

test('原生任务改用后不能按原绑定删除，解除关联不动任何原生任务',async()=>{
  const {service,tool,tasks,edits,save}=fixture()
  const enabled=await service.manage({action:'enable',slotId:'am',version:0})
  const changed=save({...tasks.get('task-1')!,prompt:'Other use'})
  await assert.rejects(service.manage({action:'unlink',slotId:'am',version:enabled.version}),{status:409})
  const current=await tool({action:'list'})
  assert.equal(current.slots?.[0].state,'detached')
  const result=await tool({action:'delete',target:'am',version:current.version})
  assert.equal(result.status,'deleted')
  assert.match(result.message!,/task-1/)
  assert.deepEqual(tasks.get('task-1'),changed)
  assert.deepEqual(edits,[])
})

test('并发启用只建一份，绑定后页面不能伪造元数据或绕过原生删除，断开调度仍可改选题', async () => {
  const {service,tool,disconnect,tasks,edits} = fixture()
  const request = {action:'enable',slotId:'am',version:0}
  const [saved] = await Promise.all([service.manage(request),assert.rejects(service.manage(request),{status:409})])
  assert.equal(tasks.size,1)
  const slot = saved.slots[0]
  const metadata = slot.schedule!
  for (const slots of [
    [evening], [morning,evening], [morning,{...evening,schedule:metadata}],
    ...[{id:'other'},{workspaceId:'another'},{workspaceId:undefined},{enabled:false},{updatedAt:deliveredAt},{missing:true}].map(change=>[
      {...slot,schedule:{...metadata,...change}},evening,
    ]),
  ]) await assert.rejects(service.update({slots,version:1}),{status:400})
  assert.deepEqual(edits,[])
  assert.equal(service.deliveries()['task-1'].status,'published')
  disconnect()
  assert.equal(service.available,false)
  assert.deepEqual(service.deliveries(),{})
  assert.equal((await tool({action:'pause',target:'am',version:1})).status,'unavailable')
  const edited = await tool({action:'update',target:'am',version:1,fields:{topics:['财经']}})
  assert.deepEqual(edited.slot?.topics,['财经'])
  assert.deepEqual(service.read().slots[0].schedule,metadata)
})
