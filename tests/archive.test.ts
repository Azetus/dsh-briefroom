import assert from 'node:assert/strict'
import test from 'node:test'
import { archiveEntries, archiveYears, heatLevel, recentEntries, searchArchive } from '../src/client/archive.ts'
import { defaultT, dictionaries } from '../src/client/dictionaries.ts'
import { move, restore, resume } from '../src/client/reader.ts'
import type { Published } from '../src/shared.ts'
import { issues } from './fixtures.ts'

function issue(id:string, year:number, month:number, day:number, hour:number, edition:string):Published {
  return {...issues[0], id, edition, publishedAt:new Date(year,month-1,day,hour).getTime(),
    runId:'run-'+id,sessionId:'session-'+id,
    stories:issues[0].stories.map(s=>({...s,id:id+'-'+s.id}))}
}

const catalog = [
  issue('pm',2027,1,2,20,'晚报'),
  issue('am',2027,1,2,8,'晨报'),
  {...issue('extra',2026,12,30,12,'航天特刊'),slotId:'space'},
  issue('old',2026,11,20,20,'晚报'),
  issue('prior',2026,1,2,20,'晚报'),
]
const entries=archiveEntries(catalog,defaultT,'zh')
const search=(q:string)=>searchArchive(entries,q)
const editions=(q:string)=>search(q).groups.flatMap(g=>g.rows.map(r=>r.entry.issue.id))

test('最近五天按本地日历跨年取整，保留同日多期，排除明天和第六天',()=>{
  const recent=archiveEntries([
    issue('future',2027,1,3,0,'晨报'),
    catalog[0],catalog[1],
    issue('new-year',2027,1,1,8,'晨报'),
    issue('dec31',2026,12,31,9,'晨报'),
    catalog[2],
    issue('start',2026,12,29,0,'凌晨刊'),
    issue('outside',2026,12,28,23,'夜报'),
  ],defaultT,'zh')
  const rows=recentEntries(recent,new Date(2027,0,2,23,59))
  assert.deepEqual(rows.map(e=>e.issue.id),['pm','am','new-year','dec31','extra','start'])
})

test('闰日计入五天窗口，缺刊时不会向前补齐五期',()=>{
  const leap=archiveEntries([
    issue('leap',2024,2,29,9,'晨报'),
    issue('start',2024,2,26,8,'晨报'),
    issue('outside',2024,2,25,22,'晚报'),
  ],defaultT,'zh')
  assert.deepEqual(recentEntries(leap,new Date(2024,2,1,10)).map(e=>e.issue.id),['leap','start'])
})

test('没有近期简报时仍可搜索和浏览历史，按年倒序且各页保留十二个月',()=>{
  const history=archiveEntries([...catalog,issue('leap',2024,2,29,9,'晨报')],defaultT,'zh')
  assert.deepEqual(recentEntries(history,new Date(2027,1,1)),[])
  assert.equal(searchArchive(history,'2024-02-29').issues,1)
  const years=archiveYears(history)
  assert.deepEqual(years.map(y=>y.year),[2027,2026,2024])
  assert.ok(years.every(y=>y.months.length===12))
  assert.deepEqual(years[0].months[0].map(e=>e.issue.id),['pm','am'])
  assert.deepEqual(years[1].months[0].map(e=>e.issue.id),['prior'])
  assert.deepEqual(years[1].months[11].map(e=>e.issue.id),['extra'])
  assert.deepEqual(years[2].months.map(m=>m.length),[0,1,0,0,0,0,0,0,0,0,0,0])
  assert.deepEqual(archiveYears([]),[])
})

test('月份色阶为空月保留零级，随期数单调加深，峰值为最深色',()=>{
  assert.equal(heatLevel(0,0),0)
  assert.ok(heatLevel(1,31)<heatLevel(31,31))
  for (const peak of [1,5,31,62]) {
    assert.equal(heatLevel(0,peak),0)
    assert.equal(heatLevel(peak,peak),4)
    const levels=Array.from({length:peak},(_,i)=>heatLevel(i+1,peak))
    assert.ok(levels.every(level=>Number.isInteger(level) && level>=1 && level<=4))
    assert.deepEqual(levels,levels.toSorted((a,b)=>a-b))
  }
})

test('切换简报按当地年月分组，同一天保留时间和出刊顺序',()=>{
  assert.deepEqual(search('  ').groups.map(g=>g.rows.length),[2,1,1,1])
  assert.deepEqual(editions(''),catalog.map(i=>i.id))
  assert.deepEqual(editions('1/2'),['pm','am','prior'])
  assert.deepEqual(editions('１月２日'),['pm','am','prior'])
  assert.deepEqual(editions('2027-01-02'),['pm','am'])
  assert.deepEqual(editions('2026年1月'),['prior'])
  assert.deepEqual(editions('2026-12'),['extra'])
  assert.deepEqual(editions('12/30'),['extra'])
  assert.deepEqual(editions('2/30'),[])
  assert.deepEqual(editions('特刊'),['extra'])
  assert.deepEqual(editions('晚报'),['pm','old','prior'])
})

test('内置刊名和日期跟随界面语言，自定义时段与正文不翻译',()=>{
  const en=archiveEntries(catalog,key=>dictionaries.en[key as keyof typeof dictionaries.en],'en')
  assert.equal(searchArchive(en,dictionaries.en['reader.evening'].toUpperCase()).issues,3)
  assert.equal(searchArchive(en,'Dec 30').issues,1)
  assert.equal(searchArchive(en,'航天特刊').issues,1)
  assert.equal(searchArchive(en,'望远镜').stories,catalog.length)
})

test('逐条检索标题、短标签、题材、导语、详情和更正，命中多个字段只返回一次',()=>{
  const edition=issue('test',2026,12,11,22,'晚报')
  edition.stories = [
    {...edition.stories[0],label:undefined,title:'Demo 一',topic:'天文学',intro:'Demo 细节',details:['长文'.repeat(80)+'在月面着陆']},
    {...edition.stories[1],label:'快讯',title:'Demo 二',intro:'最新观测',correction:'日期已订正'},
  ]
  const local=archiveEntries([edition],defaultT,'zh')
  const find=(q:string)=>searchArchive(local,q).groups.flatMap(g=>g.rows)
  assert.equal(local[0].tags,'Demo 一 · 快讯')
  assert.deepEqual(find('  ｄｅＭＯ ').map(it=>it.story),edition.stories)
  assert.equal(find('天文学')[0].story,edition.stories[0])
  assert.match(find('着陆')[0].excerpt!,/在月面着陆/)
  for (const q of ['日期已订正','快讯','最新观测']) assert.equal(find(q)[0].story,edition.stories[1])
  assert.deepEqual(find('.*'),[])
  assert.deepEqual(find('没有匹配'),[])
  const mixed=archiveEntries([{...edition,edition:'天文学特刊',slotId:'astro'}],defaultT,'zh')
  const results=searchArchive(mixed,'天文学')
  assert.equal(results.issues,1)
  assert.equal(results.stories,1)
  assert.equal(results.groups[0].rows[1].story,edition.stories[0])
})

test('搜索非首条新闻后可以继续阅读，切换整期保留已读进度及草稿',()=>{
  const {entry,story}=search('本地模型').groups[1].rows[0]
  const start={...restore(null,catalog),draft:'先保留追问'}
  const index=entry.issue.stories.indexOf(story!)
  assert.equal(index,1)
  const read=move(start,{view:'story',index,issueId:entry.issue.id},'jump',catalog)
  const other=move(read,resume(read,catalog[0]),'resume',catalog)
  assert.deepEqual(resume(other,entry.issue),read.place)
  assert.equal(other.draft,start.draft)
})
