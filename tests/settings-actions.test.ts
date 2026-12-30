import test from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { defaults } from '../src/settings.ts'
import type { SettingsCatalog, SettingsDocument, SettingsSlot } from '../src/settings.ts'
import { SettingsService } from '../src/host/settings.ts'
import { settingsAction, settingsActionSchema } from '../src/host/settings-actions.ts'

const catalog:SettingsCatalog = {
  timeZone:'Asia/Shanghai',
  models:[
    {provider:'deepseek-official',model:'deepseek-flash',name:'Flash',efforts:['high','low']},
    {provider:'other',model:'simple',name:'Simple',efforts:[]},
  ],
}
const morning:SettingsSlot = {
  id:'a',name:'晨报',time:'08:00',timeZone:'Asia/Shanghai',days:[1,2,3,4,5],overrides:{topics:['游戏']},
}

function fixture(slots:SettingsSlot[]=[]) {
  let value:SettingsDocument = {version:0,global:{},slots}
  const service = new SettingsService({
    global:{get:()=>value,async set(doc){ value=doc }},
    async close(){},
  })
  const run = (input:unknown, models=catalog, signal=new AbortController().signal) =>
    settingsAction(service,input,models,signal)
  return {service,run}
}

test('设置操作使用同一套严格的工具参数，list 和 get 返回最新宿主版本和生效值', async () => {
  const schema = z.toJSONSchema(settingsActionSchema,{io:'input',target:'draft-7'})
  assert.equal(schema.additionalProperties,false)
  assert.deepEqual(schema.required,['action'])
  const {run,service} = fixture([morning])
  assert.deepEqual((await run({action:'get'})).effective,defaults)
  await service.update({version:0,global:{regions:['国际'],instructions:'只报道已证实消息'}})
  const list = await run({action:'list'})
  assert.equal(list.version,1)
  assert.equal(list.slots?.[0].state,'draft')
  assert.equal(list.slots?.[0].nextAt,null)
  assert.deepEqual(list.slots?.[0].regions,['国际'])
  const read = await run({action:'get',target:'晨报'})
  assert.equal(read.target,'a')
  assert.deepEqual(read.fields,{topics:['游戏']})
  assert.equal(read.effective?.instructions,'只报道已证实消息')
  assert.deepEqual(read.catalog,catalog)
  assert.equal(service.version,1)
})

test('工具说明解释 auto 和只读预设，拒绝在内置预设内提交文本或通过工具写入隐藏草稿',async()=>{
  const schema=z.toJSONSchema(settingsActionSchema,{io:'input',target:'draft-7'})
  const json=JSON.stringify(schema)
  assert.match(json,/auto/)
  assert.match(json,/read-only/)
  assert.doesNotMatch(json,/customText|[\p{Script=Han}]/u)
  const {run,service}=fixture()
  const update={action:'update',target:'global',version:0}
  for(const persona of [
    {preset:'analysis',text:''},{preset:'concise',text:'请修改内置文风'},
    {preset:'custom',text:'原文',customText:'隐藏内容'},{preset:'casual',customText:'越权'},
  ]) {
    assert.equal((await run({...update,fields:{persona}})).status,'invalid')
  }
  assert.equal(service.version,0)
  assert.equal((await run({...update,fields:{language:'auto',persona:{preset:'analysis'}}})).status,'saved')
  assert.equal(service.read().global.language,'auto')
})

test('工具回执只显示启用的文风，隐藏草稿在页面读写、时段继承及版本冲突后仍可恢复',async()=>{
  const secret='  My private draft / 中文\n\n **文体**  '
  const {run,service}=fixture([morning])
  const custom={preset:'custom',text:secret}
  const saved=await run({action:'update',target:'global',version:0,fields:{persona:custom}})
  assert.deepEqual(saved.effective?.persona,custom)
  const builtIn={preset:'dialogue',text:''}
  const replies=[
    await run({action:'update',target:'global',version:1,fields:{persona:{preset:'dialogue'}}}),
    await run({action:'get'}),
    await run({action:'get',target:'a'}),
    await run({action:'update',target:'global',version:2,fields:{persona:{preset:'dialogue'}}}),
    await run({action:'reset',target:'a',version:1,reset:['persona']}),
    await run({action:'enable',target:'a',version:2}),
  ]
  assert.deepEqual(replies.map(r=>r.status),['saved','ok','ok','unchanged','conflict','unavailable'])
  for(const reply of replies) {
    assert.doesNotMatch(JSON.stringify(reply),/customText|private draft/)
    assert.deepEqual(reply.effective?.persona,builtIn)
    if(reply.target==='global') assert.deepEqual(reply.fields?.persona,builtIn)
  }
  assert.deepEqual(service.read().global.persona,{...builtIn,customText:secret})
  const override={...builtIn,customText:'private draft for this slot'}
  await service.update({version:2,slots:[{...morning,overrides:{persona:override}}]})
  const latest=await run({action:'update',target:'a',version:3,fields:{team:false}})
  assert.equal(latest.status,'saved')
  assert.doesNotMatch(JSON.stringify(latest),/customText|private draft/)
  assert.deepEqual(service.read().slots[0].overrides.persona,override)
})

test('新建时段只创建草稿，按字段修改、清空与恢复继承均保留无关设置', async () => {
  const {run,service} = fixture()
  const edited = await run({action:'update',target:'global',version:0,fields:{
    topics:['科技'],minStories:4,team:false,persona:{preset:'analysis'},instructions:'不要剧透',
  }})
  assert.deepEqual(edited.effective?.persona,{preset:'analysis',text:''})
  const created = await run({action:'create',version:edited.version,
    slot:{name:'周刊',time:'18:30'},fields:{topics:[],team:true,model:null,effort:null}})
  assert.equal(created.status,'saved')
  assert.equal(created.slot?.state,'draft')
  assert.deepEqual(created.slot?.days,[1,2,3,4,5,6,7])
  assert.equal(created.slot?.timeZone,catalog.timeZone)
  assert.deepEqual(created.effective?.topics,[])
  assert.equal(created.effective?.model,null)
  assert.equal(created.effective?.effort,null)
  assert.equal(created.effective?.minStories,4)
  const next = await run({action:'update',version:created.version,target:'周刊',
    slot:{days:[7]},fields:{language:'English',instructions:''}})
  assert.equal(next.target,created.target)
  assert.equal(next.slot?.time,'18:30')
  assert.deepEqual(next.slot?.days,[7])
  assert.equal(next.effective?.instructions,'')
  const reset = await run({action:'reset',target:created.target,version:next.version,
    reset:['team','topics','instructions']})
  assert.deepEqual(reset.effective?.topics,['科技'])
  assert.equal(reset.effective?.instructions,'不要剧透')
  assert.equal(reset.effective?.team,false)
  assert.deepEqual(service.read().slots[0].overrides,{model:null,effort:null,language:'English'})
  const redundant = await run({action:'reset',target:created.target,version:reset.version,reset:['team']})
  assert.equal(redundant.status,'unchanged')
  assert.equal(redundant.version,reset.version)
  const global = await run({action:'reset',target:'global',version:reset.version,reset:['minStories']})
  assert.equal(global.effective?.minStories,defaults.minStories)
  assert.equal(service.read().slots[0].overrides.language,'English')
})

test('人数上限区分单人、不限制和继承，按版本更新且不改变团队偏好',async()=>{
  const {run,service}=fixture()
  const read=await run({action:'get'})
  assert.equal(read.effective?.maxSubagents,4)
  assert.deepEqual(read.fields,{})
  const update={action:'update',target:'global',version:0}
  for(const maxSubagents of ['2',false,-1,2.5,Number.MAX_SAFE_INTEGER+1]){
    assert.equal((await run({...update,fields:{maxSubagents}})).status,'invalid')
  }
  const global=await run({...update,fields:{maxSubagents:12}})
  assert.equal(global.effective?.maxSubagents,12)
  const created=await run({action:'create',version:global.version,slot:{name:'晚报',time:'20:00'},fields:{maxSubagents:0}})
  assert.equal(created.effective?.maxSubagents,0)
  assert.equal(created.effective?.team,true)
  const slot={action:'update',target:created.target,version:created.version}
  const saved=await run({...slot,fields:{maxSubagents:null}})
  assert.deepEqual(saved.fields,{maxSubagents:null})
  assert.equal(saved.effective?.maxSubagents,null)
  const conflict=await run({...slot,fields:{maxSubagents:4}})
  assert.equal(conflict.status,'conflict')
  assert.equal(conflict.effective?.maxSubagents,null)
  const patch=await run({...slot,version:saved.version,fields:{team:false}})
  assert.equal(patch.effective?.maxSubagents,null)
  const reset={action:'reset',reset:['maxSubagents']}
  const inherited=await run({...reset,version:patch.version,target:created.target})
  assert.deepEqual(inherited.fields,{team:false})
  assert.equal(inherited.effective?.maxSubagents,12)
  await run({...reset,version:inherited.version,target:'global'})
  assert.deepEqual(service.read().global,{})
  assert.equal((await run({action:'get',target:created.target})).effective?.maxSubagents,4)
})

test('同名时段补问，选定 id 后只改目标，删除只允许草稿', async () => {
  const {run,service} = fixture([morning,{...morning,id:'b',time:'09:00',overrides:{topics:['财经']}}])
  const result = await run({action:'update',version:0,target:'晨报',slot:{time:'07:30'}})
  assert.equal(result.status,'ambiguous')
  assert.deepEqual(result.matches?.map(slot=>[slot.slotId,slot.time,slot.topics]),[
    ['a','08:00',['游戏']],['b','09:00',['财经']],
  ])
  assert.equal((await run({action:'delete',target:'晚报',version:0})).status,'not_found')
  assert.equal(service.version,0)
  const saved = await run({action:'update',version:0,target:'b',slot:{time:'07:30'},fields:{topics:['开源']}})
  assert.equal(saved.slot?.time,'07:30')
  assert.deepEqual(service.read().slots[0],morning)
  const deleted = await run({action:'delete',target:'b',version:1})
  assert.equal(deleted.status,'deleted')
  assert.deepEqual(service.read().slots,[morning])
})

test('未接入调度时明确拒绝启停和变更原生任务，仍可调整时段偏好', async () => {
  const bound = {...morning,id:'b',schedule:{id:'schedule1',workspaceId:'room',enabled:false}}
  const {run,service} = fixture([morning,bound])
  for (const request of [
    {action:'pause',target:'a'},{action:'resume',target:'b'},{action:'delete',target:'b'},
    {action:'update',target:'b',slot:{time:'07:30'},fields:{team:false}},
  ]) {
    const result = await run({...request,version:0})
    assert.equal(result.status,'unavailable')
    assert.equal(result.ok,false)
  }
  assert.equal(service.version,0)
  const edited = await run({action:'update',target:'b',version:0,fields:{team:false}})
  assert.equal(edited.slot?.state,'unreadable')
  assert.equal(edited.slot?.nextAt,null)
  assert.equal(edited.effective?.team,false)
  assert.deepEqual(service.read().slots[1].schedule,bound.schedule)
})

test('版本冲突回读最新值，同时提交只成功一份', async () => {
  const {run,service} = fixture()
  const update = {action:'update',version:0,target:'global'}
  const [first,second] = await Promise.all([
    run({...update,fields:{team:false}}),run({...update,fields:{topics:['电影']}}),
  ])
  assert.equal(first.status,'saved')
  assert.equal(second.status,'conflict')
  assert.equal(second.effective?.team,false)
  assert.equal(second.version,1)
  const stale = await run({action:'reset',target:'global',version:0,reset:['team']})
  assert.equal(stale.status,'conflict')
  assert.deepEqual(stale.fields,{team:false})
  assert.deepEqual(service.read().global,{team:false})
})

test('缺少目标或版本、越界字段、无效时段及越权任务参数均不能修改设置', async () => {
  const {run,service} = fixture([morning])
  const update = {action:'update',target:'global',version:0}
  for (const request of [
    {...update,fields:{team:false},target:undefined},{...update,fields:{team:false},version:undefined},
    {...update,fields:{topics:['a','a']}},{...update,fields:{persona:{preset:'custom'}}},
    {...update,fields:{minStories:6}},{...update,fields:{team:'false'}},{...update,fields:{unknown:1}},
    {...update,fields:{}},{...update,reset:['team']},{...update,slot:{time:'09:30'}},
    {...update,action:'reset',reset:[]},{...update,action:'reset',reset:['unknown']},
    {...update,action:'delete'},{...update,action:'get',fields:{team:true}},
    {...update,target:'a',slot:{time:'24:00'}},{...update,target:'a',slot:{schedule:{enabled:true}}},
    {action:'create',slot:{time:'08:00'},version:0},{action:'create',version:0,slot:{name:'晨报'}},
    {action:'list',extra:'forbidden'},
  ]) assert.equal((await run(request)).status,'invalid',JSON.stringify(request))
  assert.equal(service.version,0)
})

test('模型和档位按目标生效值及当前目录核验，目录离线仍可保存但说明未核实', async () => {
  const {run,service} = fixture([morning])
  const update = {action:'update',target:'a',version:0}
  const model = {provider:'other',model:'simple'}
  for (const fields of [{model:{...model,model:'unknown'}},{effort:'max'},{model}]) {
    const result = await run({...update,fields})
    assert.equal(result.status,'invalid')
    assert.deepEqual(result.catalog,catalog)
  }
  assert.equal(service.version,0)
  assert.equal((await run({...update,fields:{model,effort:null}})).status,'saved')
  const offline = await run({...update,version:1,fields:{effort:'high'}},{...catalog,models:[]})
  assert.equal(offline.status,'saved')
  assert.match(offline.message ?? '',/未核实/)
  assert.equal((await run({...update,version:2,fields:{team:false}})).status,'saved')
})

test('调用在入队前或排队时取消，不能写入设置', async () => {
  const {run,service} = fixture()
  const request = {action:'update',target:'global',version:0,fields:{team:false}}
  const stop = new AbortController()
  const pending = run(request,catalog,stop.signal)
  stop.abort()
  await assert.rejects(pending,{name:'AbortError'})
  await assert.rejects(run(request,catalog,stop.signal),{name:'AbortError'})
  assert.equal(service.version,0)
})

test('存储写入失败只报告未确认，不冒报出刊或泄露宿主错误', async () => {
  const service = new SettingsService({
    global:{
      get:()=>({version:2,global:{},slots:[]}),
      async set(){ throw new Error('private host detail') },
    },
    async close(){},
  })
  const request = {action:'create',version:2,slot:{name:'晨报',time:'08:00'}}
  const response = await settingsAction(service,request,catalog,new AbortController().signal)
  assert.equal(response.ok,false)
  assert.equal(response.status,'failed')
  assert.equal(response.version,2)
  assert.doesNotMatch(JSON.stringify(response),/private host detail/)
  assert.equal(service.read().slots.length,0)
})
