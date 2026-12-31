import assert from 'node:assert/strict'
import test from 'node:test'
import { issues } from './fixtures.ts'
import { draftReferences, expand, focusAt, focusForTurn, restore, step, toggle } from '../src/client/reader.ts'
import type { Exchange } from '../src/shared.ts'

const [issue, other] = issues
const [first, second] = issue.stories
const middle = { top: 400, height: 500, total: 1500 }
const block = (top: number, bottom: number, focus: number | null) => ({ top, bottom, focus })

test('标题、下一条和展开内容归属对应报道，结束语不指向最后一条', () => {
  assert.equal(focusForTurn(issue, { kind:'story', index:0 }), 0)
  assert.equal(focusForTurn(issue, { kind:'next', index:2 }), 2)
  assert.equal(focusForTurn(issue, { kind:'more', index:1 }), 1)
  assert.equal(focusForTurn(issue, { kind:'finish', index:issue.stories.length - 1 }), null)
})

test('问答只跟随明确引用的单条本期报道，提问时的 focusId 不替代引用', () => {
  const exchange: Exchange = {
    id:'qa', issueId:issue.id, after:2, storyIds:[], focusId:first.id,
    question:'有什么影响？', answer:'…', status:'completed', startedAt:1
  }
  const focus = (...storyIds: string[]) => focusForTurn(issue, { ...exchange, storyIds })
  assert.equal(focus(second.id), 1)
  assert.equal(focus(), null)
  assert.equal(focus(first.id, second.id), null)
  assert.equal(focus(other.stories[0].id), null)
  assert.equal(focus(second.id, other.stories[0].id), null)
})

test('滚动到头尾时优先首尾消息，整段可见取末条，空列表清空焦点', () => {
  assert.equal(focusAt({ ...middle, top:0 }, [block(0, 60, 0), block(70, 800, 1)], 1), 0)
  const end = { ...middle, top:1000 }
  assert.equal(focusAt({ ...middle, top:994 }, [block(-100, 420, null), block(440, 510, 3)], null), 3)
  assert.equal(focusAt({ ...middle, top:955 }, [block(-100, 420, null), block(440, 540, 3)], 3), null)
  assert.equal(focusAt(end, [block(-100, 420, 2), block(440, 500, 3)], 2), 3)
  assert.equal(focusAt(end, [block(-100, 420, 3), block(440, 500, null)], 3), null)
  assert.equal(focusAt({ top:0, height:500, total:450 }, [block(0, 360, 0), block(370, 450, 1)]), 1)
  assert.equal(focusAt({ top:0, height:500, total:510 }, [block(0, 360, 0), block(370, 510, 1)]), 0)
  assert.equal(focusAt({ top:10, height:500, total:510 }, [block(-10, 350, 0), block(360, 500, 1)]), 1)
  assert.equal(focusAt(middle, [], 1), null)
})

test('视口四成处落在间隙或刚越过分界时保留可见焦点，双向滚动越过缓冲后切换', () => {
  const gap = [block(-100, 180, 0), block(205, 600, 1)]
  assert.equal(focusAt(middle, gap, 0), 0)
  assert.equal(focusAt(middle, gap, 1), 1)
  assert.equal(focusAt(middle, [block(-100, 190, 0), block(196, 600, 1)], 0), 0)
  assert.equal(focusAt(middle, [block(-100, 204, 0), block(210, 600, 1)], 1), 1)
  assert.equal(focusAt(middle, [block(-100, 150, 0), block(160, 600, 1)], 0), 1)
  assert.equal(focusAt(middle, [block(-100, 230, 0), block(240, 600, 1)], 1), 0)
  assert.equal(focusAt(middle, [block(-100, 150, 0), block(160, 600, null)], 0), null)
})

test('读到第四条后滚回第二条，追问和展开跟随第二条，下一条仍是第五条', () => {
  const edition = { ...issue, stories:[...issue.stories, other.stories[0]] }
  const catalog = [edition]
  let reader = restore(null, catalog)
  for (let n = 1; n < 4; n++) reader = step(reader, 1, catalog)
  const blocks = reader.threads[edition.id].map((turn, i) =>
    block(i * 400 - 300, i * 400 + 90, focusForTurn(edition, turn)))
  const focus = focusAt({ top:300, height:500, total:1600 }, blocks, reader.place.index)
  assert.equal(focus, 1)
  assert.deepEqual(draftReferences(reader, edition.stories[focus]), [second.id])
  const expanded = expand(reader, focus)
  assert.deepEqual(expanded.threads[edition.id].at(-1), { kind:'more', index:1 })
  assert.equal(expanded.place.index, 3)
  assert.equal(expanded.last[edition.id], 3)
  const continued = step(expanded, 1, catalog)
  assert.deepEqual(continued.threads[edition.id].at(-1), { kind:'next', index:4 })
})

test('手动引用优先于浏览焦点，有正文时取消最后一条引用不会隐式补回', () => {
  const selected = [first.id, other.stories[0].id]
  assert.deepEqual(draftReferences({ draft:'', selected }, second), selected)
  const draft = '这两条有什么关联？'
  const pinned = toggle(selected, other.stories[0].id)
  assert.deepEqual(draftReferences({ draft, selected:pinned }, second), [first.id])
  const cleared = toggle(pinned, first.id)
  assert.deepEqual(draftReferences({ draft, selected:cleared }, first), [])
  assert.deepEqual(draftReferences({ draft, selected:cleared }, second), [])
  assert.deepEqual(draftReferences({ draft:'', selected:cleared }, second), [second.id])
  assert.deepEqual(draftReferences({ draft:'', selected:cleared }), [])
})
