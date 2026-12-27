import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { editorPrompt, registerEditor } from '../src/host/editor.ts'
import type { Published } from '../src/shared.ts'

const source = { publisher: '观测站', title: '公开观测记录', href: 'https://example.org/observation' }
const story = {
  topic: ' 科学 ', label: '试验观测', linkIn: '先抬头看看天。', title: '这次观测看到了什么？',
  intro: '观测站刚发布了首批数据。', details: ['第一轮观测持续了两小时。'], note: '还要等第二轮验证。',
  questions: ['数据怎么查？', '下次什么时候？'], sources: [source],
}
const draft = { runId: 'run-1', greeting: '今天聊一项观测。', stories: [story] }

interface TestTool {
  name: string
  parameters: {
    required: string[]
    properties: { stories: { maxItems: number; items: { required: string[] } } }
  }
  execute(args: unknown, exec: {
    agent: { session: { id: string; header: { origin?: string } } }
    signal: AbortSignal
  }): Promise<unknown>
  output: { render(args: unknown, result: unknown): { type: string; text: string }[] }
}

function setup() {
  const tools = new Map<string, TestTool>()
  const requests: unknown[][] = []
  const issues: Published[] = []
  const ctx = { get: (key: string) => {
    assert.equal(key, 'tools')
    return { register(tool: TestTool) { tools.set(tool.name, tool) } }
  } }
  let run: string | undefined = 'run-1'
  registerEditor(ctx as unknown as Context, {
    getIssues: () => issues,
    current: id => id === 'editor' ? run : undefined,
    async generate(...args) { requests.push(args); return 'requested-id' },
    async publish(sessionId, runId, issue) {
      issues.push({ ...issue, sessionId, runId, publishedAt: Date.UTC(2026, 11, 27, issues.length) })
      run = undefined
      return issue.id
    },
  })
  async function call(name: string, args: unknown, id = 'editor', signal = new AbortController().signal) {
    const tool = tools.get('briefroom_' + name)!
    const result = await tool.execute(args, { agent: { session: { id, header: {} } }, signal })
    assert.deepEqual(tool.output.render(args, result), [{ type: 'text', text: JSON.stringify(result) }])
    return result
  }
  return { issues, call, tools, requests, start(id: string) { run = id } }
}

test('单期要求只传给该次采编，生成工具不接收长期设置', async () => {
  const {call,requests} = setup()
  await call('generate',{instructions:'仅这次看游戏展'},'reader')
  await assert.rejects(call('generate',{instructions:'字'.repeat(4001)},'reader'))
  await assert.rejects(call('generate',{fields:{team:false}},'reader'))
  assert.deepEqual(requests,[[undefined,'reader','仅这次看游戏展']])
})

test('普通会话仅委托采编，不能冒充编辑交稿，编辑也不能递归开新任务', async () => {
  const { issues, call } = setup()
  assert.match(editorPrompt('run-1'), /runId=run-1/)
  assert.match(editorPrompt('run-1'), /skill\(\{name:"briefroom"\}\)/)
  assert.deepEqual(await call('generate', {}, 'reader'), { status: 'requested', runId: 'requested-id' })
  await assert.rejects(call('generate', {}), /递归/)
  await assert.rejects(call('publish', draft, 'reader'), /采编任务/)
  await assert.rejects(call('publish', { ...draft, runId: 'run-stale' }), /过期/)
  await assert.rejects(call('publish', draft, 'editor', AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(issues.length, 0)
})

test('整期发布后按会话和任务幂等，速览与逐条共用校验后的正文', async () => {
  const { call, issues } = setup()
  const item = { ...story, sources: [source, { ...source, href: 'https://example.com/paywall', restricted: true }] }
  const value = { ...draft, stories: [item] }
  const published = { status: 'published', issueId: draft.runId }
  assert.deepEqual(await call('publish', value), published)
  assert.deepEqual(await call('publish', value), published)
  await assert.rejects(call('publish', value, 'reader'), /采编任务/)
  assert.equal(issues.length, 1)
  const [issue] = issues
  assert.equal(issue.greeting, draft.greeting)
  assert.ok(issue.minutes >= 1)
  const [entry] = issue.stories
  assert.equal(entry.topic, '科学')
  assert.equal(entry.eventId, entry.id)
  assert.equal(entry.chat.follow, entry.intro)
  assert.deepEqual(entry.chat.details, entry.paragraphs)
  assert.equal(entry.sources[1].restricted, true)
})

test('默认提示、工具参数和实际交稿使用相同的条数上限，开场、转场和点评可省略', async () => {
  const { call, tools } = setup()
  const schema = tools.get('briefroom_publish')!.parameters
  const { maxItems, items } = schema.properties.stories
  assert.deepEqual(schema.required, ['runId', 'stories'])
  assert.equal(items.required.includes('linkIn'), false)
  assert.equal(items.required.includes('note'), false)
  const prompt = editorPrompt('run-1')
  assert.ok(prompt.includes(`最多 ${maxItems} 条`))
  assert.match(prompt, /briefroom_search\(\{\}\)/)
  assert.match(prompt, /最多 3 次 web_search、7 次 web_fetch/)
  const stories = Array.from({ length: maxItems + 1 }, (_, i) => ({ ...story, title: '观测 ' + i }))
  await assert.rejects(call('publish', { ...draft, stories }), /stories/)
  await call('publish', { ...draft, stories: stories.slice(0, maxItems) })
})

test('同一组材料省略可选文字或留空时不生成占位，阅读时长按实际文字计算', async () => {
  const { call, issues, start } = setup()
  const { linkIn, note, ...plain } = story
  const article = { ...plain, details: ['文'.repeat(300), '文'.repeat(100 - plain.title.length - plain.intro.length)] }
  await call('publish', { runId: 'run-1', stories: [article] })
  start('run-2')
  await call('publish', { runId: 'run-2', greeting: '  ', stories: [{ ...article, linkIn: '', note: '\n' }] })
  for (const issue of issues) {
    assert.equal(issue.minutes, 1)
    assert.equal(Object.hasOwn(issue, 'greeting'), false)
    const [s] = issue.stories
    assert.deepEqual(s.chat, { opener: plain.title, follow: plain.intro, details: article.details })
    assert.equal(Object.hasOwn(s, 'note'), false)
    assert.deepEqual(s.sources, plain.sources)
  }
  start('run-3')
  await call('publish', { ...draft, runId: 'run-3', stories: [{ ...article, linkIn, note }] })
  assert.equal(issues[2].minutes, 2)
  assert.equal(issues[2].stories[0].chat.linkIn, linkIn)
  assert.equal(issues[2].stories[0].note, note)
})

test('任何一条校验失败均不交稿，修好后可以用原任务继续', async () => {
  const { call, issues } = setup()
  for (const bad of [
    { title: ' ' }, { details: [] }, { questions: ['重复', '重复'] }, { questions: ['少一个'] },
    { sources: [] }, { sources: [source, source] }, { sources: [{ ...source, restricted: true }] },
    { sources: [{ ...source, restricted: 'false' }] }, { previousId: 'unknown' }, { correction: '更正内容' },
    { id: 'spoof' }, { title: story.title }, { linkIn: 3 }, { note: '文'.repeat(301) },
    ...['javascript:alert(1)', 'file:///tmp/test', 'https://user:pass@example.org', 'https://', ''].map(href => ({ sources: [{ ...source, href }] })),
  ]) {
    const second = { ...story, title: '第二条', ...bad }
    await assert.rejects(call('publish', { ...draft, stories: [story, second] }))
  }
  await assert.rejects(call('publish', { ...draft, stories: [] }), /stories/)
  await assert.rejects(call('publish', { ...draft, greeting: false }), /greeting/)
  assert.equal(issues.length, 0)
  await call('publish', draft)
  assert.equal(issues.length, 1)
})

test('后续沿用事件 ID，有独立报道 ID，可检索更正、前情及原文证据', async () => {
  const { call, issues, start } = setup()
  assert.deepEqual(await call('search', {}), { results: [] })
  await call('publish', draft)
  const prior = issues[0].stories[0]
  start('run-2')
  const next = { ...story, title: '观测时长有误', previousId: prior.id, correction: '实际为一小时。', details: ['已更新记录。'] }
  await call('publish', { ...draft, runId: 'run-2', stories: [next] })
  const current = issues[1].stories[0]
  assert.notEqual(current.id, prior.id)
  assert.equal(current.eventId, prior.eventId)
  assert.equal(current.link?.id, prior.id)
  const latest = await call('search', {}) as { results: { storyId: string }[] }
  assert.deepEqual(latest.results.map(s => s.storyId), [current.id, prior.id])
  assert.deepEqual(latest.results[0], {
    issueId: issues[1].id, publishedAt: new Date(issues[1].publishedAt).toISOString(),
    storyId: current.id, title: next.title, intro: next.intro, previousId: prior.id, correction: next.correction,
  })
  assert.deepEqual(await call('search', { query: '实际' }), { results: [latest.results[0]] })
  assert.deepEqual(await call('search', { storyId: prior.id }), {
    results: [{ ...latest.results[1], sources: prior.sources, details: prior.paragraphs, note: prior.note }],
  })
  assert.deepEqual(await call('search', { query: '不存在' }), { results: [] })
  assert.ok(!JSON.stringify(latest).includes('sessionId'))
})

test('近期摘要只返回有限条简短前情，按 ID 可查完整旧文和证据', async () => {
  const { call, issues, start } = setup()
  const intro = '观'.repeat(119) + '🔭' + '测'.repeat(150)
  for (let i = 1; i <= 30; i++) {
    const runId = 'run-' + i
    start(runId)
    await call('publish', { runId, stories: [{ ...story, title: '记录 ' + i, intro }] })
  }
  const { results, earlier } = await call('search', {}) as {
    results: { intro: string; storyId: string }[]
    earlier: { storyId: string; title: string }[]
  }
  assert.deepEqual(results.map(s => s.storyId), issues.slice(-8).reverse().map(i => i.stories[0].id))
  assert.deepEqual(earlier, issues.slice(-24,-8).reverse().map(({stories: [s]}) => ({storyId:s.id,title:s.title})))
  const hit = await call('search', {storyId:earlier[0].storyId}) as {results:{intro:string}[]}
  assert.equal(hit.results[0].intro,intro)
  const keyword = await call('search', {query:'记录'}) as {results:unknown[]}
  assert.equal(keyword.results.length,8)
  assert.ok(!Object.hasOwn(keyword,'earlier'))
  for (const s of results) {
    assert.equal(s.intro, '观'.repeat(119) + '…')
    assert.deepEqual(Object.keys(s).sort(), ['intro', 'issueId', 'publishedAt', 'storyId', 'title'])
  }
  const { results: [full] } = await call('search', { storyId: issues[0].stories[0].id }) as {
    results: { intro: string; details: string[]; sources: unknown[] }[]
  }
  assert.equal(full.intro, intro)
  assert.deepEqual(full.details, story.details)
  assert.deepEqual(full.sources, story.sources)
})
