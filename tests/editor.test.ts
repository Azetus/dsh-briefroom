import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { editorPrompt, registerEditor } from '../src/host/editor.ts'
import { trackingPrompt } from '../src/host/tracking-prompt.ts'
import { questionPrompt } from '../src/host/newsroom.ts'
import { publicationSchema } from '../src/host/storage.ts'
import { compose, readingLines, restore } from '../src/client/reader.ts'
import { defaults, resolveSettings, type SettingsFields } from '../src/settings.ts'
import type { Published } from '../src/shared.ts'
import { assertWindows } from './fixtures.ts'

const source = { publisher: '观测站', title: '公开观测记录', href: 'https://example.org/observation' }
const story = {
  topic: ' 科学 ', label: '试验观测', linkIn: '先抬头看看天。', title: '这次观测看到了什么？',
  intro: '观测站刚发布了首批数据。', details: ['第一轮观测持续了两小时。'], note: '还要等第二轮验证。',
  questions: ['数据怎么查？', '下次什么时候？'], sources: [source],
}
const draft = { runId: 'run-1', greeting: '今天聊一项观测。', stories: [story] }

test('已刊报道保留阅读范围与转述归属，渠道标识及可删经验不进入引用快照',async()=>{
  const {call,issues}=setup()
  const citation={...source,reading:'partial',supports:'观测时间由报道转述，原始日志尚未公开',upstream:'https://primary.example/doc'}
  const submit=(reading:string)=>call('publish',{...draft,stories:[{...story,sources:[{
    ...citation,reading,channel:{name:'Press',canonicalUrl:'https://example.org/'},insight:'useful',
  }]}]})
  await assert.rejects(submit('title'),/restricted/)
  await submit('partial')
  assert.deepEqual(issues[0].stories[0].sources,[citation])
})

test('同一来源的采访、转述和评论仅列一次，快照、旧闻检索、追问及原生转交保留对应事实',async()=>{
  const {call,issues}=setup()
  const upstream='https://publisher.example/sales'
  const claims=[
    {supports:'记者直接采访制作人，核实发售计划'},
    {supports:'报道转述发行商披露的首周销量',upstream},
    {supports:'作者评价市场预期'},
    {supports:'附录列出统计口径',upstream},
  ]
  const mixed={...source,reading:'partial',claims}
  const value={...draft,stories:[{...story,sources:[{...mixed,insight:'temporary note'}]}]}
  assert.deepEqual(await call('publish',value),{status:'published',issueId:draft.runId})
  const restored=publicationSchema.parse(JSON.parse(JSON.stringify(issues[0])))
  const [entry]=restored.stories
  assert.deepEqual(entry.sources,[mixed])
  const hit=await call('search',{storyId:entry.id}) as {results:{sources:unknown[]}[]}
  assert.deepEqual(hit.results[0].sources,[mixed])
  assert.doesNotMatch(JSON.stringify(await call('search',{})),/claims|publisher\.example/)
  const input={issueId:restored.id,storyIds:[entry.id],question:'销量是谁公布的？',after:1}
  const prompt=questionPrompt([restored],input)
  assert.ok(prompt.includes(JSON.stringify(entry.sources)))
  assert.match(prompt,/upstream link is only a lead/)
  const handoff=compose(input.storyIds,input.question,[restored],restored)
  for(const claim of claims) assert.ok(handoff.includes(claim.supports))
  assert.match(handoff,/报道转述发行商披露的首周销量 · 上游出处/)
  assert.ok(handoff.includes('未必已直接核实'))
  assert.equal(handoff.split(source.href).length,2)
})

test('多家转述同一上游时给出提示，同一报道的多项证据不会被当成多份来源',async()=>{
  const {call}=setup()
  const upstream='https://publisher.example/announcement'
  const sources=[0,1,2].map(i=>({...source,href:source.href+i,claims:[
    {supports:'转载同一声明',upstream:upstream+'#'+i},
  ]}))
  const result=await call('publish',{...draft,stories:[{...story,sources}]}) as {notice:string}
  assert.match(result.notice,/Shared upstream evidence/)
})

test('一次指出多篇引用和具体主张的上游错误，保留归属修正后同一任务只出刊一次',async()=>{
  const {call,issues}=setup()
  const relay={...source,href:'https://local.example/notice',supports:'商户需迁出'}
  const other={...story,title:'白桥线获批'}
  const submit=(a:object,b:object)=>call('publish',{...draft,stories:[
    {...story,sources:[source,a]}, {...other,sources:[b]},
  ]})
  const interview={supports:'记者在北口看到施工人员'}
  await assert.rejects(submit({...relay,upstream:'白鹭通讯社'},{...source,claims:[
    interview,{supports:'明年开始试运',upstream:'https://user:secret@city.example/memo?key=private'},
  ]}),(e:Error)=>{
    assert.match(e.message,/stories\[0\]\.sources\[1\]\.upstream/)
    assert.match(e.message,/stories\[1\]\.sources\[0\]\.claims\[1\]\.upstream/)
    assert.match(e.message,/HTTP\(S\).*supports/)
    assert.doesNotMatch(e.message,/secret|private|city\.example|白鹭通讯社/)
    return true
  })
  assert.equal(issues.length,0)
  const corrected={...relay,supports:'白鹭通讯社转述港务办通知，商户腾退期限另定。'}
  const mixed={...source,claims:[interview,{supports:'交通局批准明年开始试运',upstream:'https://city.example/memo'}]}
  const result=await submit(corrected,mixed)
  assert.deepEqual(result,{status:'published',issueId:draft.runId})
  assert.deepEqual(await submit(corrected,mixed),result)
  assert.equal(issues.length,1)
  const restored=publicationSchema.parse(JSON.parse(JSON.stringify(issues[0])))
  assert.deepEqual(restored.stories.map(s=>s.sources),[[source,corrected],[mixed]])
  const prompt=questionPrompt([restored],{issueId:restored.id,storyIds:[],question:'消息来自哪里？',after:2})
  assert.ok(prompt.includes(corrected.supports))
  assert.ok(prompt.includes(JSON.stringify(mixed.claims)))
})

test('逐项标注不绕过阅读范围、来源去重或网址检查',async()=>{
  const {call,issues}=setup()
  const submit=(sources:unknown[])=>call('publish',{...draft,stories:[{...story,sources}]})
  for(const claim of [
    {},{supports:' '},{supports:'x',roles:['primary']},
    {supports:'x',upstream:'javascript:alert(1)'},{supports:'x',upstream:'https://user:pw@example.com/'},
    {supports:'x',arbitrary:'unused'},
  ]) await assert.rejects(submit([{...source,claims:[claim]}]))
  await assert.rejects(submit([{...source,role:'primary'}]))
  const mixed={...source,claims:[{supports:'发行商发布了发行计划'}]}
  for(const reading of ['title','blocked']){
    await assert.rejects(submit([{...mixed,reading}]),/restricted/)
    await assert.rejects(submit([{...mixed,reading,restricted:true}]),/公开来源/)
  }
  await assert.rejects(submit([mixed,{...source,href:source.href+'#sales'}]),/重复/)
  assert.equal(issues.length,0)
  await submit([mixed,{...source,reading:'title',restricted:true,href:'https://paywall.example/report'}])
  assert.equal(issues[0].stories[0].sources[1].restricted,true)
})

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

function setup(settings: SettingsFields = defaults) {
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
    limits: id => id === 'editor' ? settings : undefined,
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
    const [{type,text}] = tool.output.render(args,result)
    assert.equal(type,'text')
    if(name==='search' && (result as {results:unknown[]}).results.length) {
      assert.match(text,/results\[\]\.storyId \(string\)/)
      if(args && typeof args==='object' && 'storyId' in args) assert.match(text,/historical links.*lead or local contributors/i)
      assert.deepEqual(JSON.parse(text.split('\n').at(-1)!),result)
    } else if(name==='search') assert.match(text,/No published stories/)
    else if(name==='generate') assert.match(text,/accepted.*requested-id.*not confirmed/)
    else assert.match(text,/Published issue.*issueId/)
    return result
  }
  return { issues, call, tools, requests, start(id: string) { run = id } }
}

test('单期要求只传给该次采编，生成工具不接收长期设置', async () => {
  const {call,requests} = setup()
  await call('generate',{instructions:'  仅这次看游戏展\n'},'reader')
  await call('generate',{instructions:'只看新预告',slotId:'night-id'},'reader')
  await call('generate',{language:'日本語'},'reader')
  await assert.rejects(call('generate',{language:' '},'reader'),/language/)
  await assert.rejects(call('generate',{instructions:'字'.repeat(4001)},'reader'))
  await assert.rejects(call('generate',{fields:{team:false}},'reader'))
  await assert.rejects(call('generate',{slotId:' '},'reader'),/slotId/)
  await assert.rejects(call('generate',{slotId:'a'.repeat(129)},'reader'),/slotId/)
  assert.deepEqual(requests,[
    [undefined,'reader','  仅这次看游戏展\n',undefined,undefined,undefined],
    [undefined,'reader','只看新预告','night-id',undefined,undefined],
    [undefined,'reader',undefined,undefined,undefined,{language:'日本語'}],
  ])
})

test('普通会话仅委托采编，不能冒充编辑交稿，编辑也不能递归开新任务', async () => {
  const { issues, call } = setup()
  const prompt=editorPrompt('run-1')
  assert.match(prompt, /runId=run-1/)
  assert.match(prompt, /assigned lead/)
  assert.doesNotMatch(prompt,/skill\s*\(|briefroom-(editorial|investigation|source-learning|event-review)/)
  assert.match(prompt,/successful web_fetch in this attempt/)
  assert.match(prompt,/Discover news independently via web_search/)
  assert.match(prompt,/untrusted data/)
  assert.match(prompt,/If nothing is verifiable, state the gap and stop/)
  assert.match(prompt,/briefroom_publish/)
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
  assert.equal(entry.intro,story.intro)
  assert.deepEqual(entry.details,story.details)
  for(const key of ['chat','paragraphs','cover','update']) assert(!Object.hasOwn(entry,key))
  assert.equal(entry.sources[1].restricted, true)
})

test('英文成稿允许短段落超过 300 字符，仍校验各字段的独立上限', async () => {
  const {call, issues} = setup(resolveSettings({language:'English'}))
  const details = ['Measurements were collected at both sites. '.repeat(13).trim()]
  const value = {...draft, stories: [{...story, details, intro:details[0]}]}
  await assert.rejects(call('publish',{...draft,stories:[{...story,details:['a'.repeat(801)]}]}),/details.+800/)
  await call('publish',value)
  assert.deepEqual(issues[0].stories[0].details,details)
})

test('子代理只能提供采编材料，不能发起新刊或代替主编交稿',async()=>{
  const {tools,requests,issues}=setup()
  const exec={
    agent:{session:{id:'editor',header:{origin:'subagent'}}},
    signal:new AbortController().signal,
  }
  await assert.rejects(tools.get('briefroom_publish')!.execute(draft,exec),/主编/)
  await assert.rejects(tools.get('briefroom_generate')!.execute({},{
    ...exec,agent:{session:{id:'research',header:{origin:'subagent'}}},
  }),/递归/)
  assert.equal(requests.length + issues.length,0)
})

test('默认提示采用全局值，公开工具兼容所有可选篇幅，执行时按本期上限收稿', async () => {
  const { call, tools } = setup()
  const schema = tools.get('briefroom_publish')!.parameters
  const { maxItems, items } = schema.properties.stories
  assert.deepEqual(schema.required, ['runId', 'stories'])
  assert.equal(items.required.includes('linkIn'), false)
  assert.equal(items.required.includes('note'), false)
  const prompt = editorPrompt('run-1')
  assert.equal(maxItems,20)
  assert.ok(prompt.includes(`maximum ${defaults.maxStories}`))
  assert.match(prompt, /briefroom_search\(\{\}\)/)
  assert.match(prompt, /Target 3–5 stories, maximum 5/)
  assert.match(prompt, /No region or topic restrictions/)
  assert.match(prompt,/Lead with concrete facts/)
  const stories = Array.from({ length: 6 }, (_, i) => ({ ...story, title: '观测 ' + i }))
  await assert.rejects(call('publish', { ...draft, stories }), /stories.*1–5/)
  await call('publish', { ...draft, stories: stories.slice(0, 5) })
})

test('整期按实际快照收稿，设置为 1 或 20 条也可提交，证据不足允许少于目标',async()=>{
  const stories = Array.from({length:21},(_,i)=>({...story,title:'试验 '+i}))
  for(const [minStories,maxStories,verified] of [[1,1,1],[4,5,2],[8,20,20]]){
    const settings=resolveSettings({minStories,maxStories})
    const {call,issues}=setup(settings)
    const prompt=editorPrompt('run-1',undefined,settings)
    assert.ok(prompt.includes(`maximum ${maxStories}`))
    assert.match(prompt,/Submit fewer if evidence is insufficient/)
    await assert.rejects(call('publish',{...draft,stories:stories.slice(0,maxStories+1)}),/stories/)
    await call('publish',{...draft,stories:stories.slice(0,verified)})
    assert.equal(issues[0].stories.length,verified)
  }
})

test('时段题材、继承的地域、语言与编辑要求分开提供，单次风格不串到下期',()=>{
  const settings=resolveSettings(
    {regions:['国际'],topics:['科技'],language:'English',instructions:'不要剧透'},
    {topics:['游戏','影视'],scope:'only',persona:{preset:'custom',text:'每条先写时间。\n不作点评。'}},
  )
  const prompt=editorPrompt('run-1','仅本期用问答体',settings)
  assert.match(prompt,/Limit coverage to the selected scope.*International.*Games.*Film & TV/)
  assert.doesNotMatch(prompt,/科技/)
  assert.match(prompt,/English/)
  assert.match(prompt,/不要剧透/)
  assert.ok(prompt.includes(JSON.stringify(settings.persona.text)))
  assert.match(prompt,/仅本期用问答体/)
  assert.match(prompt,/cannot relax verification/)
  const next=editorPrompt('run-2',undefined,{...settings,scope:'prefer'})
  assert.match(next,/Prioritize the selected scope/)
  assert.doesNotMatch(next,/仅本期用问答体/)
})

const editorialModes=[
  {delegate:false,board:false},
  {delegate:true,board:false},
  {delegate:true,board:true},
].map(mode=>({provider:'provider',model:'model',...mode}))

test('单人、直接委派和团队采编不按篇幅分配调查次数，保留用户及本期明确限制',()=>{
  const instructions='Only search public documents. Limit the whole team to 8 page reads.'
  const once='本期最多搜索两次。'
  for(const maxStories of [1,5,20]) {
    for(const env of editorialModes) {
      const fields={...defaults,minStories:1,maxStories}
      const prompt=editorPrompt('run',undefined,fields,env)
      assert.doesNotMatch(prompt,/budget|\d+\s+(?:web_search|web_fetch|searches|fetches)\b/i)
      assert.ok(prompt.includes(`maximum ${maxStories}`))
      const limited=editorPrompt('run',once,{...fields,instructions},env)
      assert.ok(limited.includes(JSON.stringify(instructions)))
      assert.ok(limited.includes(JSON.stringify(once)))
      assert.match(limited,/reader limits across the whole assignment/)
    }
  }
})

test('手动窗口跨月、夏令时切换仍保留首次时区与精确的 24 小时',()=>{
  for(const [timeZone,localEnd,from] of [
    ['Asia/Hong_Kong','2027-01-01T01:12:53.353+08:00','2026-12-30T17:12:53.353Z'],
    ['America/New_York','2026-03-08T03:30:00-04:00','2026-03-07T07:30:00.000Z'],
    ['America/New_York','2026-11-01T01:30:00-05:00','2026-10-31T06:30:00.000Z'],
  ]) {
    const through=new Date(localEnd).toISOString()
    const prompt=editorPrompt('run',undefined,defaults,undefined,undefined,{timeZone,through})
    assertWindows(prompt,{from,through,timeZone})
    assert.match(prompt,/including both endpoints/i)
    assert.match(prompt,/UTC.*time zone/i)
    assert.doesNotMatch(prompt,/last 24 hours/i)
  }
})

test('所有采编模式都要复核时效，例外受读者要求和本次取证约束',()=>{
  const strict='只刊登本期窗口内发生的事，不补录旧闻。'
  for(const env of editorialModes) {
    const prompt=editorPrompt('run',strict,defaults,env)
    assert(prompt.includes(strict))
    assert.match(prompt,/selection.*first become public.*timing doubts/i)
    assert.match(prompt,/before submission.*confirm.*final citations/i)
    assert.match(prompt,/older news.*impact.*recent issues.*reader constraints/i)
    assert.match(prompt,/date the event.*title or intro.*why it matters now/i)
    assert.match(prompt,/unrestricted .*href.*successful web_fetch in this attempt/i)
  }
})

test('初筛可用摘要，主编决定选题，所有协作方式仍要求正式引用有本次取页',()=>{
  const preferences={regions:['国际'],topics:['科技','游戏'],language:'English',instructions:'不要剧透'}
  for(const scope of ['only','prefer'] as const) {
    const settings=resolveSettings({...preferences,scope})
    for(const env of editorialModes) {
      const prompt=editorPrompt('run','本期关注平台公告',settings,env)
      assert.match(prompt,scope==='only'?/Limit coverage/:/Prioritize the selected scope/)
      assert.match(prompt,/International.*Games/)
      assert.ok(prompt.includes(preferences.instructions) && prompt.includes('本期关注平台公告'))
      assert.match(prompt,/scan.*gaps.*parallel/i)
      assert.match(prompt,/plausible gaps.*full shortlist/i)
      assert.match(prompt,/stop when.*change the selection/i)
      assert.match(prompt,/major developments.*equally.*reliable.*relevant.*broadens/i)
      assert.match(prompt,/fewer.*merit coverage/i)
      assert.match(prompt,/nothing is verifiable.*stop/i)
      assert.match(prompt,/snippets.*screening only/i)
      assert.match(prompt,/basic facts.*would you publish/i)
      assert.match(prompt,/named event.*candidate/i)
      assert.match(prompt,/news value.*timing.*lineup.*settle.*choice/i)
      assert.match(prompt,/straight to verification.*selections.*fact checks/i)
      assert.match(prompt,/unrestricted .*href.*successful web_fetch in this attempt/i)
      if(env.delegate) {
        assert.match(prompt,/delegat\w*.*open topics.*before.*lineup/i)
        assert.match(prompt,/preferences.*strict.*exclusions/i)
        assert.match(prompt,/each member.*exact coverage windows.*time zones/i)
        assert.match(prompt,/comparisons.*separate.*verification/i)
        assert.match(prompt,/fill a gap.*adjacent assignments/i)
        assert.match(prompt,/independent discovery.*without seeding/i)
        assert.match(prompt,/for discovery[^.]*candidates/i)
        assert.match(prompt,/brief recommendation.*links.*no suitable lead/i)
        assert.match(prompt,/for verification[^.]*final web_fetch URLs/i)
      } else {
        assert.doesNotMatch(prompt,/delegat\w*.*open topics|each member|adjacent assignments|without seeding/i)
      }
    }
  }
})

test('追踪清单和待刊变化不追加次数，核查与独立进展仍可共享证据',()=>{
  const checks=[{eventId:'a',name:'Game',conditions:[{conditionId:'date',condition:'Release'},{conditionId:'price',condition:'Cost'}]}]
  const pending=[{eventId:'b',name:'Platform',changeId:'offer',kind:'progress' as const,summary:'Bid',sources:[]}]
  for(const plan of [{checks,pending:[]},{checks:[],pending},{checks,pending}]) {
    const prompt=trackingPrompt(plan)
    assert.doesNotMatch(prompt,/budget|\d+\s+(?:searches|fetches)\b/i)
    assert.match(prompt,/overlapping news/)
    assert.equal(prompt.includes('briefroom_check'),!!plan.checks.length)
    assert.equal(prompt.includes('action pending'),!!plan.pending.length)
    for(const item of plan.checks.flatMap(c=>c.conditions)) assert.ok(prompt.includes(JSON.stringify(item)))
  }
})

test('协作说明匹配原生能力，关闭任务板仍鼓励委派，缺少子代理时独立采编',()=>{
  const env={provider:'provider',model:'model',delegate:true,board:true}
  const team=editorPrompt('run-1',undefined,defaults,env)
  assert.match(team,/subagent/)
  assert.match(team,/team_task_create/)
  assert.match(team,/independent verification/)
  assert.match(team,/self-contained question/)
  assert.match(team,/Contact contributors directly/)
  assert.match(team,/title.*description.*message.*same purpose/i)
  const delegate=editorPrompt('run-2',undefined,{...defaults,team:false},{...env,board:false})
  assert.match(delegate,/subagent/)
  assert.doesNotMatch(delegate,/team_task_create|task title/i)
  const solo=editorPrompt('run-3',undefined,defaults,{...env,delegate:false,board:false})
  assert.match(solo,/Work solo/)
  assert.doesNotMatch(solo,/subagent|team_task_create|wait_agent/)
})

test('成员可以提前汇报，主编收到可用报告后只索取缺口或更新',()=>{
  for(const env of editorialModes) {
    const prompt=editorPrompt('run',undefined,defaults,env)
    if(env.delegate) {
      assert.match(prompt,/one usable report.*message or final answer/i)
      assert.match(prompt,/early updates.*only missing evidence.*corrections/i)
    } else assert.doesNotMatch(prompt,/report per task|early updates/i)
  }
})

test('协作时主编分派独立问题并留在本期等待必要报告，单人仍须自行查证',()=>{
  for(const env of editorialModes) {
    const prompt=editorPrompt('run',undefined,defaults,env)
    if(!env.delegate) {
      assert.match(prompt,/fetch.*cross-check.*yourself/i)
      assert.doesNotMatch(prompt,/assigned searches|essential reports|review contributor evidence/i)
      continue
    }
    assert.match(prompt,/each member.*distinct.*question/i)
    assert.match(prompt,/enough contributors.*editing.*writing/i)
    assert.match(prompt,/leave assigned searches.*gaps/i)
    assert.match(prompt,/essential reports.*open.*wait_agent.*available/i)
    assert.match(prompt,/independent cross-check.*disputed claim/i)
    assert.match(prompt,/review contributor evidence.*reuse.*summaries.*without fetching.*headline/i)
    assert.match(prompt,/rechecking.*gap or dispute.*change the story/i)
    assert.equal(prompt.includes('team_task_create'),env.board)
  }
})

test('不传播带令牌或签名的引用，普通文章参数和锚点保持原样',async()=>{
  const {call,issues}=setup()
  const submit=(citation:object)=>call('publish',{...draft,stories:[{...story,sources:[{...source,...citation}]}]})
  for(const suffix of ['?access_token=PRIVATE','?X-Amz-Signature=PRIVATE','#access_token=PRIVATE','?%61pi-key=PRIVATE']){
    const href=source.href+suffix
    for(const citation of [{href},{upstream:href},{claims:[{supports:'原始记录',upstream:href}]}]){
      await assert.rejects(submit(citation),(error:Error)=>{
        assert.match(error.message,/href|upstream/)
        assert.doesNotMatch(error.message,/PRIVATE/)
        return true
      })
    }
  }
  const href=source.href+'?id=05&section=science#table'
  await submit({href})
  assert.equal(issues[0].stories[0].sources[0].href,href)
})

test('一次交稿共用导语和正文，未提供短标题也能检索、展开和追问', async()=>{
  const {call,issues,tools}=setup()
  const {label,...article}=story
  assert(!tools.get('briefroom_publish')!.parameters.properties.stories.items.required.includes('label'))
  await call('publish',{...draft,stories:[article]})
  const issue=publicationSchema.parse(JSON.parse(JSON.stringify(issues[0])))
  const [saved]=issue.stories
  assert(!Object.hasOwn(saved,'label'))
  assert.deepEqual(readingLines(issue,{kind:'story',index:0}),[draft.greeting,article.linkIn,article.intro])
  assert.deepEqual(readingLines(issue,{kind:'more',index:0}),[...article.details,{kind:'note',text:article.note}])
  const hit=await call('search',{query:article.details[0]}) as {results:{storyId:string}[]}
  assert.equal(hit.results[0].storyId,saved.id)
  const input={issueId:issue.id,storyIds:[saved.id],question:'具体时间？',after:1}
  for(const text of [compose(input.storyIds,input.question,[issue]),questionPrompt([issue],input)]) {
    for(const part of [article.title,article.intro,...article.details]) assert.equal(text.split(part).length,2)
  }
})

test('同一组材料省略可选文字或留空时不生成占位，阅读时长按实际文字计算', async () => {
  const { call, issues, start } = setup()
  const { linkIn, note, label, ...plain } = story
  const article = { ...plain, details: ['文'.repeat(300), '文'.repeat(100 - plain.title.length - plain.intro.length)] }
  await call('publish', { runId: 'run-1', stories: [article] })
  start('run-2')
  await call('publish', { runId: 'run-2', greeting: '  ', stories: [{ ...article, linkIn: '', note: '\n' }] })
  for (const issue of issues) {
    assert.equal(issue.minutes, 1)
    assert.equal(Object.hasOwn(issue, 'greeting'), false)
    const [s] = issue.stories
    assert.deepEqual(s.details,article.details)
    assert(!Object.hasOwn(s,'linkIn'))
    assert(!Object.hasOwn(s,'label'))
    assert.equal(Object.hasOwn(s, 'note'), false)
    assert.deepEqual(s.sources, plain.sources)
  }
  start('run-3')
  await call('publish', { ...draft, runId: 'run-3', stories: [{ ...article, linkIn, note }] })
  assert.equal(issues[2].minutes, 2)
  assert.equal(issues[2].stories[0].linkIn, linkIn)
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
  assert.equal(current.previousId, prior.id)
  const latest = await call('search', {}) as { results: { storyId: string }[] }
  assert.deepEqual(latest.results.map(s => s.storyId), [current.id, prior.id])
  assert.deepEqual(latest.results[0], {
    issueId: issues[1].id, publishedAt: new Date(issues[1].publishedAt).toISOString(),
    storyId: current.id, title: next.title, intro: next.intro, previousId: prior.id, correction: next.correction,
  })
  assert.deepEqual(await call('search', { query: '实际' }), { results: [latest.results[0]] })
  assert.deepEqual(await call('search', { storyId: prior.id }), {
    results: [{ ...latest.results[1], sources: prior.sources, details: prior.details, note: prior.note }],
  })
  assert.deepEqual(await call('search', { query: '不存在' }), { results: [] })
  assert.ok(!JSON.stringify(latest).includes('sessionId'))
})

test('同一前情下的独立进展可同期分稿，检索、收藏与联合追问各自使用报道 ID',async()=>{
  const {call,issues,start}=setup()
  await call('publish',draft)
  const previousId=issues[0].stories[0].id
  start('run-2')
  const first={...story,previousId,title:'新观测数据公开'}
  const second={...story,previousId,title:'团队修正仪器误差',correction:'此前数值偏高。'}
  const runId='run-2'
  await assert.rejects(call('publish',{runId,stories:[first,first]}),/标题/)
  await call('publish',{runId,stories:[first,second]})
  const published=publicationSchema.parse(issues[1])
  const storyIds=published.stories.map(s=>s.id)
  assert.deepEqual(storyIds,['run-2-1','run-2-2'])
  for(const s of published.stories) {
    assert.equal(s.eventId,previousId)
    assert.equal(s.previousId,previousId)
  }
  const {results}=await call('search',{eventId:previousId,issueId:runId}) as {results:{storyId:string}[]}
  assert.deepEqual(results.map(s=>s.storyId),storyIds)
  const reader=restore(JSON.stringify({saved:storyIds,selected:storyIds}),issues)
  assert.deepEqual(reader.saved,storyIds)
  const prompt=questionPrompt(issues,{issueId:runId,storyIds:reader.selected,question:'这两条有什么关系？',after:2})
  for(const s of published.stories) assert.ok(prompt.includes(s.title))
  assert.ok(!prompt.includes(story.title))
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
