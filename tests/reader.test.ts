import assert from 'node:assert/strict'
import test from 'node:test'
import { draftReferences, expand, focusForTurn, move, restore, resume, step, toggle, webLink } from '../src/client/reader.ts'
import type { Exchange } from '../src/shared.ts'
import { issues } from './fixtures.ts'

const [current, prior] = issues
const [first, second] = current.stories

test('回看并展开旧报道后，换期再恢复仍从原进度继续，跨期草稿保留引用', () => {
  const read = step(restore(null, issues), 1, issues)
  const review = expand(read, 0)
  const other = move(review, resume(review, prior), 'resume', issues)
  const selected = [first.id, prior.stories[0].id]
  const saved = restore(JSON.stringify({ ...other, draft:'比较两条报道', selected }), issues)
  const back = move(saved, resume(saved, current), 'resume', issues)

  assert.equal(back.draft, '比较两条报道')
  assert.deepEqual(draftReferences(back, second), selected)
  assert.equal(back.context[current.id].replyTo, 0)
  assert.equal(step(back, 1, issues).place.index, 2)
})

test('追问开始后引用不随滚动改变，取消最后一项后保持整期范围', () => {
  const selected = draftReferences({ draft:'', selected:[] }, second)
  const draft = '有哪些进展？'
  assert.deepEqual(draftReferences({ draft, selected }, first), [second.id])
  assert.deepEqual(draftReferences({ draft, selected:toggle(selected, second.id) }, first), [])
})

test('仅明确引用本期单篇报道的历史问答可以定位到该报道', () => {
  const item: Exchange = {
    id:'qa', issueId:current.id, after:2, storyIds:[second.id],
    question:'有什么影响？', answer:'…', status:'completed', startedAt:1
  }
  assert.equal(focusForTurn(current, item), 1)
  assert.equal(focusForTurn(current, { ...item, storyIds:[] }), null)
  assert.equal(focusForTurn(current, { ...item, storyIds:[first.id, second.id] }), null)
  assert.equal(focusForTurn(current, { ...item, storyIds:[prior.stories[0].id] }), null)
})

test('来源和回答不允许打开脚本、本地文件或带凭据的链接', () => {
  assert.equal(webLink('https://example.org/a'), 'https://example.org/a')
  assert.equal(webLink('javascript:alert(1)'), undefined)
  assert.equal(webLink('file:///a'), undefined)
  assert.equal(webLink('https://reader:password@example.org'), undefined)
})
