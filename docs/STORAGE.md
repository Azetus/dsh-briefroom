# Briefroom 持久化数据

本文按 `dsh-briefroom` 0.1.0（当前工作树）的写入与读取逻辑整理。查工具参数、回执及调用权限请看 [工具说明](TOOLS.md)。维护存储结构时，先对照各节链接中的 Zod 校验，再检查实际写入路径。页面与工具拿到的对象可能经过裁剪、合并或补算。

## 存储位置与类型约定

插件通过 DSH 的 `storageDomain` 打开六个域，格式版本均为 `1`。下面的键均指域内逻辑键。JSON 后端的根目录由 DSH 配置，其他后端可用不同的物理布局。

| 域 | 布局 | 全局值或表 | 记录键 | 保存内容 |
| --- | --- | --- | --- | --- |
| `briefroom` | `per-record` | `issues` | `runId` | 正式刊 `Published` |
| `briefroom` | `per-record` | `jobs` | 固定 `editor` | 最新一次采编 `Job` |
| `briefroom` | `per-record` | `exchanges` | 追问请求 ID | 一问一答 `Exchange` |
| `briefroom_settings` | 默认 `single` | `global` | 单例 | 全局配置和时段 `SettingsDocument` |
| `briefroom_deliveries` | `per-record` | `receipts` | 原生任务与发生时间的摘要 | 一次投递 `Receipt` |
| `briefroom_events` | 默认 `single` | `global` | 单例 | 事件、追踪与核查 `EventState` |
| `briefroom_library` | `per-record` | `global` | 单例 | 阅读与记忆偏好 `Preferences` |
| `briefroom_library` | `per-record` | `progress` | 期次 ID | 该期阅读进度 `ReadingProgress` |
| `briefroom_library` | `per-record` | `interests` | 固定 `recent` | 个性化观察和推断 `MemoryRecord` |
| `briefroom_sources` | `per-record` | `memory` | 固定 `state` | 整份来源记忆 `SourceState` |

DSH 0.4.0-rc.1 的 JSON 后端用 `<域>.json` 保存 `single` 单元，外层为 `{unit: {name: string, version: number}, global: T, tables: {}}`。本插件的两个此类域均无表。`per-record` 的单例位于 `<域>/global.json`，表记录位于 `<域>/<表>/<键>.json`，外层为 `{version: number, record: T}`。以下均描述内层业务值 `T`。各业务对象内的 `version` 用于并发控制，和外层格式版本分开计数。

- `field?: T` 表示该键可以省略。`null` 仅在明确列出时有效。`Partial<T>` 允许省略 `T` 的任一顶层字段，`A & B` 表示同时具有两组字段。
- `T[]` 是数组，`[A, B]` 是固定长度的二元组。`Record<string, T>` 用字符串作键。带引号的值和 `true` 为字面量。
- `Millis` 是 `number`，表示 Unix 毫秒时间戳。`ISO` 是带日期和时区的时间字符串。部分宿主回传时间只按 `string` 校验。时长、序号、计数和版本均使用 `number`。
- 身份与引用键为 `string`。采编的 `runId` 对应一份简报，`attemptId` 标识其中一次尝试，`sessionId` 标识 DSH 会话。它们的生命周期不同。

## 1. `briefroom` · 正式刊、采编与追问

[存储定义](../src/host/storage.ts) · [交稿转换](../src/host/editor.ts) · [写入与恢复](../src/host/newsroom.ts) · [共享类型](../src/shared.ts)

### 正式刊与报道

`issues` 中的 `Published.id`、`Published.runId` 和表键相同。出刊成功以写入正式刊为准，重复提交及重启恢复据此判断。`sessionId` 指向主编。`settingsVersion` 记录生成时的配置版本，`language` 记录解析后的简报语言。`readAt` 是首次标记该期已读的时间。

```ts
type Published = {
  id: string
  runId: string
  sessionId: string
  publishedAt: Millis
  readAt?: Millis
  settingsVersion?: number
  slotId?: string
  language?: string
  environment?: EditionEnvironment
  coverage?: Coverage[]
  edition: string
  date: string
  day: string
  greeting?: string
  minutes: number
  stories: Story[]
}

type Story = {
  id: string
  eventId?: string
  changeId?: string
  changeIds?: string[]
  topic: string
  title: string
  label: string
  intro: string
  chat: {linkIn?: string, opener: string, follow: string, details: string[]}
  paragraphs: string[]
  note?: string
  cover: 'moon' | 'chip' | 'marsh' | 'city' | 'books' | 'peaks'
  questions: [string, string]
  sources: StorySource[]
  link?: {id: string, label: string}
  update?: string
  correction?: string
}
```

- `edition` 为时段名或内置早午晚刊名，`date`、`day` 为当时生成的日期和星期文案。客户端可用 `publishedAt` 本地化显示。`greeting` 是可选开场，`minutes` 是估算阅读分钟数。`stories` 至少一条，数组顺序就是阅读顺序。
- 报道 ID 由 `runId`、连字符和从 1 开始的序号组成。`eventId` 是出刊时的事件归属。`changeId` 与 `changeIds` 均可省略。关联待刊进展时二选一，指向实际报道的一条或多条核查记录。仅归入同一事件不会消耗待刊变化。
- `topic` 为题材，`label` 为引用短标题。当前写入会把 `title`、`intro` 和详情同时放入 `chat.opener`、`chat.follow`、`chat.details`，详情也写入 `paragraphs`。`linkIn` 是过渡语，`note` 是补充说明，`questions` 为两个推荐问题。新稿的 `cover` 固定为 `city`。
- `link.id` 指向前情报道，`link.label` 是回看按钮文案。有前情时 `update` 保存导语，`correction` 另存勘误内容。

### 引用

[引用字段定义](../src/host/source-notes.ts)。正式刊来源和事件核查注释共用 `Citation`。文章层面的说明与单项事实归属可同时存在。

```ts
type EvidenceRole = 'primary' | 'independent' | 'relay' | 'commentary'
type Citation = {
  reading?: 'full' | 'partial' | 'title' | 'blocked'
  role?: EvidenceRole
  supports?: string
  upstream?: string
  claims?: {supports: string, roles?: EvidenceRole[], upstream?: string}[]
}
type StorySource = Citation & {
  publisher: string
  title: string
  href?: string
  restricted?: boolean
}
```

`publisher` 和 `title` 对应实际引用页面。存储层允许省略 `href`，新交稿要求 HTTP(S) 地址。`restricted` 标识受限来源。`reading` 区分全文、部分正文、仅标题和无法访问。`role` 与 `claims[].roles` 区分一手、独立、转述和评论。`supports` 说明内容、归属和局限。`upstream` 只保存具体上游链接，链接存在不保证已经核实。交稿时提交的渠道线索和调查经验由来源记忆另行处理。

### 运行记录

`jobs/editor` 保存当前或最近一次采编。重试保留 `id` 并更换 `attemptId`。`exchanges` 复用任务字段，以独立请求 ID 为键，同一期的追问可复用 DSH 问答会话。重启时，未结束的采编按已刊记录恢复，追问可从原生会话恢复答案。

```ts
type Job = {
  id: string
  attemptId?: string
  sessionId?: string
  instructions?: string
  configuration?: EditionConfiguration
  environment?: EditionEnvironment
  memberCount?: number
  pageCount?: number
  startedAt: Millis
  endedAt?: Millis
  error?: string
  status: 'starting' | 'running' | 'searching' | 'waiting' | 'approval'
        | 'completed' | 'cancelled' | 'failed'
}
type EditionConfiguration = {
  version: number
  slotId?: string
  slotName?: string
  fields: SettingsFields
  coverage?: Coverage[]
}
type EditionEnvironment = {
  provider: string
  model: string
  effort?: string
  delegate: boolean
  board: boolean
  notice?: string
}
type Origin = 'manual' | 'edited' | 'suggestion' | 'unknown'
type Exchange = Job & {
  issueId: string
  storyIds: string[]
  focusId?: string
  question: string
  answer: string
  after: number
  origin?: Origin
  memoryVersion?: number
}
```

- `instructions` 是本期要求。`configuration` 保存采编启动时的设置版本、时段身份、名称和生效配置，排除未启用的自定义文风草稿。`coverage` 见第 3 节。`environment` 记录实际模型提供方、模型、思考档位、可否委派、团队看板状态及能力受限提示。
- `memberCount` 和 `pageCount` 分别记录成员数量、已取页的去重计数。工具名不随作业持久化。符合学习条件的追问在内存中标记是否调用过管理工具，仅在无显式观察时抑制兜底信号，追问结束即丢弃。运行时用于定位审批的 `approvalSessionId` 不在 `Job` 存储定义中。
- `issueId` 为当前期次，`storyIds` 为明确选中的报道，`focusId` 为没有显式选择时的焦点报道。`after` 是提问前的阅读轮次数。`origin` 区分手写、修改推荐、直接选择推荐和来源未知。`memoryVersion` 是提问时的个性化偏好版本，决定回答完成后能否写入观察。完整问答在 `exchanges`，兴趣记录只保存关联和简短观察。

## 2. `briefroom_settings` · 全局设置与时段

[存储定义与校验](../src/host/settings.ts) · [默认值与继承](../src/settings.ts) · [原生任务同步](../src/host/schedule-bridge.ts)

```ts
type SettingsDocument = {
  version: number
  global: Partial<SettingsFields>
  slots: SettingsSlot[]
}
type SettingsFields = {
  model: {provider: string, model: string} | null
  effort: string | null
  team: boolean
  language: string
  minStories: number
  maxStories: number
  regions: string[]
  topics: string[]
  scope: 'prefer' | 'only'
  instructions: string
  persona: {
    preset: 'concise' | 'analysis' | 'casual' | 'dialogue' | 'custom'
    text: string
    customText?: string
  }
}
type SettingsSlot = {
  id: string
  name: string
  time: string
  timeZone: string
  days: number[]
  overrides: Partial<SettingsFields>
  schedule?: ScheduleBinding
}
type ScheduleBinding = {
  id: string
  workspaceId?: string
  enabled: boolean
  nextAt?: ISO
  updatedAt?: string
  lastAt?: string
  lastOccurrence?: string
  failure?: 'missing' | 'workspace_missing' | 'detached'
          | 'directory_missing' | 'directory_unavailable' | 'unreadable'
  problem?: string
  missing?: boolean
  deliveryError?: string
}
```

- 初始 `version` 为 0，`global` 为空对象，`slots` 为空数组。依次应用内置值、全局设置、时段覆盖和单期覆盖。缺省字段沿用上层设置，数组与对象整体覆盖。`model` 或 `effort` 为 `null` 时使用宿主默认值。`team` 表示允许使用团队看板，实际能力见 `EditionEnvironment`。
- `language` 为出刊语言，`auto` 跟随 DSH。篇幅范围是 1 至 20，最小值不得大于最大值。`regions` 和 `topics` 各最多 24 项，`prefer` 优先覆盖、`only` 限定范围。`instructions` 为编辑要求。自定义文风取 `persona.text`，内置预设通常保存空文本，`customText` 可保留切回预设后尚未启用的草稿。
- 最多 20 个时段，`id` 在文档内唯一。`time` 用 `HH:mm`，`timeZone` 为 UTC 或 IANA 时区，`days` 为去重的 1 至 7，周一为 1。没有 `schedule` 表示草稿。
- `schedule.id` 指向原生任务，`workspaceId` 指向目标工作区。`nextAt` 为下次计划时间，`updatedAt` 用于检测原生修改，`lastAt` 为最近一次确认送达时间，`lastOccurrence` 为该次原计划时间。`failure`、`problem` 和 `missing` 表示同步故障类型、说明与任务缺失标志。`deliveryError` 可提示逾期未确认。时段绑定与投递记录分开保存，模型目录和页面的 `deliveries` 汇总按需生成。

## 3. `briefroom_deliveries` · 定时投递

[投递识别](../src/host/schedule-gate.ts) · [回执与覆盖窗口](../src/host/deliveries.ts)

`receipts` 的键为 `[taskId, Date.parse(scheduledAt)]` 经 JSON 序列化后的 SHA-256 十六进制摘要。未经确认的失败诊断使用 `['diagnostic', messageId]` 的同类摘要，避免占用真实投递的键。

```ts
type Receipt = {
  taskId: string
  slotId: string
  scheduledAt: string
  sessionId: string
  messageId: string
  manual: boolean
  receivedAt: Millis
  runId: string
  status: 'queued' | 'running' | 'published' | 'cancelled' | 'failed'
  error?: string
  unconfirmed?: boolean
  window?: {scope: string, from: ISO}
}
type Coverage = {
  slotId: string
  taskId: string
  scheduledAt: string
  timeZone: string
  scope: string
  from: ISO
  through: ISO
}
```

- `taskId` 和 `slotId` 分别指向原生任务与插件时段。`scheduledAt` 是此次原生投递的计划时刻，`sessionId` 和 `messageId` 指向接收会话及消息。`manual` 标识手动运行原生任务。`receivedAt` 为插件接收时刻，`unconfirmed` 标识未经确认的诊断。
- 兼容的逾期投递可共享 `runId`。`window` 只记初始范围下界。`Coverage` 写入采编配置及正式刊，每项描述时区和实际区间。只有正式刊的 `coverage` 才能推进已经覆盖的上界 `through`。
- 两处 `scope` 都是对排序后的地域数组、排序后的题材数组、范围模式和编辑要求组成的数组进行 JSON 序列化后求得的 SHA-256 十六进制摘要。覆盖历史按时段与摘要匹配。

## 4. `briefroom_events` · 事件时间线

[事件存储](../src/host/events.ts) · [条件编辑](../src/host/event-actions.ts) · [核查、退避和修订](../src/host/event-plan.ts)

```ts
type EventState = {
  version: number
  events: NewsEvent[]
  assignment?: {runId: string, events: {eventId: string, conditions: Follow[]}[]}
}
type NewsEvent = {
  id: string
  name: string
  aliases: string[]
  follows: Follow[]
  checks: EventCheck[]
  stories: EventStory[]
}
type Follow = {
  id: string
  condition: string
  status: 'active' | 'paused' | 'stopped'
  priority: 'normal' | 'high'
  slotId?: string
  intervalDays?: number
  milestone?: ISO
  until?: ISO
  createdAt: Millis
  nextAt: Millis
  lastCheckedAt?: Millis
  unchangedCount: number
}
type EventCheck = {
  id: string
  runId: string
  checkedAt: Millis
  conditionIds: string[]
  conditionLabels?: string[]
  kind: 'baseline' | 'unchanged' | 'repost' | 'progress' | 'met' | 'correction' | 'failed'
  summary: string
  delta?: string
  unresolved?: string
  sources: string[]
  notes?: (Citation & {href: string})[]
  noteDigest?: string
  replaces?: string
  pending: boolean
  pendingFor?: string[]
  reportedStoryId?: string
}
type EventStory = {
  storyId: string
  issueId: string
  title: string
  topic: string
  publishedAt: Millis
  previousId?: string
  correction?: string
}
```

- 全局初始版本为 0，事件列表为空。`assignment` 保存可重试一期的原始指派及条件快照，用来核对重试、修订和用户编辑。仅保留该快照时无需推进读者看到的事件版本。
- 事件含名称、别名、多条追踪条件、核查和已刊报道索引。每个 `Follow.id` 标识一条条件。`slotId` 可限定时段，`intervalDays` 可覆盖自动退避，`milestone` 与 `until` 为目标节点和截止时间。`nextAt` 控制下次核查，`unchangedCount` 记录连续未变化或重复报道的次数。
- `EventCheck.id` 是一次核查的 ID，产生待刊变化时也用作 `changeId`。`conditionIds` 与同序 `conditionLabels` 保存当时的条件和文字。`pendingFor` 为仍适用的条件子集，缺省时沿用原集合。`replaces` 指向本期被修订的核查。`progress`、`met`、`correction` 可成为待刊变化，`pending` 表示尚待报道。刊出后写入 `reportedStoryId`。
- `summary` 为已核实事实或失败说明，`delta` 记录变化，`unresolved` 记录未决问题。`sources` 保存 URL，`notes` 可按 `href` 关联引用说明。`noteDigest` 用于比对核查中额外的来源学习字段，避免把整份学习数据复制进时间线。
- `EventStory` 只存报道索引、前情 ID 和更正说明。事件拆分后的归属以当前索引为准。交稿先保存整期，之后更新事件索引。若后者失败，仍可根据已刊记录补齐缺失的索引。

## 5. `briefroom_library` · 阅读与个性化

[书库与偏好](../src/host/library.ts) · [观察和兴趣](../src/host/interests.ts) · [回顾与归纳](../src/host/interest-review.ts) · [记忆会话](../src/host/memory-manager.ts)

### 偏好和阅读进度

```ts
type Preferences = {
  version: number
  enabled: boolean
  followSaved: boolean
  excluded: string[]
  clearedAt: Millis
  imported: string[]
  current?: string
  saved: {storyId: string, at: Millis, passive?: boolean}[]
  later: string[]
  reviewer?: ReviewerRecord
}
type ReviewerRecord = {
  sessionId?: string
  status: 'idle' | 'waiting' | 'running' | 'stopped' | 'failed'
  lastReviewedAt?: Millis
  replaceNext?: boolean
  requestId?: string
  issueId?: string
  provider?: string
}
type Place = {
  issueId: string
  index: number
  view: 'story' | 'overview' | 'finish' | 'saved'
}
type Turn = {kind: 'story' | 'next' | 'more' | 'finish', index: number}
type ReadingContext = {finished: boolean, replyTo?: number}
type ReadingProgress = {place: Place, thread: Turn[], context?: ReadingContext}
```

- `enabled` 和 `followSaved` 默认均为 `true`，分别控制个性化和从收藏发现后续。`excluded` 保存排除的兴趣，`clearedAt` 初始为 0，清空后可阻止更早的收藏重新进入线索。`version` 为偏好修订号，阅读进度和回顾会话状态有各自的写入路径。
- `current` 为当前期次 ID，`saved` 为按报道保存的收藏和时间，`passive` 为真时不参与线索推荐。`later` 存稍后阅读的报道 ID，`imported` 存已处理的浏览器导入标识。
- `reviewer` 绑定 DSH 记忆会话。`requestId` 标识自动回顾请求，`issueId` 指向触发期次，`provider` 用于判断能否复用原会话。`lastReviewedAt` 记录成功保存时间，`replaceNext` 请求下次换用新会话。
- `progress` 按期次存当前位置、阅读轮次和上下文。`index` 与 `replyTo` 使用从 0 开始的报道下标，允许 0 至 999，`thread` 最多 2,001 项。`story`、`next`、`more`、`finish` 分别表示展示报道、主动切换下一条、展开和读完。`finished` 标记已到末尾，`replyTo` 指向展开的报道。文字内容由已刊报道与问答记录还原。

### 个性化记忆

`interests/recent` 把观察、兴趣和证据关联保存在一条记录中。当前读取逻辑也接受旧观察数组。`LegacySignal` 列出了两种格式共有的字段。

```ts
type MemoryRecord = Learning | LegacySignal[]
type Learning = {
  signals: Evidence[]
  items: Inference[]
  exposures?: Exposure[]
  receipt?: {requestId: string, at: Millis}
}
type LegacySignal = {
  kind: 'more' | 'question' | 'skip'
  storyId: string
  topic: string
  at: Millis
  corrected: boolean
}
type Evidence = LegacySignal & {
  id: string
  issueId: string
  exchangeId?: string
  observation?: string
  origin?: Origin
  reviewedAt?: Millis
  related?: string
  context?: 'tracked' | 'saved_lead' | 'suggestions_seen'
  acceptedExpansion?: true
  resolved?: true
  historyOnly?: true
}
type Inference = {
  id: string
  version: number
  topic: string
  refs: string[]
  against: string[]
  stage?: 'observation' | 'short' | 'long'
  corrected?: boolean
  reviewedAt?: Millis
  migratedUntil?: Millis
  archive?: {
    at: Millis
    angle: string
    topics: string[]
    historyOnly?: true
    exclusions?: string[]
  }
}
type Exposure = {
  issueId: string
  at: Millis
  savedStories: string[]
  suggested?: boolean
  presented?: string[]
}
```

- `Evidence` 记录一次展开、追问或跳过。`storyId` 和 `issueId` 定位报道，`exchangeId` 对应追问。`topic` 为题材标签，`observation` 为简短观察，`origin` 与问答来源共用。`related` 可指向待复核的已有兴趣。`corrected` 标明用户已纠正，`reviewedAt` 记录复核时间。追问的 `shortInterest` 用于创建或关联兴趣，观察行不重复存它。
- `context` 区分报道了追踪变化、匹配收藏线索、该期提供过兴趣建议。`acceptedExpansion` 标记被接纳的展开依据，`resolved` 标记已解除的反证，`historyOnly` 标记仅供历史参考的观察。
- `Inference.topic` 为归纳后的兴趣描述，`version` 是该条兴趣的正整数版本。`refs` 和 `against` 保存支持与反对它的观察 ID，`corrected` 保护用户修订。`stage` 为观察、短期或长期，旧记录可能尚无阶段，`migratedUntil` 为旧记录保留期限。最近有效支持时间和过期时间按证据计算，单次复核不会延长寿命。
- `archive` 保存长期兴趣在原始观察过期后的摘要，保留时间、角度、最多 16 个题材和最多 50 个适用的排除项，`historyOnly` 表示不能据此续期。摘要不保留原报道、追问或来源 ID。
- `Exposure` 按期记录建议与展示背景。`savedStories` 是入选报道中匹配收藏线索的 ID，`presented` 是逐条阅读光标曾定位的报道 ID。`suggested: false` 表示只记录了阅读展示，正常记录过建议的期次可省略该键。获得展示机会不代表实际阅读。
- `receipt` 与归纳结果一起保存，记录最近一次已提交回顾的请求 ID 和时间，避免重复应用。页面上的推荐资格、原因列表和待回顾数量按需计算。

观察与展示各最多 300 条，按最近 30 天筛选。兴趣最多 60 条。观察、短期与长期的保留窗口分别为 30、7、180 天。关闭个性化后暂停学习和使用推断。清空会重置推断记录并解除记忆会话关联，保留阅读进度、收藏、正式刊、事件追踪和 DSH 会话历史。

## 6. `briefroom_sources` · 来源记忆

[存储定义与清理](../src/host/source-store.ts) · [渠道识别](../src/host/source-identity.ts) · [来源学习](../src/host/source-learning.ts) · [观察采集](../src/host/source-observations.ts) · [调查经验](../src/host/source-experience.ts)

### 全局状态与渠道

```ts
type SourceState = {
  version: number
  generation: number
  enabled: boolean
  channels: Channel[]
  unassigned: Visit[]
  methods: Insight[]
  batches: string[]
}
type Channel = {
  id: string
  name: string
  publisher?: string
  kind?: string
  inactive: boolean
  at: Millis
  aliases: string[]
  identifiers: string[]
  account?: string
  topics: string[]
  visits: Visit[]
  insights: Insight[]
  lastSuggested?: Millis
}
```

- `memory/state` 默认启用，独立于个性化。`version` 随存储更新递增。管理操作还会推进 `generation`，令使用旧状态的待处理学习批次失效。`batches` 保存最近 128 个已处理批次的指纹，由 `runId` 和 `attemptId` 计算。
- `channels` 最多 120 个。`name` 为渠道名，`publisher` 是所属发布机构。`kind` 按字符串保存，渠道提示支持 `site`、`section`、`account`、`community`、`repository`、`other`。`inactive` 标记停用。`at` 为最近确认身份的时间，`lastSuggested` 为最近被推荐给主编的时间。
- `identifiers` 最多 8 个规范化的公开身份链接，`account` 是对 `[host, accountId]` 进行 JSON 序列化得到的字符串。`aliases` 最多 12 个别名，`topics` 最多 12 项相关题材。渠道合并时移动观察，经验仍引用观察 ID。

### 访问观察与采用关联

```ts
type Visit = {
  id: string
  runId: string
  at: Millis
  tool: 'web_search' | 'web_fetch'
  outcome: 'success' | 'empty' | 'http_error' | 'tool_error'
  url?: string
  requested?: string
  host: string
  position?: number
  publishedAt?: string
  elapsedMs?: number
  statusCode?: number
  truncated?: boolean
  textLength?: number
  errorCode?: string
  refs: VisitRef[]
  language?: string
  region?: string
  reading?: string
  revisited?: boolean
}
type VisitRef = {
  runId: string
  storyId?: string
  eventId?: string
  checkId?: string
  title?: string
  candidates: string[]
}
```

- 每个搜索命中可生成一条观察。`id` 由尝试、会话、激活、调用序号和命中位置生成指纹。`at` 是观察时间。`position` 为从 1 开始的搜索排名，`publishedAt` 为命中项提供的发布时间。`elapsedMs` 为毫秒耗时，`statusCode` 为 HTTP 状态码，`truncated` 表示工具输出截断，`textLength` 为文本长度，`errorCode` 为受限错误码。
- `url` 和 `requested` 分别为访问目标和原始请求地址的精简值，移除查询串与片段，超长时只留地址源。`host` 在没有可识别 URL 时可以为空。`language`、`region` 和 `reading` 是本次材料的注释。`revisited` 表示推荐该渠道后出现了新的访问。
- `refs` 关联采用该材料的报道或事件核查，`title` 可保存引用标题。`candidates` 指向本次同一 URL 的候选访问 ID。一条采用记录只挂在一个代表访问上。没有充分身份依据的观察放入 `unassigned`。
- 来源记忆不保存网页正文、搜索词、原始工具参数或 Search/Fetch 提供方。已刊引用和核查证据按各自结构保留实际链接。DSH 的原生工具调用历史由宿主管理。

### 渠道经验与通用调查方法

```ts
type Insight = {
  id: string
  text: string
  visits: string[]
  revision?: number
  reason?: string
  technique?: {
    when: string
    approach: string
    limitation?: string
    tags?: string[]
  }
  groups?: string[][]
  checks?: Record<string, string[]>
  method?: {when: string, compare: string, against: string}
}
```

- `Channel.insights` 为该渠道的经验，`SourceState.methods` 为通用方法。`text` 保存经验正文或通用方法的组合文本。`technique` 分别保存适用情境、方法、局限和标签。`method` 是当前仍支持的旧式比较方法，字段表示情境及两种对照材料类型。`revision` 缺省按 1 处理，`reason` 为修订说明。
- `visits` 为去重的观察 ID。`groups` 中一组所需的观察必须同时有效，不同组可以独立支持该经验。缺少 `groups` 时每个观察单独成组。`checks` 用观察 ID 映射到核查 ID 列表，防止仅由已被替代的核查支撑的经验继续生效。
- 每个渠道最多保留 24 条访问和 12 条经验，未归属访问最多 180 条，通用方法最多 36 条，每项经验最多 12 组有效依据。成功访问的保留期为 90 天，其余为 14 天。整条状态以序列化 JSON 的 1,500,000 字节为上限，超限时先裁去较旧的未归属访问，再裁去较旧的渠道。清理时同步复查证据关联。

## 7. 浏览器保存的阅读状态

[阅读器类型与恢复](../src/client/reader.ts) · [本地快照](../src/client/App.tsx) · [首次导入](../src/client/use-library.ts) · [滚动位置](../src/client/Thread.tsx)

| 位置 | 键 | 储存值 | 用途 |
| --- | --- | --- | --- |
| `localStorage` | `briefroom.published.reader.v1` | `Reader` 的 JSON 字符串 | 恢复本浏览器的阅读页、选中项与输入草稿 |
| `localStorage` | `briefroom.published.reader.v1.import` | `string` | 首次导入期间的设备 UUID，已处理或无需导入时为 `done` |
| `sessionStorage` | `briefroom.published.reader.v1.scroll.<issueId>` | `string` | 当前标签页中该期 `scrollTop` 的十进制文本，回到底部时移除 |

```ts
type Reader = {
  place: Place
  last: Record<string, number>
  threads: Record<string, Turn[]>
  context: Record<string, ReadingContext>
  saved: string[]
  selected: string[]
  draft: string
}
```

`Place`、`Turn` 和 `ReadingContext` 见第 5 节。`last`、`threads` 和 `context` 以期次 ID 作键，分别记录上次报道下标、阅读轮次和展开上下文。`saved` 与 `selected` 存报道 ID，后者用于下一次追问。`draft` 存尚未发送的文本。旧浏览器快照导入只发送当前期次、阅读进度和收藏，草稿与选中列表保留在浏览器中。发送追问后，问题及其选定报道才进入问答记录。

## 8. 由 DSH 管理的工作区、会话与定时任务

下面列出插件提交给宿主的数据。原生会话日志、模型工具历史、团队任务与调度服务各自的内部存储格式由 DSH 维护。删除插件的记忆记录不会连带删除这些原生对象。

| 对象 | 插件提供的字段与行为 |
| --- | --- |
| 工作区 | 使用 `Briefroom` 作为名称，在 `DSH_HOME` 下创建或使用 `Briefroom` 目录。未指定 `DSH_HOME` 时从用户主目录下的 `.dsh` 解析。目录供会话工作和技能范围判断，六个业务存储域走独立的宿主存储服务。 |
| 会话 | 插件以 `{workspaceId: string, agentPreset: 'standard'}` 请求创建会话，并以 `{sessionId: string, title: string}` 命名。主编、逐期问答和记忆管理分别依靠 `Published` / `Job`、`Exchange`、`ReviewerRecord` 里的会话 ID 关联。 |
| 请求 | 主动发起的会话请求采用 `{sessionId: string, requestId: string, mode: 'queue', content: {type: 'text', text: string}[]}`。记忆回顾的请求 ID 带 `briefroom-review-` 前缀。定时投递使用原生消息，附加的采编上下文和收稿提醒可使用 `source.kind = 'briefroom-context'`。 |
| 模型与团队 | 会话级选择包括 `provider: string`、`model: string` 和可选 `reasoningEffort: string`。主编会话可设置团队看板的启用状态 `boolean`。插件将本次实际能力另记在 `EditionEnvironment`。 |
| 原生任务 | 启用时段时创建 `ScheduleRequest`。修改任务时通过 `id: string` 和 `expectedUpdatedAt: string \| null` 核对版本，可更新标题与时间或切换 `active: boolean`。原生任务的暂停、删除和解绑由独立管理操作触发。 |

```ts
type ScheduleRequest = {
  title: string
  prompt: string
  timing: {kind: 'daily', daily: Daily}
        | {kind: 'weekly', weekly: Daily & {weekdays: number[]}}
  target: {kind: 'new', create: {workspaceId: string, agentPreset: 'standard'}}
}
type Daily = {time: string, time_zone: string}
```

`title` 来自时段名称，`prompt` 含时段 ID 和固定投递指令。`time` 传入原生调度服务时保留秒，`time_zone` 对应时段的 `timeZone`。覆盖七天时用 `daily`，其余用 `weekly` 和排序后的星期数组。宿主把任务 ID、实际时间、状态、最近投递等信息回传给插件，插件按第 2、3 节的结构保存绑定和投递结果。

[工作目录](../src/host/work-directory.ts) · [原生会话](../src/host/sessions.ts) · [采编环境](../src/host/edition-environment.ts) · [记忆请求](../src/host/memory-session.ts) · [任务绑定](../src/host/schedule-bridge.ts)

## 9. 仅在运行期间存在的数据

- [采编控制](../src/host/edition-control.ts) 中的活动成员、提醒 ID、主编接管标记、恢复检查点和取消信号只保留在当前进程。持久化的会话 ID 本身不能恢复原来的执行权。
- [来源学习批次](../src/host/source-attempt.ts) 和 [来源回顾](../src/host/source-review.ts) 中的完整 URL 匹配表、临时观察引用、已查看版本和待验证经验只在当次尝试内有效。收到排队回执后仍需等批次校验和写入。
- [个性化回顾](../src/host/interest-review.ts) 中的本轮可用证据集合、匿名分组、临时快照与分页信息只服务于当轮判断。跨期读取使用第 5 节的持久记录。
