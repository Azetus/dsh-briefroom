import assert from 'node:assert/strict'
import test from 'node:test'
import { EventPlanner } from '../src/host/event-plan.ts'
import { LibraryService } from '../src/host/library.ts'
import { defaults } from '../src/settings.ts'
import { containsScope, sameTopic, scopeLabels } from '../src/topics.ts'
import { issues } from './fixtures.ts'

test('采编只替换内置标签，保留同名自定义输入和跨类别标签',()=>{
  assert.deepEqual(scopeLabels(['游戏','Games','国际','游戏业'],'topics','ja'),['ゲーム','Games','国际','游戏业'])
  const regions=['国内','国际','游戏','Scandinavia']
  assert.deepEqual(scopeLabels(regions,'regions','ja'),regions)
  assert.deepEqual(scopeLabels(regions,'regions','en'),regions)
})

test('内置题材跨八种界面语言匹配，自定义标签仍需按原文匹配',()=>{
  const tags=['科学','science','wissenschaft','ciencia','sciences','наука','ciência']
  for(const left of tags) for(const right of tags) assert(sameTopic(left,right))
  assert(sameTopic('テクノロジー','technology'))
  assert(sameTopic('film & tv','映画・テレビ'))
  assert(!sameTopic('technology policy','科技'))
  assert(!sameTopic('international','国际'))
  assert(sameTopic('c++','c++'))
  assert(containsScope('c++26','c++','topics'))
  assert(!containsScope('c++26','c.*','topics'))
})

test('内置题材中拉丁与西里尔文字短标签不能匹配更长的词，中文和日文可以连续书写',()=>{
  assert(!containsScope('transport','体育','topics'))
  assert(!containsScope('транспорт','体育','topics'))
  assert(containsScope('«спорт»','体育','topics'))
  assert(containsScope('新ゲーム発売','游戏','topics'))
  assert(containsScope('国内科技公司','technology','topics'))
})

test('严格范围内地域按自定义原文匹配，题材仍识别不同语言的预设',()=>{
  const fields={...defaults,scope:'only' as const,topics:['科技'],regions:['国际']}
  const plan=(name:string,topic:string)=>new EventPlanner().choose({version:1,events:[{
    id:'e',name,aliases:[],checks:[],
    follows:[{id:'f',status:'active',condition:'On launch',priority:'normal',nextAt:0,createdAt:0,unchangedCount:0}],
    stories:[{storyId:'s',issueId:'i',title:'Product',publishedAt:0,topic}],
  }]},'run',undefined,fields,1)
  assert.equal(plan('国际发布会','Tecnología').checks.length,1)
  assert.equal(plan('International launch','Tecnología').checks.length,0)
  assert.equal(plan('Domestic launch','Technology').checks.length,0)
  assert.equal(plan('国际发布会','Science').checks.length,0)
})

test('严格范围下收藏线索按完整题材选择，排除项仍优先且不改写报道',()=>{
  const story={...issues[0].stories[0],eventId:'e',topic:'Technology',title:'Original title'}
  const issue={...issues[0],stories:[story],publishedAt:1,runId:'r',sessionId:'s'}
  const prefs={version:0,enabled:true,followSaved:true,excluded:[] as string[],clearedAt:0,later:[],
    saved:[{storyId:story.id,at:1}]}
  const service=new LibraryService({
    global:{get:()=>prefs,async set(){}},
    table:()=>({get:()=>undefined,async put(){}}),async close(){},
  },()=>[issue],()=>2)
  const fields={...defaults,scope:'only' as const,topics:['科技']}
  assert.match(service.hints(fields),/Original title/)
  assert.equal(service.hints({...fields,topics:['tech']}),'')
  prefs.excluded.push('Технологии')
  assert.equal(service.hints(fields),'')
  assert.equal(story.topic,'Technology')
})
