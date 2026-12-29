import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import { registerEditor } from '../src/host/editor.ts'
import type { Newsroom } from '../src/host/newsroom.ts'
import { registerSettingsTool } from '../src/host/settings-tool.ts'
import type { SettingsService } from '../src/host/settings.ts'
import { registerMemory } from '../src/host/memory.ts'
import { registerPersonalization } from '../src/host/personalization.ts'
import type { LibraryService } from '../src/host/library.ts'
import { registerResearch } from '../src/host/source-query.ts'
import { registerSourceManagement } from '../src/host/source-management.ts'
import type { SourceStore } from '../src/host/source-store.ts'
import { registerTracking } from '../src/host/tracking.ts'
import type { EventService } from '../src/host/events.ts'
import { receipt } from '../src/host/receipt.ts'

interface Schema {
  description?:string
  properties?:Record<string,Schema>
  items?:Schema
  anyOf?:Schema[]
  oneOf?:Schema[]
  allOf?:Schema[]
}
interface Tool {
  name:string
  parameters:Schema
  output:{render:(args:unknown,value:unknown)=>{type:string;text:string}[]}
}
function registered() {
  const tools=new Map<string,Tool>()
  const registry={register(tool:Tool){tools.set(tool.name,tool)}}
  const ctx={get:()=>registry,tools:registry,inject(){},on(){}} as unknown as Context
  const room={} as Newsroom
  registerEditor(ctx,room)
  registerSettingsTool(ctx,{} as SettingsService,room)
  registerMemory(ctx,{} as LibraryService,room)
  registerPersonalization(ctx,room)
  registerResearch(ctx,room)
  registerSourceManagement(ctx,{} as SourceStore,room,()=>assert.fail())
  registerTracking(ctx,{} as EventService,room)
  return tools
}

test('注册后的所有工具参数、数组元素、嵌套字段均提供英文说明',()=>{
  const missing:string[]=[]
  function inspect(schema:Schema,path:string,needDescription=true) {
    if(needDescription && !/[a-z]/i.test(schema.description ?? '')) missing.push(path)
    for(const [key,item] of Object.entries(schema.properties ?? {})) {
      assert.notEqual(key,'id',path+' needs an object-specific ID')
      inspect(item,path+'.'+key)
    }
    if(schema.items) inspect(schema.items,path+'[]')
    for(const branch of schema.anyOf ?? schema.oneOf ?? schema.allOf ?? []) inspect(branch,path,false)
  }
  const tools=registered()
  const doc=readFileSync(new URL('../docs/TOOLS.md',import.meta.url),'utf8')
  const documented=Array.from(doc.matchAll(/^## `(briefroom_\w+)`\r?$/gm),m=>m[1])
  assert.equal(tools.size,10)
  assert.deepEqual([...tools.keys()].sort(),documented.sort())
  for(const [name,tool] of tools) inspect(tool.parameters,name,false)
  assert.deepEqual(missing,[])
})

test('同一条路径只解释一次，区分同名字段、嵌套证据、异构行和空值',()=>{
  const data={title:'Story',groups:[[{title:'Source',published:null},{title:'Notice',published:101}]],empty:[],trusted:false}
  const text=receipt(data,{title:'Headline',groups:'Sources by claim','groups[][].title':'Page title',
    published:'Time in ms',empty:'Other leads',trusted:'Confirmed'})
  assert.equal(text.match(/groups\[\]\[\]\.title /g)?.length,1)
  assert.match(text,/groups\[\]\[\]\.title \(string\): Page title/)
  assert.match(text,/published \(null\|number\)/)
  assert.match(text,/empty \(array\)/)
  assert.deepEqual(JSON.parse(text.split('\n').at(-1)!),data)
  assert.throws(()=>receipt(data,{title:'Headline'}),/groups/)
})

test('设置回执区分拒绝、版本冲突、时段和模型的同名属性，读者原文只在数据中',()=>{
  const {render}=registered().get('briefroom_settings')!.output
  const fields={instructions:'reader\ntext',persona:{preset:'custom',text:'original style'},topics:['popular topics']}
  const slot={slotId:'s',name:'morning',lastAt:null}
  const value={ok:false,status:'conflict',version:4,slot:{...slot,topics:fields.topics},
    catalog:{models:[{name:'model-name',provider:'p',model:'m',efforts:[]}]},
    fields,effective:{...fields,model:null}}
  const [{text}]=render({},value)
  assert.match(text,/slot\.name .*Slot display/)
  assert.match(text,/catalog\.models\[\]\.name .*Model display/)
  assert.equal(text.match(/reader\\ntext/g)?.length,1)
  for(const raw of ['original style','popular topics']) assert.equal(text.split(raw).length,2)
  const {fields:_,...rest}=value
  assert.deepEqual(JSON.parse(text.split('\n').at(-1)!),{...rest,slot,explicitFields:Object.keys(fields)})
  assert.deepEqual(value.fields,fields)
  const error=render({},{ok:false,status:'failed',version:1,message:'Read again'})[0].text
  assert.match(error,/failed.*version 1.*Read again/)
  assert.doesNotMatch(error,/\{/)
})
