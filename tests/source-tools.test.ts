import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { editorPrompt, registerEditor } from '../src/host/editor.ts'
import type { EventService } from '../src/host/events.ts'
import type { Newsroom } from '../src/host/newsroom.ts'
import { registerResearch } from '../src/host/source-query.ts'
import { registerTracking } from '../src/host/tracking.ts'

interface Schema {
  properties: Record<string, Schema>
  items: Schema
  required?: string[]
  description: string
  pattern: string
}

interface Tool {
  name: string
  description: string
  parameters: Schema
  execute(input: object, exec: object): unknown
}

function registeredTools() {
  const tools = new Map<string, Tool>()
  const registry = { register(tool: Tool) { tools.set(tool.name, tool) } }
  const ctx = { get: () => registry, tools: registry, inject() {}, on() {} } as unknown as Context
  const room = { current: () => 'run', getIssues: () => [] } as unknown as Newsroom
  registerEditor(ctx, room)
  registerResearch(ctx, room)
  registerTracking(ctx, {} as EventService, room)
  return (name: string) => tools.get('briefroom_' + name)!
}

test('交稿、共享核查、分项核查和来源报告都注明可选原链及文字归属', () => {
  const tool = registeredTools()
  const publish = tool('publish')
  const citation = publish.parameters.properties.stories.items.properties.sources.items
  const check = tool('check').parameters.properties
  const report = tool('sources').parameters.properties.note
  for (const schema of [citation, check.notes.items, check.results.items.properties.notes.items, report]) {
    assert(!schema.required?.includes('claims'))
    assert(!schema.required?.includes('supports'))
    for (const entry of [schema, schema.properties.claims.items]) {
      assert(!entry.required?.includes('upstream'))
      const { upstream, supports } = entry.properties
      assert.match(supports.description, /attribution/)
      assert.match(upstream.description, /omit.*supports/)
      const pattern = new RegExp(upstream.pattern)
      assert(pattern.test('HTTPS://example.org/post'))
      assert(pattern.test('http://example.org/'))
      assert(!pattern.test('Local News'))
      assert(!pattern.test('javascript:void(0)'))
    }
  }
  assert.match(citation.properties.href.description, /final URL/)
  for (const text of [publish.description, editorPrompt('run')]) {
    assert.match(text, /unrestricted .*href.*web_fetch/)
    assert.doesNotMatch(text, /every public (link|URL)/i)
  }
})

test('核查和来源报告指出原链的完整位置，纠错提示不回显输入', async () => {
  const tool = registeredTools()
  const exec = { signal: new AbortController().signal, agent: { session: { id: 'editor', header: {} } } }
  const href = 'https://city.example/report'
  const event = { eventId: 'event' }
  const outcome = { kind: 'progress', summary: '搬迁期限待定', sources: [href] }
  for (const upstream of ['白鹭通讯社', 'https://user:secret@city.example/', 'X'.repeat(4097), null]) {
    const note = { href, upstream, claims: [{ supports: '通知', upstream }] }
    const row = { ...outcome, notes: [note] }
    const inputs = [
      ['check', { ...event, ...row }, 'notes[0]'],
      ['check', { ...event, results: [{ ...row, conditionId: 'c1' }] }, 'results[0].notes[0]'],
      ['sources', { action: 'report', event: '搬迁', note }, 'note'],
    ] as const
    for (const [name, args, path] of inputs) {
      await assert.rejects(async () => tool(name).execute({ runId: 'run', ...args }, exec), (e: Error) => {
        assert.ok(e.message.includes(path + '.upstream'))
        assert.ok(e.message.includes(path + '.claims[0].upstream'))
        assert.match(e.message, /supports/)
        assert.doesNotMatch(e.message, /secret|city\.example|白鹭通讯社|XXXXX/)
        return true
      })
    }
  }
})
