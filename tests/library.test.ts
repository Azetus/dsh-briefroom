import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import { LibraryService, memoryActionSchema, openLibrary } from '../src/host/library.ts'
import { memoryRecord } from '../src/host/interests.ts'
import { legacyReader, progressOf, resumeLibrary } from '../src/library.ts'
import { expand, move, restore, step } from '../src/client/reader.ts'
import { defaults } from '../src/settings.ts'
import type { Published } from '../src/shared.ts'
import { issues } from './fixtures.ts'

function issue(id:string,topics:string[]):Published {
  return {...issues[0],id,runId:id,sessionId:'s'+id,publishedAt:Date.UTC(2026,11,26),
    stories:topics.map((topic,n)=>({...issues[0].stories[0],topic,id:id+'-'+n,eventId:id+'-event-'+n,
      title:'真实报道 '+topic+' '+n,correction:'更新 '+n}))}
}
function fixture(count=2,existing=true) {
  const days=Array.from({length:count},(_,i)=>issue(String(i),['航天','航天','电影','游戏']))
  const spec={initial:null as unknown}
  const progress=new Map<string,unknown>()
  const signals=new Map<string,unknown>()
  const clock={at:Date.UTC(2026,11,27)}
  const stats={read:0,write:0}
  // Persist through JSON to catch accidental references and non-wire-safe fields.
  const copy=(value:unknown)=>JSON.parse(JSON.stringify(value))
  let prefs:unknown
  const domain={
    global:{get:()=>prefs,async set(value:unknown){prefs=copy(value)}},
    table(name:string){
      const inference=name==='interests'
      const data=inference?signals:progress
      return {
        get(key:string){ if(inference)stats.read++; return data.get(key) },
        async put(key:string,value:unknown){ if(inference)stats.write++; data.set(key,copy(value)) },
      }
    },
    async close(){},
  }
  const ctx={get:()=>({async open(schema:{global:{initial:unknown}}){
    spec.initial=schema.global.initial
    // Exercise the original off/off profile in the historical behavior tests.
    prefs??=existing?{...copy(spec.initial),enabled:false,followSaved:false}:copy(spec.initial)
    return domain
  }})} as unknown as Context
  const create=()=>new LibraryService(domain as ConstructorParameters<typeof LibraryService>[0],()=>days,()=>clock.at)
  return {days,clock,stats,create,signals,async open(){
    await (await openLibrary(ctx,()=>days)).close()
    return create()
  }}
}
const enable=(service:LibraryService)=>service.memory({action:'update',enabled:true,version:0})

test('个性化存储暂时不可读时，问答和采编按未启用处理',()=>{
  const library=new LibraryService({
    global:{get(){throw new Error('unavailable')},async set(){}},
    table:()=>({get:()=>undefined,async put(){}}),async close(){},
  },()=>[])
  assert.equal(library.ticket(),undefined)
})

test('旧依据保留修正与未知来源，首写升级，过期或失去报道的依据不再出现',async()=>{
  const {open,signals,days,clock,create}=fixture(2,false)
  const library=await open()
  const old=[
    {storyId:'0-0',kind:'question',topic:'遥感',corrected:true,at:clock.at},
    {storyId:'0-1',kind:'more',topic:'航天',corrected:false,at:clock.at},
    {storyId:'1-1',kind:'more',topic:'航天',corrected:false,at:clock.at},
  ]
  signals.set('recent',memoryRecord.parse(old))
  assert.equal(library.snapshot().interests[0].reasons[0].origin,'unknown')
  assert.match(library.hints(defaults),/遥感/)
  assert.doesNotMatch(library.hints(defaults),/航天/)
  assert.deepEqual(signals.get('recent'),old)
  await library.answered(0,'0-2',{origin:'edited',exchangeId:'q',observation:'演员选择'})
  assert(!Array.isArray(memoryRecord.parse(signals.get('recent'))))
  days.shift()
  assert.deepEqual(create().snapshot().interests.map(i=>i.topic),['航天'])
  clock.at+=30*86400000
  assert.deepEqual(create().snapshot().interests,[])
})

test('关闭与清空阻断旧问答、旧版点击和延迟的收藏学习',async()=>{
  const {open}=fixture(2,false)
  const library=await open()
  const note={origin:'manual' as const,exchangeId:'x',observation:'运载成本'}
  await library.memory({action:'update',enabled:false,version:0})
  await library.action({action:'save',storyId:'0-2',version:1,value:true})
  await library.memory({action:'update',enabled:true,version:1})
  await library.action({action:'signal',kind:'question',storyIds:['0-0'],version:2})
  await library.action({action:'save',storyId:'1-1',version:1,value:true})
  await library.answered(0,'0-0',note)
  assert.deepEqual(library.snapshot().interests,[])
  assert.equal(library.hints(defaults),'')
  await library.answered(2,'0-0',note)
  await library.memory({action:'clear',version:2})
  await library.answered(2,'0-0',note)
  assert.deepEqual(library.snapshot().interests,[])
  assert.equal(library.snapshot().saved.length,2)
})

test('首次启用记忆和收藏后续，保留旧配置以及明确关闭的选择',async()=>{
  const fresh=fixture(2,false)
  const host=await fresh.open()
  assert.deepEqual([host.snapshot().enabled,host.snapshot().followSaved],[true,true])
  await host.memory({action:'update',enabled:false,followSaved:false,version:0})
  await host.close()
  const reopened=await fresh.open()
  assert.deepEqual([reopened.snapshot().enabled,reopened.snapshot().followSaved],[false,false])
  const old=await fixture().open()
  assert.deepEqual([old.snapshot().enabled,old.snapshot().followSaved],[false,false])
})

test('旧正式刊收藏和阅读游标只导入一次，不接收演示刊、草稿、选择或其他私有内容',async()=>{
  const {days,open,create}=fixture()
  const service=await open()
  const old=step(expand(restore(null,days),0),1,days)
  const state=legacyReader({...old,saved:['0-0','0-0','far-side'],selected:['0-0'],draft:'未发出的私人问题'})
  assert(!('draft' in state) && !('selected' in state))
  const request={action:'import',device:'pc',...state}
  const [data]=await Promise.all([service.action(request),service.action(request)])
  assert.deepEqual(data.saved,['0-0'])
  assert.equal(data.current,'0')
  assert.deepEqual(data.progress,[progressOf(old)])
  await service.action({action:'save',value:false,storyId:'0-0'})
  await service.action({action:'later',value:true,storyId:'0-1'})
  await service.action({action:'progress',progress:progressOf(step(old,1,days))})
  await service.close()
  const restarted=create()
  const result=await restarted.action(request)
  assert.deepEqual(result.saved,[])
  assert.deepEqual(result.later,['0-1'])
  const restored=resumeLibrary(restore(null,days),result,days,true)
  assert.equal(restored.place.index,2)
  assert.equal(restored.threads['0'][1].kind,'more')
  assert.deepEqual(restored.threads['0'].slice(-2).map(t=>t.kind),['next','next'])
  assert.equal(days[0].stories[1].correction,'更新 1')
  await assert.rejects(restarted.action({...request,draft:'隐私'}),{status:400})
  await assert.rejects(restarted.action({action:'save',value:true,storyId:'far-side'}),{status:400})
})

test('Host 同步不覆盖当前草稿、已选标签或主动切到的历史期次',async()=>{
  const {open,days}=fixture()
  const host=await open()
  const local=restore(null,days)
  const other=move(local,{issueId:'1',view:'overview',index:1},'jump',days)
  const data=await host.action({action:'progress',progress:progressOf(other)})
  assert.deepEqual(resumeLibrary(local,data,days,true).place,other.place)
  assert.deepEqual(resumeLibrary(local,data,days,false).place,local.place)
  const drafted=resumeLibrary({...local,draft:'保留',selected:['0-1']},data,days,true)
  assert.equal(drafted.draft,'保留')
  assert.deepEqual(drafted.selected,['0-1'])
  assert.deepEqual(drafted.place,local.place)
  await assert.rejects(host.action({action:'progress',progress:{...progressOf(other),thread:[]}}),{status:400})
  const stale={...progressOf(other),place:{...other.place,index:200}}
  await assert.rejects(host.action({action:'progress',progress:stale}),{status:400})
})

test('旧标签切速览保留已读对话和追问位置，恢复后不重新学习已清空的展开',async()=>{
  const {open,days,create}=fixture()
  const host=await open()
  await enable(host)
  const start=restore(null,days)
  const first=step(expand(start,0),1,days)
  const stale=move(start,{...start.place,view:'overview'},'jump',days)
  await host.action({action:'progress',progress:progressOf(first),version:1})
  assert.equal(host.snapshot().interests[0].reasons[0].kind,'more')
  await host.memory({action:'clear',version:1})
  const result=await host.action({action:'progress',progress:progressOf(stale),version:2})
  assert.deepEqual(result.progress[0].place,stale.place)
  assert.deepEqual(result.progress[0].thread,first.threads['0'])
  const restarted=create()
  const restored=resumeLibrary(start,restarted.snapshot(),days,true)
  assert.deepEqual(restored.place,stale.place)
  assert.deepEqual(restored.threads['0'],first.threads['0'])
  const replay=await restarted.action({action:'progress',progress:progressOf(first),version:2})
  assert.deepEqual(replay.interests,[])
})

test('不同设备的展开按新增顺序合并，跳转与下一条不重复，迁移不抢当前游标',async()=>{
  const {open,days}=fixture()
  const host=await open()
  await enable(host)
  const start=restore(null,days)
  const first=step(expand(start,0),1,days)
  const finish=move(start,{...start.place,view:'finish',index:3},'jump',days)
  const second=expand(finish,1)
  await host.action({action:'import',device:'a',...legacyReader(first)})
  const request={action:'progress',progress:progressOf(second),version:1}
  const data=await host.action(request)
  const merged=[...first.threads['0'],...second.threads['0'].slice(2)]
  assert.deepEqual(data.progress[0],{...progressOf(second),thread:merged})
  assert.deepEqual(data.interests[0].reasons.map(r=>r.storyId),['0-1'])
  const other=expand(move(start,{...start.place,index:2},'jump',days),2)
  const imported=await host.action({action:'import',device:'b',...legacyReader(other)})
  assert.deepEqual(imported.progress[0],{...progressOf(second),thread:[...merged,{kind:'more',index:2}]})
  assert.deepEqual(imported.interests,data.interests)
  assert.deepEqual(await host.action(request),imported)
  const restored=resumeLibrary(start,imported,days,true)
  assert.deepEqual(progressOf(restored),imported.progress[0])
})

test('关闭时保存进度、收藏和稍后读，绝不查阅、写入或注入推断信号',async()=>{
  const {open,stats,days}=fixture()
  const host=await open()
  const expanded=expand(restore(null,days),0)
  await host.action({action:'progress',version:0,progress:progressOf(expanded)})
  await host.action({action:'signal',version:0,kind:'question',storyIds:['0-1']})
  await host.action({action:'save',storyId:'0-3',value:true})
  await host.action({action:'later',storyId:'1-2',value:true})
  assert.equal(host.hints(defaults),'')
  assert.deepEqual(stats,{read:0,write:0})
  assert.deepEqual((await host.memory({action:'update',followSaved:true,version:0})).interests,[])
  assert.deepEqual(stats,{read:0,write:0})
  await host.memory({action:'update',enabled:true,version:1})
  assert.deepEqual(host.snapshot().interests,[])
  await host.action({action:'signal',version:2,kind:'question',storyIds:['1-0','1-1']})
  assert.equal(host.hints(defaults),'')
  await host.answered(2,'1-0',{exchangeId:'x',origin:'manual',observation:'轨道高度'})
  assert.equal(host.snapshot().interests.length,1)
  const before={...stats}
  const off=await host.memory({action:'update',enabled:false,version:2})
  await host.action({action:'signal',version:2,kind:'question',storyIds:['1-3']})
  assert.deepEqual(off.interests,[])
  assert.deepEqual(host.snapshot().later,['1-2'])
  assert.deepEqual(host.snapshot().saved,['0-3'])
  assert.equal(host.hints(defaults),'')
  assert.deepEqual(stats,before)
  await host.memory({action:'clear',version:3})
  await host.memory({action:'update',enabled:true,version:4})
  assert.deepEqual(host.snapshot().saved,['0-3'])
  assert.equal(host.hints(defaults),'')
})

test('单篇只观察，重复操作和过时回执不累加，支持查看依据、修正、撤销、排除与过期',async()=>{
  const {open,clock,days}=fixture()
  const host=await open()
  await enable(host)
  const expanded=expand(restore(null,days),0)
  const read={action:'progress',version:1,progress:progressOf(expanded)}
  await host.action(read)
  await host.action(read)
  const note={exchangeId:'one',origin:'manual' as const,observation:'卫星分辨率'}
  await host.answered(1,'0-0',note)
  await host.answered(1,'0-0',note)
  const weak=host.snapshot().interests[0]
  assert.equal(weak.stage,'observation')
  assert.deepEqual(weak.reasons.map(r=>r.kind),['question','more'])
  assert.equal(host.hints(defaults),'')
  await host.answered(1,'0-1',{...note,exchangeId:'two'})
  assert.equal(host.hints(defaults),'')
  await host.memory({action:'correct',version:1,topic:'航天',replacement:'遥感'})
  assert.match(host.hints(defaults),/遥感/)
  assert.doesNotMatch(host.hints(defaults),/航天/)
  await host.memory({action:'exclude',version:2,topic:'遥感'})
  assert.equal(host.hints(defaults),'')
  await host.memory({action:'restore',version:3,topic:'遥感'})
  assert.match(host.hints(defaults),/遥感/)
  await host.memory({action:'forget',version:4,topic:'遥感'})
  await host.action({action:'signal',kind:'question',version:1,storyIds:['0-0','0-1']})
  assert.equal(host.hints(defaults),'')
  await host.answered(5,'0-0',{...note,exchangeId:'new'})
  assert.equal(host.hints(defaults),'')
  assert.equal(host.snapshot().interests[0].topic,'航天')
  clock.at+=30*86400000
  assert.equal(host.hints(defaults),'')
  assert.deepEqual(host.snapshot().interests,[])
})

test('收藏只在两个开关均开启时提供近期次级线索，跳过无主事件、主动追踪、重复、过期和排除项',async()=>{
  const {open,days,clock}=fixture()
  const host=await open()
  days[0].stories[1].eventId=days[0].stories[0].eventId
  delete days[0].stories[2].eventId
  await enable(host)
  for(const storyId of ['0-0','0-1','0-2','0-3'])await host.action({action:'save',storyId,value:true,version:1})
  assert.equal(host.hints(defaults),'')
  await host.memory({action:'update',version:1,followSaved:true})
  const hints=host.hints(defaults,['0-event-3'])
  assert.match(hints,/after explicit follows/)
  assert.match(hints,/0-event-0/)
  assert.doesNotMatch(hints,/0-event-3|电影/)
  assert.equal((hints.match(/0-event-0/g) ?? []).length,1)
  assert.equal(host.hints({...defaults,scope:'only',topics:['电影']}),'')
  await host.memory({action:'exclude',version:2,topic:'航天'})
  assert.doesNotMatch(host.hints(defaults),/航天/)
  assert.match(host.hints(defaults),/游戏/)
  clock.at+=14*86400000
  assert.equal(host.hints(defaults),'')
  assert.equal(host.snapshot().saved.length,4)
  const cleared=await host.memory({action:'clear',version:3})
  assert.deepEqual(cleared.excluded,['航天'])
})

test('迁移旧收藏仅用于展示，不补学历史阅读',async()=>{
  const {open,days,clock}=fixture()
  const host=await open()
  days[0].publishedAt=clock.at-90*86400000
  await host.action({action:'import',device:'old',saved:['0-1','1-0'],progress:[],current:'1'})
  await host.memory({action:'update',version:0,enabled:true,followSaved:true})
  const hint=host.hints(defaults)
  assert.doesNotMatch(hint,/0-event-1/)
  assert.doesNotMatch(hint,/1-event-0/)
  assert.equal(host.snapshot().saved.length,2)
})

test('并发设置按版本串行，重验本轮授权，schema 可注册，回执无损转 JSON',async()=>{
  const {open}=fixture()
  const host=await open()
  const schema=z.toJSONSchema(memoryActionSchema.safeExtend({quote:z.string().optional()}),{target:'draft-7',io:'input'})
  assert.equal(schema.type,'object')
  const [enabled]=await Promise.all([enable(host),assert.rejects(enable(host),{status:409})])
  assert.deepEqual(JSON.parse(JSON.stringify(enabled)),enabled)
  await assert.rejects(host.memory({action:'get'},undefined,()=>{throw new Error('已失效')}),/已失效/)
  await assert.rejects(host.memory({action:'clear',version:1},AbortSignal.abort()),{name:'AbortError'})
  for(const input of [
    {action:'update',version:1},{action:'exclude',version:1},{action:'correct',topic:'经济',version:1},
    {action:'clear',version:1,enabled:true},{action:'progress',version:1},{action:'get',topic:'游戏'},
  ])await assert.rejects(host.memory(input),{status:400})
  assert.equal(host.snapshot().version,1)
})

test('大批历史与收藏仅注入两件线索和四项推断，不携带用户问答及报道正文',async()=>{
  const {open,days}=fixture(1000)
  const host=await open()
  for(const item of days) item.stories[0].topic=item.stories[1].topic='专题'+item.id
  await host.memory({action:'update',version:0,enabled:true,followSaved:true})
  for(let i=0;i<10;i++) {
    await host.action({action:'save',storyId:i+'-3',value:true,version:i+1})
    await host.answered(i+1,i+'-0',{origin:'manual',exchangeId:String(i)})
    await host.memory({action:'correct',topic:'专题'+i,replacement:'专题'+i,version:i+1})
  }
  const hint=host.hints(defaults)
  assert.equal((hint.match(/专题/g) ?? []).length,4)
  assert.equal((hint.match(/eventId/g) ?? []).length,2)
  assert(!hint.includes(days[0].stories[0].intro))
  assert(hint.length<600)
})
test('长期兴趣跨过原始窗口只保留精简说明，用户仍可排除、修正和忘记',async()=>{
  const {open,clock,signals}=fixture(2,false)
  const host=await open()
  const at=clock.at
  signals.set('recent',memoryRecord.parse({
    signals:[{id:'a',at,storyId:'0-0',issueId:'0',topic:'航天',kind:'question',observation:'载荷成本',
      corrected:false,origin:'manual',exchangeId:'private'}],
    items:[{id:'a1',version:1,stage:'long',topic:'发射成本',refs:['a'],against:[]}],
  }))
  clock.at+=31*86400000
  const i=host.snapshot().interests[0]
  assert.deepEqual([i.stage,i.lastSupportedAt,i.summary,i.reasons],['long',at,'载荷成本',[]])
  assert(!JSON.stringify(i).includes('private'))
  await host.memory({action:'exclude',version:0,topic:'航天'})
  assert.equal(host.hints(defaults),'')
  await host.memory({action:'restore',version:1,topic:'航天'})
  assert.match(host.hints(defaults),/发射成本/)
  clock.at+=180*86400000
  assert.deepEqual(host.snapshot().interests,[])
  clock.at=at+32*86400000
  const fixed=await host.memory({action:'correct',version:2,topic:'发射成本',replacement:'运载成本'})
  assert(fixed.interests[0].corrected)
  assert.equal(fixed.interests[0].stage,'long')
  await host.memory({action:'forget',version:3,topic:'运载成本'})
  assert.deepEqual(host.snapshot().interests,[])
  assert.deepEqual(signals.get('recent'),{items:[],signals:[]})
})

test('P2 迁移不把旧记录变成长期兴趣或激活弱推断，不回放问答',async()=>{
  const {open,clock,signals}=fixture(2,false)
  const host=await open()
  const at=clock.at-10*86400000
  const prior={signals:['0','1'].map(i=>({id:i,at,issueId:i,storyId:i+'-0',topic:'科技',kind:'question',
    observation:'本地推理',origin:'manual',corrected:i==='1'})),
    items:['0','1'].map(id=>({id,version:1,topic:id==='0'?'推理':'用户修正',refs:[id],against:[]}))}
  signals.set('recent',memoryRecord.parse(prior))
  const items=host.snapshot().interests
  assert.deepEqual(items.map(i=>[i.stage,i.eligible]),[['observation',false],['short',true]])
  assert.deepEqual(signals.get('recent'),prior)
  await host.answered(0,'1-1',{exchangeId:'new',origin:'unknown'})
  assert.deepEqual(host.snapshot().interests.filter(i=>i.topic!=='航天'),items)
  clock.at+=21*86400000
  assert(!host.hints(defaults))
})

test('纠正后的兴趣压缩旧依据也保留用户对原题材和标题的排除',async()=>{
  for(const excluded of ['航天','真实报道']){
    const {open,clock,signals}=fixture(2,false)
    const host=await open()
    signals.set('recent',memoryRecord.parse({
      signals:[{id:'a',at:clock.at,storyId:'0-0',issueId:'0',topic:'航天',kind:'question',
        observation:'载荷成本',corrected:false,origin:'manual',exchangeId:'private'}],
      items:[{id:'a1',version:1,stage:'long',topic:'发射成本',refs:['a'],against:[]}],
    }))
    await host.memory({action:'exclude',version:0,topic:excluded})
    await host.memory({action:'correct',version:1,topic:'发射成本',replacement:'运载价格'})
    clock.at+=31*86400000
    assert.equal(host.hints(defaults),'')
    await host.memory({action:'restore',version:2,topic:excluded})
    assert.match(host.hints(defaults),/运载价格/)
  }
})

test('记忆会话绑定跨重启保留，更换不清空兴趣，清空才解绑',async()=>{
  const f=fixture(2,false)
  const host=await f.open()
  const view=()=>host.snapshot().reviewer
  assert.equal(view(),undefined)
  await assert.rejects(host.memory({action:'replaceSession',version:0}),/尚未创建/)
  await host.answered(0,'0-0',{origin:'manual',exchangeId:'one',observation:'成本由谁承担',shortInterest:'费用分担'})
  await host.updateReviewer(()=>({sessionId:'session',status:'running',provider:'internal',requestId:'private-request'}))
  const active=host.beginReview('private-request',true)!
  const row=host.review(active,0,defaults,[]).history[0]
  const changed:string[]=[]
  host.onMemoryChange(action=>changed.push(action))
  assert.doesNotMatch(JSON.stringify(view()),/private-request|internal/)
  const request=await host.memory({action:'replaceSession',version:0})
  assert.equal(request.reviewer?.replaceNext,true)
  assert.equal(request.interests[0].topic,'费用分担')
  assert.equal(request.version,0)
  assert.deepEqual(await host.memory({action:'replaceSession',version:0}),request)
  assert.deepEqual(changed,[])
  assert.equal((await host.saveReview(active,defaults,{changes:[],reviewed:[row.id]},()=>{})).status,'saved')
  const restored=f.create()
  assert.equal(restored.reviewer()?.requestId,'private-request')
  await restored.updateReviewer(state=>({...state,status:'idle',lastReviewedAt:f.clock.at}))
  assert.equal(view()?.replaceNext,true)
  await restored.memory({action:'update',version:0,enabled:false})
  await assert.rejects(restored.memory({action:'replaceSession',version:0}),/已更新/)
  assert.equal(view()?.sessionId,'session')
  await restored.memory({action:'clear',version:1})
  assert.equal(view(),undefined)
  await host.memory({action:'update',version:2,enabled:true})
  assert.deepEqual(host.snapshot().interests,[])
})

test('归纳写失败保留原记录，同一请求可重试，回执只计算有效去重项并兼容 JSON',async t=>{
  const f=fixture(2,false)
  const host=await f.open()
  for(const story of ['0-0','0-1','1-0']) {
    await host.answered(0,story,{origin:'manual',exchangeId:story,observation:'谁承担成本'})
  }
  const before=structuredClone(f.signals.get('recent'))
  const run=host.beginReview('attempt',true)!
  const page=host.review(run,0,defaults,[])
  assert.deepEqual(page,JSON.parse(JSON.stringify(page)))
  const [a,b]=page.evidence
  const report={changes:[{action:'create' as const,topic:'  费用分担  ',evidence:[a.id]}],reviewed:[a.id,b.id,b.id]}
  const save=()=>host.saveReview(run,defaults,report,()=>{})
  const fail=t.mock.method(f.signals,'set',()=>{throw new Error('storage unavailable')})
  await assert.rejects(save(),/storage unavailable/)
  assert.deepEqual(f.signals.get('recent'),before)
  assert.equal(host.lastReview(),undefined)
  assert.deepEqual(host.review(run,0,defaults,[]),page)
  fail.mock.restore()
  const receipt=await save()
  assert.deepEqual(receipt,{status:'saved',at:f.clock.at,
    changes:[{action:'create',topic:'费用分担',state:'short'}],reviewed:1,remaining:{observations:1,interests:0}})
  assert.deepEqual(receipt,JSON.parse(JSON.stringify(receipt)))
  assert.deepEqual(await save(),{status:'already_saved',at:f.clock.at})
  assert.deepEqual(f.create().lastReview(),{requestId:'attempt',at:f.clock.at})
})
