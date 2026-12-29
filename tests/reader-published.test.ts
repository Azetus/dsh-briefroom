import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { canRetryEdition, supersededEdition, type Exchange, type Job } from '../src/shared.ts'
import { commandSchema } from '../src/host/http.ts'
import { issues } from './fixtures.ts'
import { dictionaries, type Translate } from '../src/client/dictionaries.ts'
import {
  compose, expand, issueLabels, listStories, lookup, move, publishedKey, questionMemory, readingLines, replyBlocks, restore, resume,
  selectionLimit, step, timeline, webLink,
} from '../src/client/reader.ts'

const catalog = issues.map((issue,i) => ({
  ...issue, id:'publication-' + i,
  stories:issue.stories.map((story,j) => ({
    ...story, id:`story-${i}-${j}`, title:`报道 ${i}-${j}`,
  })),
}))
const [current, previous] = catalog

test('已让位的自动采编不再提示重试，保留普通失败和手动停止后的重试',()=>{
  const job:Job={id:'auto',status:'cancelled',startedAt:0,tools:[]}
  assert.equal(canRetryEdition({...job,error:supersededEdition}),false)
  assert.equal(canRetryEdition(job),true)
  assert.equal(canRetryEdition({...job,status:'failed'}),true)
  assert.equal(canRetryEdition({...job,status:'running'}),false)
  assert.equal(canRetryEdition({...job,status:'completed'}),false)
  assert.equal(canRetryEdition(),false)
})

test('发送时区分手写、原样建议、组合建议、改写及来源不明的恢复草稿',()=>{
  const [first,second]=current.stories[0].questions
  assert.deepEqual(questionMemory(0,'显存够用吗？',[]),{memoryVersion:0,origin:'manual'})
  assert.deepEqual(questionMemory(2,first,[first]),{memoryVersion:2,origin:'suggestion'})
  assert.equal(questionMemory(2,first+'  \n'+second,[first,second]).origin,'suggestion')
  assert.equal(questionMemory(2,second,[first,second]).origin,'suggestion')
  assert.equal(questionMemory(2,first+' 比较一下内存用量。',[first]).origin,'edited')
  assert.equal(questionMemory(2,'我的设备可以用吗？',undefined).origin,'unknown')
  assert.deepEqual(questionMemory(undefined,first,[first]),{})
})

test('重试仅沿用同一记忆版本下的原有来源，不给旧回答或已清空的追问补学',()=>{
  const retry:Exchange={id:randomUUID(),status:'cancelled',issueId:current.id,storyIds:[],question:'怎样部署？',
    startedAt:0,after:1,answer:'',tools:[],origin:'edited',memoryVersion:4}
  assert.deepEqual(questionMemory(4,retry.question,[],retry),{memoryVersion:4,origin:'edited'})
  assert.deepEqual(questionMemory(5,retry.question,[],retry),{})
  assert.deepEqual(questionMemory(4,retry.question,[],{...retry,memoryVersion:undefined}),{})
  assert.deepEqual(questionMemory(undefined,retry.question,[],retry),{})
})

test('多选报道只发送一组追问来源，旧客户端可省略而错误来源和版本不被接受',()=>{
  const input={issueId:current.id,after:1,question:'比较两者。',storyIds:[current.stories[0].id,previous.stories[0].id]}
  const ask={action:'ask',id:randomUUID(),input}
  assert.deepEqual(commandSchema.parse(ask),ask)
  for(const origin of ['manual','suggestion','edited','unknown']){
    const request={...ask,input:{...input,origin,memoryVersion:0}}
    assert.deepEqual(commandSchema.parse(request),request)
  }
  for(const extra of [{origin:'auto'},{memoryVersion:-1},{memoryVersion:0.5},{suggestions:['draft']}]){
    assert.equal(commandSchema.safeParse({...ask,input:{...input,...extra}}).success,false)
  }
})

test('语言切换只改变内置刊名、日期与阅读提示，保留时段自定义标题和原稿',()=>{
  const issue={...current,edition:'晨报',publishedAt:new Date(2026,11,28,9,25).getTime()}
  const before=structuredClone(issue)
  for(const [locale,dictionary] of Object.entries(dictionaries)){
    const t:Translate=(key,params)=>(dictionary as Record<string,string>)[key]
      .replace(/\{(\w+)\}/g,(_,name)=>String(params?.[name]))
    const labels=issueLabels(issue,t,locale)
    assert.equal(labels.edition,dictionary['reader.morning'])
    assert.equal(labels.day,new Intl.DateTimeFormat(locale,{weekday:'short'}).format(issue.publishedAt))
    assert.equal(labels.date,new Intl.DateTimeFormat(locale,{month:'short',day:'numeric'}).format(issue.publishedAt))
    assert.equal(issueLabels({...issue,slotId:'slot'},t,locale).edition,issue.edition)
    assert.deepEqual(readingLines(issue,{kind:'finish',index:1},t),[dictionary['reader.finishText']])
    const question='【読者】What next?'
    const handoff=compose([issue.stories[0].id],question,[issue],issue,t,locale)
    assert.ok(handoff.startsWith(dictionary['reader.referenceIntro']))
    assert.ok(handoff.includes(labels.edition) && handoff.includes(issue.stories[0].title))
    assert.ok(handoff.endsWith(question))
  }
  assert.deepEqual(issue,before)
})

test('同一篇报道按刊出内容显示可选文案，省略时直接读正文和展开材料', () => {
  const article = current.stories[0]
  const story = { ...article, chat:{...article.chat, opener:article.title} }
  const issue = { ...current, stories:[story, story] }
  const first = { kind:'story', index:0 } as const
  const next = { kind:'next', index:1 } as const
  const more = { kind:'more', index:0 } as const
  assert.deepEqual(readingLines(issue,first), [issue.greeting, story.chat.linkIn, story.chat.follow])
  assert.deepEqual(readingLines(issue,next), [story.chat.linkIn, story.chat.follow])
  assert.deepEqual(readingLines(issue,more), [...story.chat.details, {kind:'note', text:story.note}])

  delete issue.greeting
  delete story.chat.linkIn
  delete story.note
  assert.deepEqual(readingLines(issue,first), [story.chat.follow])
  assert.deepEqual(readingLines(issue,next), [story.chat.follow])
  assert.deepEqual(readingLines(issue,more), story.chat.details)
  assert.deepEqual(readingLines(issue,{kind:'finish', index:1}), ['本期已读完，可继续追问。'])
})

test('无开场、空白转场不留占位，同时保留旧版独立开头与更正', () => {
  const story = previous.stories[1]
  const issue = { ...previous, greeting:' ', stories:[
    { ...story, chat:{ ...story.chat, linkIn:'\n' }, note:'  ' },
  ] }
  assert.deepEqual(readingLines(issue,{kind:'story',index:0}), [
    story.chat.opener, story.chat.follow, {kind:'correction',text:story.correction},
  ])
  assert.deepEqual(readingLines(issue,{kind:'more',index:0}), story.chat.details)
})

test('真实期与样刊分别存储和查找，换期可恢复阅读、选中和草稿', () => {
  assert.notEqual(publishedKey, 'briefroom.sample.reader.v1')
  const entries = listStories(catalog)
  assert.equal(lookup(issues[0].stories[0].id, entries), undefined)
  assert.equal(lookup(previous.stories[0].id, entries)?.issue, previous)
  const fresh = restore(null, catalog)
  const second = expand(step(fresh, 1, catalog), 0)
  const saved = move(second, resume(second, previous), 'resume', catalog)
  const selected = [current.stories[1].id, previous.stories[0].id]
  const loaded = restore(JSON.stringify({
    ...saved, draft:'多期对比', selected:[...selected, issues[0].stories[0].id],
    saved:[previous.stories[1].id, issues[0].stories[2].id],
  }), catalog)
  assert.deepEqual(loaded.selected, selected)
  assert.deepEqual(loaded.saved, [previous.stories[1].id])
  assert.equal(loaded.draft, '多期对比')
  assert.equal(loaded.place.issueId, previous.id)
  assert.deepEqual(resume(loaded,current), second.place)
  assert.deepEqual(loaded.threads, saved.threads)
  assert.equal(loaded.context[current.id].replyTo, 0)
})

test('真实稿转交保留来源、更正、原问题和回复，不带入未选报道或样刊警告', () => {
  const first = current.stories[0]
  const corrected = previous.stories[1]
  const body = '读者提问\n有哪些变动？\n\n编辑回答\n参考两条报道。'
  const prompt = compose([first.id, corrected.id, issues[0].stories[2].id], body, catalog, current)
  assert.ok(prompt.includes(first.sources[0].href!))
  assert.ok(prompt.includes(corrected.correction!))
  assert.ok(prompt.endsWith(body))
  assert.ok(!prompt.includes('演示样刊') && !prompt.includes(issues[0].stories[2].title))
  assert.ok(!prompt.includes(current.stories[2].title))
  const whole = compose([],body,catalog,current)
  assert.ok(current.stories.every(story => whole.includes(story.title)))
  assert.ok(previous.stories.every(story => !whole.includes(story.title)))
})

test('恢复时过滤重复与失效引用，最多保留允许的选择数量', () => {
  const many = Array.from({length:selectionLimit + 3}, (_, n) => ({
    ...current, id:'issue' + n, stories:[{...current.stories[0], id:'story' + n}],
  }))
  const ids = many.map(issue => issue.stories[0].id)
  const loaded = restore(JSON.stringify({selected:['missing', ids[0], ...ids]}), many)
  assert.deepEqual(loaded.selected, ids.slice(0,selectionLimit))
})

test('同一追问的流式片段只占一个位置，继续阅读与重试按时间插入', () => {
  const reader = expand(step(restore(null,catalog),1,catalog),0)
  const initial: Exchange = {
    id:'q1', issueId:current.id, startedAt:1, status:'running', after:1,
    answer:'答', question:'问题', storyIds:[], tools:[],
  }
  const complete = {...initial, answer:'答复', status:'completed'} as const
  const next = {...initial, id:'q2', startedAt:2, status:'cancelled'} as const
  const retry = {...initial, id:'q3', startedAt:3, after:2}
  const turns = reader.threads[current.id]
  assert.deepEqual(timeline(turns,[next, initial, retry, complete]),
    [turns[0], complete, next, turns[1], retry, turns[2]])
  assert.deepEqual(timeline(turns.slice(0,1),[retry]), [turns[0], retry])
  assert.deepEqual(timeline(turns,[{...initial, after:0}]).slice(0,1), [turns[0]])
})

test('短段分成连续消息，长文、表格、多段代码和列表按完整 Markdown 渲染', () => {
  assert.deepEqual(replyBlocks('结论。\n\n依据。\r\n\r\n后续。'), ['结论。','依据。','后续。'])
  for (const body of [
    '长文'.repeat(240) + '\n\n第二段', '对比\n\n|一|二|\n|---|---|\n|1|2|',
    '示例\n\n```ts\nlet value = 0\n\nvalue++\n```', '要点\n\n1. 第一项\n\n2. 第二项',
    '原话\n\n> 引用文字',
  ]) assert.deepEqual(replyBlocks(body), [body])
})

test('来源和回答仅接受有效、无凭据的 HTTP(S) 链接', () => {
  assert.equal(webLink('https://example.org/a?b=c'), 'https://example.org/a?b=c')
  assert.equal(webLink('http://example.org'), 'http://example.org/')
  for (const href of [undefined, '', '/local', '//example.org', 'data:text/html,unsafe', 'javascript:alert(1)',
    'file:///a', 'https://', 'https://reader:password@example.org']) assert.equal(webLink(href), undefined)
})
