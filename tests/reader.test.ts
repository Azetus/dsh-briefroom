import assert from 'node:assert/strict'
import test from 'node:test'
import { issues } from './fixtures.ts'
import { expand, latestPlace, listStories, resume, toggle } from '../src/client/reader.ts'
import * as reader from '../src/client/reader.ts'
import { resolveSettings } from '../src/settings.ts'

const allStories=listStories(issues)
const lookup=(id:string)=>reader.lookup(id,allStories)
const restore=(value:string|null)=>reader.restore(value,issues)
const compose=(ids:string[],text:string)=>reader.compose(ids,text,issues)
const move=(state:reader.Reader,place:reader.Place,action?:'jump'|'next'|'resume')=>reader.move(state,place,action,issues)
const step=(state:reader.Reader,delta:1|-1)=>reader.step(state,delta,issues)

const [morning, evening] = issues

test('采编进度使用本期上限，超额仍按实显示，无法可靠计数时省略人数', () => {
  const configuration=(maxSubagents:number|null)=>({version:1,fields:resolveSettings({maxSubagents})})
  const job={configuration:configuration(2),memberCount:3,pageCount:15}
  assert.equal(reader.editionProgress(job),' · 已创建 3 名子智能体（上限 2 名） · 已读取 15 个网页')
  assert.match(reader.editionProgress({...job,configuration:configuration(0)}),/上限 0 名/)
  assert.equal(reader.editionProgress({...job,configuration:configuration(null)}),' · 已创建 3 名子智能体 · 已读取 15 个网页')
  assert.equal(reader.editionProgress({...job,memberCountUncertain:true}),' · 已读取 15 个网页')
  assert.equal(reader.editionProgress({configuration:configuration(2)}),'')
})

test('报道 ID 唯一，跨期进展可定位前情，并有受限来源和更正', () => {
  assert.ok(issues.length >= 2)
  assert.equal(new Set(issues.map(issue => issue.id)).size, issues.length)
  assert.equal(new Set(allStories.map(({ story }) => story.id)).size, allStories.length)
  for (const { story, issue, index } of allStories) {
    assert.equal(issue.stories[index], story)
    assert.ok(story.sources.length && story.sources.every(source => source.publisher.trim() && source.title.trim()))
    assert.ok(story.questions.length && story.questions.every(q => q.trim()))
    if (!story.previousId) continue
    const related = lookup(story.previousId)
    assert.ok(related, story.title)
    assert.notEqual(related.issue.id, issue.id)
  }
  assert.ok(allStories.some(({ story }) => story.previousId))
  assert.ok(allStories.some(({ story }) => story.sources.some(source => source.restricted)))
  assert.ok(allStories.some(({ story }) => story.correction?.trim()))
})

test('损坏的快照或越界位置不会使阅读器指向不存在的报道', () => {
  const fresh = restore(null)
  assert.deepEqual(fresh.place, { issueId: morning.id, index: 0, view: 'story' })
  for (const invalid of ['', '{', 'null']) assert.deepEqual(restore(invalid), fresh)
  for (const place of [
    { ...fresh.place, issueId: 'missing' },
    ...[-1, 0.5, morning.stories.length].map(index => ({ ...fresh.place, index })),
  ]) {
    assert.deepEqual(move(fresh, place), fresh)
    assert.deepEqual(restore(JSON.stringify({ place })), fresh)
  }
})

test('恢复时只保留有效进度和首次出现的报道，未知视图回到正文', () => {
  const id = evening.stories[1].id
  const reader = restore(JSON.stringify({
    place: { issueId: evening.id, index: 1, view: 'removed' },
    last: { [morning.id]: -1, [evening.id]: 1, missing: 2 },
    saved: [id, 'missing', id], selected: [null, id, id], draft: 42,
  }))
  assert.deepEqual(reader.place, { issueId: evening.id, index: 1, view: 'story' })
  assert.deepEqual(reader.last, { [evening.id]: 1 })
  assert.deepEqual(reader.saved, [id])
  assert.deepEqual(reader.selected, [id])
  assert.equal(reader.draft, '')
})

test('逐条读到结束页后可以回到最后一条，首尾都不会越界或自动换期', () => {
  let reader = restore(null)
  assert.deepEqual(step(reader, -1), reader)
  for (let index = 0; index < morning.stories.length; index++) {
    assert.deepEqual(reader.place, { issueId: morning.id, index, view: 'story' })
    reader = step(reader, 1)
  }
  const last = morning.stories.length - 1
  assert.deepEqual(reader.place, { issueId: morning.id, index: last, view: 'finish' })
  assert.deepEqual(restore(JSON.stringify(reader)), reader)
  assert.deepEqual(step(reader, 1), reader)
  assert.deepEqual(step(reader, -1).place, { issueId: morning.id, index: last, view: 'story' })
})

test('换期后恢复两期进度、选择和草稿，引用按选中顺序去重并保留各期编号', () => {
  const first = evening.stories[0]
  const second = morning.stories[1]
  const selected = toggle(toggle([], first.id), second.id)
  assert.deepEqual(toggle(selected, first.id), [second.id])
  const morningReader = { ...step(restore(null), 1), selected, draft: '  对比两次测试  ' }
  const next = move(morningReader, { issueId: evening.id, index: 0, view: 'overview' })
  assert.deepEqual(next.last, { [morning.id]: 1, [evening.id]: 0 })
  const restored = restore(JSON.stringify(next))
  assert.deepEqual(restored, next)
  assert.deepEqual(restored.selected, [first.id, second.id])
  const prompt = compose([...restored.selected, 'missing', first.id], restored.draft)
  assert.ok(prompt.includes('已发布的报道'))
  assert.equal(prompt.split(first.title).length, 2)
  const headings = prompt.split('\n').filter(line => line.startsWith('《'))
  assert.deepEqual(headings, [
    `《${evening.date}${evening.edition}》第 1 条「${first.title}」`,
    `《${morning.date}${morning.edition}》第 2 条「${second.title}」`,
  ])
  assert.ok(prompt.includes(first.intro) && prompt.includes(second.details[0]))
  assert.ok(prompt.includes('部分来源受限') && !prompt.includes(morning.stories[0].title))
  assert.ok(prompt.endsWith('\n\n对比两次测试'))
})

test('转交 DSH 的样刊只包含所选报道，保留更正与多行问题', () => {
  const item = evening.stories[1]
  const prompt = compose([item.id], '哪一层？\n什么时候还书？')
  assert.ok(prompt.includes(item.correction!))
  assert.ok(!prompt.includes('部分来源受限'))
  assert.ok(prompt.endsWith('哪一层？\n什么时候还书？'))
})

test('逐条模式按点击顺序追加回复，补看前文只改变追问对象，不改变下一条', () => {
  const first = restore(null)
  const second = step(first, 1)
  const expanded = expand(second, 0)
  assert.equal(expand(expanded, 0), expanded)
  assert.equal(expand(expanded, 2), expanded)
  assert.equal(first.threads[morning.id].length, 1)
  assert.deepEqual(expanded.threads[morning.id], [
    { kind: 'story', index: 0 },
    { kind: 'next', index: 1 },
    { kind: 'more', index: 0 },
  ])
  assert.equal(expanded.place.index, 1)
  assert.equal(expanded.context[morning.id].replyTo, 0)
  assert.deepEqual(restore(JSON.stringify(expanded)), expanded)
  const third = step(expanded, 1)
  assert.equal(third.place.index, 2)
  assert.equal(third.context[morning.id], undefined)
})

test('展开首条后立刻换期，刷新后仍能分别回看两期的消息', () => {
  const am = expand(restore(null), 0)
  const pm = expand(move(am, resume(am, evening), 'resume'), 0)
  const restored = restore(JSON.stringify(pm))
  assert.deepEqual(restored, pm)
  assert.deepEqual(restored.threads[morning.id], am.threads[morning.id])
  assert.deepEqual(restored.threads[evening.id].map(t => t.kind), ['story', 'more'])
})

test('从速览跳转不生成读者发言，重读不重复追加，结束状态跟随实际离开的位置', () => {
  const fresh = restore(null)
  const end = { ...fresh.place, index: morning.stories.length-1 }
  const jumped = move(fresh, end)
  assert.ok(jumped.threads[morning.id].every(t => t.kind === 'story'))
  const finished = step(jumped,1)
  const over = move(finished, {...finished.place, view:'overview'})
  assert.equal(resume(over, morning).view, 'finish')
  const revisited = step(finished, -1)
  assert.deepEqual(resume(move(revisited, {...end, view:'overview'}), morning), end)
  assert.deepEqual(latestPlace(morning, revisited.threads[morning.id]), finished.place)
  assert.deepEqual(step(revisited,1).threads, finished.threads)
  assert.deepEqual(move(finished, fresh.place).threads, finished.threads)
})

test('阅读快照中缺少原文的回复、重复内容和未知动作被丢弃', () => {
  const place = { issueId:morning.id, view:'story', index:1 }
  const damaged = restore(JSON.stringify({place,threads:{[morning.id]:[
    null, {kind:'more',index:1}, {kind:'next',index:0}, {kind:'story',index:0},
    {kind:'more',index:0}, {kind:'more',index:0}, {kind:'finish',index:1}, {kind:'???',index:1},
  ]}}))
  assert.deepEqual(damaged.threads[morning.id].map(t => t.kind), ['story','more','story'])
})
