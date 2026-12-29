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
