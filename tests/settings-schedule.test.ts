import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsDocument, SettingsSlot } from '../src/settings.ts'
import { ScheduleBridge, type ScheduleEntry } from '../src/host/schedule-bridge.ts'
import { SettingsService } from '../src/host/settings.ts'
import { settingsAction } from '../src/host/settings-actions.ts'
import { workspace } from './workspace-fixture.ts'

const morning:SettingsSlot = {
  id:'am',name:'晨报',time:'08:00',timeZone:'Asia/Shanghai',days:[1,2,3,4,5],overrides:{},
}
const enable = {action:'enable',slotId:'am',version:0}
type Create = Pick<ScheduleEntry,'title'|'prompt'|'target'> & {
  timing:{weekly:{time:string;time_zone:string;weekdays:number[]}}
}

// Keep the native task and settings document separate so a write to either can fail.
function fixture() {
  let doc:SettingsDocument = {version:0,global:{},slots:[morning]}
  const tasks = new Map<string,ScheduleEntry>()
  const faults = {write:false,conflict:false}
  let revision = 0
  function save(task:ScheduleEntry) {
    const entry = {...task,updatedAt:new Date(++revision).toISOString()}
    tasks.set(task.id,entry)
    return structuredClone(entry)
  }
  const schedule = {
    async view({id}:{id:string}) { return structuredClone(tasks.get(id) ?? {id,code:'schedule_not_found'}) },
    async create({timing,...request}:Create) {
      const {time,time_zone,weekdays}=timing.weekly
      return save({...request,kind:'weekly',time,timeZone:time_zone,weekdays,
        id:'task-'+(revision+1),status:'active',scheduledAt:'2099-01-01T00:00:00.000Z'})
    },
    async edit({id,action,expectedUpdatedAt,patch}:{
      id:string;action:string;expectedUpdatedAt:string;patch:{title:string}
    }) {
      const entry = tasks.get(id)!
      if (faults.conflict) {
        faults.conflict=false
        save({...entry,title:'原生抢先改名'})
      }
      if (tasks.get(id)!.updatedAt!==expectedUpdatedAt) return {id,code:'schedule_conflict'}
      if (action==='delete') return {id,deleted:tasks.delete(id)}
      return save({...entry,title:patch.title})
    },
    async run(){throw new Error('unexpected run')},
  }
  const {workspaceRegistry} = workspace([])
  const ctx = {get:(name:string)=>name==='schedule'?schedule:workspaceRegistry} as unknown as Context
  const service = new SettingsService({
    global:{get:()=>doc,async set(value){if (faults.write) throw new Error('write failed'); doc=value}},
    async close(){},
  })
  service.connect(new ScheduleBridge(ctx,async ()=>'desk'),()=>({}))
  const tool = (input:unknown)=>settingsAction(service,input,{timeZone:'UTC',models:[]},new AbortController().signal)
  return {service,tool,tasks,save,faults}
}

test('原生任务在写入时抢先编辑，不用旧设置覆盖', async () => {
  const {service,tool,tasks,faults} = fixture()
  await service.manage(enable)
  faults.conflict = true
  const result = await tool({action:'update',target:'am',version:1,slot:{name:'新名字'}})
  assert.equal(result.status,'conflict')
  assert.equal(tasks.get('task-1')?.title,'原生抢先改名')
  assert.equal(service.read().slots[0].name,'原生抢先改名')
})

test('绑定写入失败时回滚刚创建的原生任务', async () => {
  const {service,tasks,faults} = fixture()
  faults.write = true
  await assert.rejects(service.manage(enable),/write failed/)
  assert.equal(tasks.size,0)
  assert.deepEqual(service.read(),{version:0,global:{},slots:[morning]})
})

test('原生任务改用后，删除本地时段不能删除原生任务',async()=>{
  const {service,tool,tasks,save}=fixture()
  const enabled=await service.manage(enable)
  const changed=save({...tasks.get('task-1')!,prompt:'Other use'})
  await assert.rejects(service.manage({action:'unlink',slotId:'am',version:enabled.version}),{status:409})
  const current=await tool({action:'list'})
  assert.equal(current.slots?.[0].state,'detached')
  const result=await tool({action:'delete',target:'am',version:current.version})
  assert.equal(result.status,'deleted')
  assert.deepEqual(tasks.get('task-1'),changed)
})

test('并发启用只创建一个任务，普通设置更新不能换绑或抹除绑定', async () => {
  const {service,tasks} = fixture()
  const [saved] = await Promise.all([service.manage(enable),assert.rejects(service.manage(enable),{status:409})])
  assert.equal(tasks.size,1)
  const slot = saved.slots[0]
  const forged = {...slot,schedule:{...slot.schedule!,id:'another'}}
  await assert.rejects(service.update({slots:[forged],version:1}),{status:400})
  await assert.rejects(service.update({slots:[],version:1}),{status:400})
  assert.equal(service.read().slots[0].schedule?.id,'task-1')
})
