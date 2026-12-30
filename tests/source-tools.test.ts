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

test('交稿、共享核查和分项核查都注明可选原链及文字归属', () => {
  const tool = registeredTools()
  const publish = tool('publish')
  const citation = publish.parameters.properties.stories.items.properties.sources.items
  const check = tool('check').parameters.properties
  for (const schema of [citation, check.results.items.properties.sources.items]) {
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
})

test('主提示、交稿说明和引用字段都接受本次主编或本地成员成功取页的准确终址',()=>{
  const publish=registeredTools()('publish')
  const source=publish.parameters.properties.stories.items.properties.sources.items.properties
  for(const text of [editorPrompt('run'),publish.description,source.href.description]) {
    assert.match(text,/unrestricted.*exact final URL/i)
    assert.match(text,/successful web_fetch.*this attempt/i)
    assert.match(text,/lead or a local contributor/i)
  }
  assert.match(source.href.description,/version.*read/i)
  assert.match(source.restricted.description,/title-only or blocked.*public page/i)
  for (const text of [publish.description, editorPrompt('run')]) {
    assert.match(text, /unrestricted .*href.*web_fetch/)
    assert.doesNotMatch(text, /every public (link|URL)/i)
  }
})

test('核查指出原链的完整位置，纠错提示不回显输入', async () => {
  const tool = registeredTools()
  const exec = { signal: new AbortController().signal, agent: { session: { id: 'editor', header: {} } } }
  const href = 'https://city.example/report'
  const outcome = { kind: 'progress', summary: '搬迁期限待定' }
  for (const upstream of ['白鹭通讯社', 'https://user:secret@city.example/', 'https://city.example/?signature=secret', 'X'.repeat(4097), null]) {
    const note = { href, upstream, claims: [{ supports: '通知', upstream }] }
    const path = 'results[0].sources[0]'
    for (const conditionIds of [['c1'], ['c1', 'c2']]) {
      const results = [{ ...outcome, conditionIds, sources: [note] }]
      await assert.rejects(async () => tool('check').execute({ runId: 'run', eventId: 'event', results }, exec), (e: Error) => {
        assert.ok(e.message.includes(path + '.upstream'))
        assert.ok(e.message.includes(path + '.claims[0].upstream'))
        assert.match(e.message, /supports/)
        assert.doesNotMatch(e.message, /secret|city\.example|白鹭通讯社|XXXXX/)
        return true
      })
    }
  }
})
