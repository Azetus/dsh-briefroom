import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isMaxSubagents, type SettingsDocument, type SettingsSlot } from '../src/settings.ts'
import { registerSettingsHttp } from '../src/host/http.ts'
import { SettingsService, openSettings, settingsCatalog } from '../src/host/settings.ts'

const morning: SettingsSlot = {
  id:'morning', name:'晨报', time:'09:00', timeZone:'Asia/Shanghai', days:[1,2,3,4,5],
  overrides:{team:false, topics:['游戏'], model:null, effort:null},
}

function fixture(initial: SettingsDocument = {version:0, global:{}, slots:[]}) {
  let value = structuredClone(initial)
  let rejectWrite = false
  const domain = {
    global: {
      get() { return value },
      async set(next: SettingsDocument) {
        await Promise.resolve()
        if (rejectWrite) throw new Error('storage failure')
        value = next
      },
    },
    async close() {},
  }
  return { domain, settings: new SettingsService(domain), fail: (fail: boolean) => { rejectWrite = fail } }
}

test('设置和旧刊使用独立存储，字段缺省时保留另一部分，重开读回空值与显式关闭', async () => {
  const {domain} = fixture()
  const ctx = {
    get: (name: string) => {
      assert.equal(name, 'storageDomain')
      return {
        async open(spec: {name: string; global: {schema:{parse(value: unknown): unknown}}}) {
          assert.equal(spec.name, 'briefroom_settings')
          assert.deepEqual(spec.global.schema.parse(domain.global.get()), domain.global.get())
          return domain
        },
      }
    },
  } as unknown as Context
  const settings = await openSettings(ctx)
  await settings.update({version:0, slots:[morning]})
  const global = {team:true, instructions:'不要剧透', regions:[], persona:{preset:'custom',text:''}}
  const saved = await settings.update({version:1, global})
  saved.slots[0].overrides.team = true
  settings.read().global.instructions = 'mutated'
  await settings.close()
  const reopened = await openSettings(ctx)
  assert.deepEqual(reopened.read(), {version:2, global, slots:[morning]})
  await reopened.update({version:2, slots:[{...morning, overrides:{}}]})
  assert.deepEqual(reopened.read().global, global)
  assert.deepEqual(reopened.read().slots[0].overrides, {})
})

test('每期人数可超过原生并发与新闻条数，设置存储和草稿使用相同的有效范围',async()=>{
  const {settings,domain}=fixture()
  for (const maxSubagents of [false,true,'2','',-1,0.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1]) {
    assert.equal(isMaxSubagents(maxSubagents),false)
    await assert.rejects(settings.update({version:0,global:{maxSubagents}}),{status:400})
    await assert.rejects(settings.update({version:0,slots:[{...morning,overrides:{maxSubagents}}]}),{status:400})
  }
  assert.equal(settings.version,0)
  for (const maxSubagents of [4,0,null,21,Number.MAX_SAFE_INTEGER]) {
    assert.equal(isMaxSubagents(maxSubagents),true)
    const saved=await settings.update({version:settings.version,global:{maxSubagents}})
    assert.deepEqual(saved.global,{maxSubagents})
    assert.deepEqual(new SettingsService(domain).read(),saved)
  }
})

test('全局与时段拒绝改写内置文风，自定义原文与未启用草稿重启后分别保留', async()=>{
  const {domain,settings}=fixture()
  const text='  原样\n日本語 / Данные  '
  for(const persona of [{preset:'analysis',text},{preset:'custom',text,customText:'另一份草稿'}]){
    await assert.rejects(settings.update({version:0,global:{persona}}),{status:400})
    await assert.rejects(settings.update({version:0,slots:[{...morning,overrides:{persona}}]}),{status:400})
  }
  assert.equal(settings.version,0)
  const global={persona:{preset:'analysis',text:'',customText:text}}
  const slots=[{...morning,overrides:{persona:{preset:'custom',text}}}]
  const result=await settings.update({version:0,global,slots})
  assert.deepEqual(result,{version:1,global,slots})
  assert.deepEqual(domain.global.get(),result)
  assert.deepEqual(new SettingsService(domain).read(),result)
})

test('设置写入排队时取消不会消耗版本或破坏已保存的值', async () => {
  const {settings} = fixture()
  const controller = new AbortController()
  const first = settings.update({version:0,global:{team:false}})
  const second = settings.update({version:1,global:{team:true}},controller.signal)
  controller.abort()
  await Promise.all([first, assert.rejects(second, {name:'AbortError'})])
  assert.deepEqual(settings.read(), {version:1,global:{team:false},slots:[]})
})

test('并发写只接受一次相同版本，失败写入不占用下一版本也不阻塞重试', async () => {
  const {settings, fail} = fixture()
  const first = settings.update({version:0,global:{team:false}})
  const second = settings.update({version:0,global:{language:'繁体中文'}})
  await Promise.all([first, assert.rejects(second, {status:409})])
  assert.deepEqual(settings.read(), {version:1, global:{team:false},slots:[]})
  fail(true)
  await assert.rejects(settings.update({version:1,global:{}}),/storage failure/)
  assert.equal(settings.version,1)
  fail(false)
  assert.equal((await settings.update({version:1,global:{}})).version,2)
})

test('设置校验覆盖继承后的篇幅、时区、重复标识、文本限长与未知字段', async () => {
  const {settings} = fixture()
  const long = '字'.repeat(4001)
  const invalid = [
    {}, {unexpected:true}, {global:{team:'yes'}}, {global:{instructions:long}},
    {global:{model:{provider:'a',model:'b',apiKey:'x'}}},
    {global:{persona:{preset:'custom',text:long}}}, {global:{regions:['区域',' 区域 ']}},
    {global:{minStories:7}}, {global:{maxStories:21}},
    {slots:[morning,morning]}, {slots:[{...morning,timeZone:'unknown/location'}]},
    {slots:[{...morning,timeZone:'+08:00'}]},
    {slots:[{...morning,days:[1,1]}]}, {slots:[{...morning,time:'24:00'}]},
    {slots:[{...morning,overrides:{maxStories:2}}]},
    {slots:[{...morning,schedule:{id:'forged',workspaceId:'room',enabled:true}}]},
  ]
  for (const update of invalid) await assert.rejects(settings.update({version:0,...update}), {status:400})
  assert.equal(settings.version,0)
  await settings.update({version:0,slots:[{...morning,overrides:{minStories:5}}]})
  await assert.rejects(settings.update({version:1,global:{maxStories:4}}),/晨报/)
  assert.equal(settings.version,1)
})

test('页面不能伪造、删除或修改 DSH 定时任务，已关联时段仍能编辑选题', async () => {
  const slot = {...morning, schedule:{id:'task',workspaceId:'room',enabled:true,nextAt:'2026-12-28T01:00:00Z'}}
  const {settings} = fixture({version:7,global:{},slots:[slot]})
  for (const slots of [[],[morning],[{...slot,time:'10:30'}],[{...slot,schedule:{...slot.schedule,enabled:false}}]]) {
    await assert.rejects(settings.update({version:7,slots}), {status:400})
  }
  const result = await settings.update({version:7,slots:[{...slot,overrides:{topics:['科技']}}]})
  assert.deepEqual(result.slots[0].schedule,slot.schedule)
})

test('从宿主模型目录和当前选择投影公开字段，单个服务异常不影响其他模型和设置', async () => {
  const host = {
    agentDefaultModel: { currentSelection: () => ({provider:'ok',model:'flash',reasoningEffort:'high',secret:'hidden'}) },
    llm: {
      listProviders: () => [{id:'broken'},{id:'ok'}],
      async listModels(provider: string) {
        if (provider === 'broken') throw new Error('hidden credentials')
        return [{id:'bad'}, {id:'flash',name:'Flash',key:'hidden'}, {id:'simple',name:'Simple'}]
      },
      async resolveModelInfo(_provider: string, model: string) {
        if (model === 'bad') throw new Error('stale')
        return model === 'simple' ? {} : {reasoning:{efforts:[{id:'off'},{id:'high'}],defaultEffort:'high'}}
      },
    },
  }
  const catalog = await settingsCatalog({get:(k: keyof typeof host)=>host[k]} as unknown as Context)
  assert.deepEqual(catalog.current, {provider:'ok',model:'flash',effort:'high'})
  assert.deepEqual(catalog.models, [
    {provider:'ok',model:'flash',name:'Flash',efforts:['off','high'],defaultEffort:'high'},
    {provider:'ok',model:'simple',name:'Simple',efforts:[]},
  ])
  assert.ok(catalog.timeZone)
  const offline = await settingsCatalog({get:()=>undefined} as unknown as Context)
  assert.deepEqual(offline.models, [])
  assert.equal(offline.current, undefined)
})

test('Web 设置接口要求所有者与同源请求，支持版本轮询和冲突提示', async () => {
  let handler!: (req: IncomingMessage,res: ServerResponse,peer:{principal:{kind:string}}) => Promise<void>
  let catalogReads = 0
  const ctx = {
    effect: (use: ()=>void) => use(),
    get: () => { catalogReads++ },
    webServer:{ register(route:{path:string;auth:string;handler:typeof handler}) {
      assert.equal(route.path,'/briefroom/settings')
      assert.equal(route.auth,'required')
      handler = route.handler
    } },
  } as unknown as Context
  const {settings} = fixture()
  registerSettingsHttp(ctx, settings)
  async function request(url = '', body?: object, kind='owner', site='same-origin') {
    const req = Object.assign(Readable.from([JSON.stringify(body ?? {})]), {
      headers:{'x-briefroom':'1','content-type':'application/json; charset=utf-8','sec-fetch-site':site},
      method:body ? 'POST':'GET',url:'/briefroom/settings'+url,
    })
    let status = 0, data
    const res = {
      writeHead(code:number) { status = code },
      end(raw?: string) { if (raw) data = JSON.parse(raw) },
    }
    await handler(req as unknown as IncomingMessage,res as unknown as ServerResponse,{principal:{kind}})
    return {status,data}
  }
  const update = {version:0,global:{language:'中文'}}
  assert.equal((await request('',update,'guest')).status,403)
  assert.equal((await request('',update,'owner','cross-site')).status,403)
  assert.equal((await request('?since=0')).status,204)
  assert.equal(catalogReads,0)
  assert.equal((await request('',{global:{}})).status,400)
  const saved = await request('',update)
  assert.equal(saved.status,200)
  assert.deepEqual(saved,await request('?since=0'))
  assert.equal((await request('?since=1')).status,204)
  assert.equal((await request('',update)).status,409)
  registerSettingsHttp(ctx)
  assert.equal((await request('',update)).status,503)
})
