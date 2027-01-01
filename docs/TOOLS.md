# Briefroom 工具参考

本文以 `dsh-briefroom` 0.1.1（当前工作树）为基准，描述插件注册给 DSH 的工具，供维护输入校验、权限、模型回执和测试时查阅。存储格式见 [持久化数据参考](STORAGE.md)。主机 HTTP 接口、DSH 自带的搜索工具和 Skill 不在此表中。

## 工具目录

| 工具 | 用途 | 调用主体 |
| --- | --- | --- |
| [`briefroom_generate`](#briefroom_generate) | 请求生成一期 | 普通会话按读者要求 |
| [`briefroom_search`](#briefroom_search) | 检索已刊报道与前情 | 可见此工具的会话 |
| [`briefroom_publish`](#briefroom_publish) | 校验并提交整期简报 | 当期主编 |
| [`briefroom_settings`](#briefroom_settings) | 管理偏好、时段和原生任务 | 读者直接请求 |
| [`briefroom_follow`](#briefroom_follow) | 管理事件和追踪条件 | 读者直接请求 |
| [`briefroom_check`](#briefroom_check) | 提交或修订本期事件核查 | 当期主编 |
| [`briefroom_sources`](#briefroom_sources) | 查询渠道、回顾方法、报告经验 | 当期主编 |
| [`briefroom_source_memory`](#briefroom_source_memory) | 管理渠道与调查经验 | 读者直接请求 |
| [`briefroom_personalization`](#briefroom_personalization) | 观察追问、读取建议、归纳兴趣 | 按动作区分问答、主编和记忆会话 |
| [`briefroom_memory`](#briefroom_memory) | 管理个性化设置、兴趣和记忆会话 | 读者直接请求 |

[注册入口](../src/index.ts) 依赖 DSH 主机服务。设置、事件、来源库、阅读库各有自己的挂载条件。服务缺失时，部分工具不会注册。`briefroom_sources` 可以在来源记忆不可用时查询本期已分派进展的历史链接。

## 阅读约定与权限

- 下文的类型块是接口说明。`?` 表示字段可省略，`|` 表示可选类型或字面量，`&` 合并对象字段，`T[]` 是数组，`[T, T]` 是固定长度的二元组。`Partial` 将属性改为可选，`Omit` 去掉指定键，`Exclude` 去掉指定取值。`null` 只在显式列出时可用。条件必填、互斥和数量限制见各动作说明。
- ID 均按字符串原样传递。即使取值相同，也按对象类型和当前动作解释。数值时间戳为 Unix 毫秒，区间、日期字符串和时段另行说明。`version` 仅属于对应的配置、索引或记录，不能跨工具套用。
- 每节“回执”描述执行成功返回给 DSH 的值，包括业务上未保存或需重试的分支。`output.schema` 接受对象。[模型回执](../src/host/receipt.ts)在 `output.render` 中单独呈现。简单确认、无匹配或单一错误用短句说明。复杂回执由实际返回路径、类型、释义和一份 JSON 组成，整个数组共用字段说明。省略表示未提供，空数组表示没有条目，`false` 表示明确否定，`null` 的含义见各字段。权限拒绝、取消、输入校验或执行异常还可能直接走 DSH 工具错误通道，没有统一的错误对象。字段能否省略需结合实际动作判断。
- [读者管理工具](../src/host/user-tool.ts) 共用授权规则，适用于 `settings`、`follow`、`source_memory`、`memory` 四个后缀。`list` 和 `get` 只读。其余动作要求本轮读者指令 `quote: string`（1–4000 字符），同时提交对应的最新 `version`。原生会话使用当前用户消息，简报追问使用原始问题。计划模式不可写，子代理、自动采编与自动归纳指令不能授权管理操作。
- `quote` 应逐字复制完整指令。无法匹配时拒绝，部分摘录、已接收其他工具结果（本工具与 `skill` 除外）或命中各工具确认条件时需要额外审批。执行前复查本轮请求，过期授权不可沿用。自动归纳期间用户主动插入的指令仍按读者请求处理。见 [会话判定](../src/host/newsroom.ts)。

## 共用的证据与来源字段

[证据注释](../src/host/source-notes.ts) · [渠道识别](../src/host/source-identity.ts) · [工具注册](../src/host/editor.ts)

```ts
type EvidenceNote = {
  reading?: 'full' | 'partial' | 'title' | 'blocked'
  supports?: string
  upstream?: string
  claims?: { supports: string; upstream?: string }[]
}
type ChannelHint = {
  name: string
  sourceId?: string
  canonicalUrl?: string
  publisher?: string
  kind?: 'site' | 'section' | 'account' | 'community' | 'repository' | 'other'
  accountId?: string
  aliases?: string[]
}
type AnnotatedLink = EvidenceNote & {
  href: string
  channel?: ChannelHint
  language?: string
  region?: string
  insight?: string
}
type PublishedSource = EvidenceNote & {
  publisher: string
  title: string
  href?: string
  restricted?: boolean
}
```

| 字段 | 语义与限制 |
| --- | --- |
| `href`、`upstream` | 前者为本次引用页，后者为特定原始材料的可选线索。输入须为无凭据的绝对 HTTP(S) 地址，最长 4096 字符。交稿与核查拒绝带已知令牌或签名参数的链接，保留普通页面参数。上游链接本身不能证明已取页。 |
| `reading` | 全文、部分、仅标题或无法访问，作用于整页。 |
| `supports` | 用至多 300 字符说明该页支持的事实、直接核实或转述关系和核验限制。 |
| `claims` | 一页内不同主张的归属，提供时 1–8 项，每项须有 `supports`。各项可单独关联 `upstream`。同页多项不等于多个独立来源。 |
| `channel` | 具体发布渠道。`name` 为渠道名称，`publisher` 为所属发布主体，`kind` 区分站点、栏目、账号、社区、代码仓库和其他。`aliases` 至多 4 项。名称类字段最长 100 字符。 |
| `channel.sourceId`、`canonicalUrl`、`accountId` | 分别为查询返回的渠道 ID、已核验的同主机公开主页（至多 512 字符）、平台稳定账号 ID。即使有候选 ID，渠道归属仍须满足主页和身份校验。 |
| `language`、`region`、`insight` | 单项材料的语言、涉及地域与可复用的渠道观察，分别至多 40、60、260 字符。 |

`AnnotatedLink` 用于工具输入。交稿后可查的 `PublishedSource` 只保留页面身份与证据说明。核查历史的注释仅保留 `EvidenceNote` 与 `href`。来源学习字段单独处理。

## `briefroom_generate`

按读者要求启动一期采编。见 [注册与参数](../src/host/editor.ts) 和 [任务处理](../src/host/newsroom.ts)。

**参数**

```ts
type GenerateInput = {
  instructions?: string
  language?: string
  slotId?: string
  maxSubagents?: number | null
}
```

`instructions` 是仅本期使用的编辑要求，最多 4000 字符，空白忽略。`language` 是仅本期使用的输出语言，1–40 字符。`slotId` 是设置工具返回的时段 ID，1–128 字符，省略使用全局设置。本次调用不修改持久偏好。子代理、当前主编和正在处理追问的会话不能借此再发起一期。

`maxSubagents` 仅覆盖本期累计新建的子智能体人数，可与以上参数同时使用。省略时沿用指定时段或全局设置。传入非负安全整数，`0` 表示独立采编，显式 `null` 取消本期人数要求。重试沿用本期设置及已知人数。计数规则见 [采编设置](#briefroom_settings)。

**回执**

```ts
type GenerateResult = { status: 'requested'; runId: string }
```

`runId` 指已受理的采编任务。已有普通采编且两次请求符合复用条件时返回进行中的 ID。已有另一刊在采编时，显式指定人数（含 `0` 和 `null`）的请求会被拒绝。其他不兼容的单期要求、时段或尚未退出的前次任务也可导致拒绝。出版须另看交稿结果。

## `briefroom_search`

按出版时间倒序检索本地已刊报道。见 [过滤和分页](../src/host/editor.ts)。

**参数**

```ts
type SearchInput = {
  query?: string
  storyId?: string
  eventId?: string
  issueId?: string
  from?: string
  until?: string
  offset?: number
}
```

`query` 最多 100 字符，对题材、短标题、标题、导语、更正和正文做不区分大小写的子串匹配。三个 ID 分别限定已刊报道、事件和期次。事件优先使用当前索引的归属。`from` 含起点，`until` 不含终点，按出版时间过滤，使用 ISO 日期或时间。`offset` 为跳过的匹配报道数，默认为 0，须为非负安全整数。

**回执**

```ts
type SearchResult = {
  results: {
    issueId: string
    publishedAt: string
    storyId: string
    eventId?: string
    title: string
    intro: string
    previousId?: string
    correction?: string
    details?: string[]
    sources?: PublishedSource[]
    note?: string
  }[]
  nextOffset?: number
  earlier?: { storyId: string; title: string }[]
}
```

`publishedAt` 是 ISO 时间。`previousId` 指前情报道，`correction` 为更正内容。无匹配时 `results` 为空。指定 `storyId` 返回至多一篇，带完整导语、正文、来源和可选附注。其他查询每页至多 8 篇，导语至多 120 个字符。带过滤条件且还有结果时给出 `nextOffset`。未指定过滤条件时另给至多 16 个更早的标题 `earlier`。

## `briefroom_publish`

当期主编一次提交整份简报。见 [稿件校验、交稿与重入](../src/host/editor.ts) 和 [出版事务](../src/host/newsroom.ts)。

**参数**

```ts
type PublishInput = { runId: string; greeting?: string; stories: DraftStory[] }
type DraftStory = {
  topic: string
  label?: string
  title: string
  intro: string
  details: string[]
  questions: [string, string]
  sources: (AnnotatedLink & { publisher: string; title: string; restricted?: boolean })[]
  linkIn?: string
  note?: string
  previousId?: string
  correction?: string
  eventId?: string
  changeIds?: string[]
}
```

| 字段 | 含义与校验 |
| --- | --- |
| `runId`、`greeting`、`stories` | 当前任务 ID、可选开场白（至多 160 字符）和阅读顺序。至少一篇，上限取本期篇幅上限和 20 中的较小者。允许少于配置的最小篇幅。 |
| `topic`、`label`、`title`、`intro` | 题材、可选的引用短标题、正式标题、导语，分别至多 40、80、160、600 字符。省略短标题时界面使用正式标题。同一期正式标题不得重复。 |
| `details`、`questions` | 1–3 段正文，每段至多 800 字符。恰好两条不同的推荐追问，每条至多 160 字符。 |
| `linkIn`、`note` | 可选的逐条阅读过渡语、展开附注，分别至多 100、300 字符。 |
| `sources` | 每篇 1–4 个不同页面，`publisher` 为引用页发布者，`title` 为引用页标题，分别至多 100、300 字符。每项必须有 `href`。仅标题或被阻挡须标 `restricted: true`。每篇至少一个非受限来源，每个非受限地址都须有本次尝试中主编或本地成员成功取页的终址记录。 |
| `previousId`、`correction` | 续报指向已刊报道。更正说明至多 300 字符，须提供前情。 |
| `eventId`、`changeIds` | 已有事件 ID 和本篇实际报道的待刊进展。认领进展须给事件 ID，且和前情归属一致。将分派或核查回执中的 1–8 个 `changeId` 填入同一个数组，整期不能重复认领。独立进展可只关联事件。 |

**回执**

```ts
type PublishResult = { status: 'published'; issueId: string; notice?: string }
```

`issueId` 是已保存的期次 ID。首次交稿发现同篇不同引文共用上游时可附 `notice`。同一主编会话再次提交已出版的同一任务，返回已刊 ID。过期任务、错误的引用、无效认领或缺失必需证据会拒绝交稿。

## `briefroom_settings`

按读者指令查询或修改全局采编设置、时段草稿与原生定时任务。当前回答的临时语气与语言不属于持久设置。见 [工具注册与审批](../src/host/settings-tool.ts)、[操作与回执](../src/host/settings-actions.ts)、[设置校验](../src/host/settings.ts) 和 [调度桥接](../src/host/schedule-bridge.ts)。

**参数**

```ts
type ModelRef = { provider: string; model: string }
type Preset = 'concise' | 'analysis' | 'casual' | 'dialogue' | 'custom'
type SettingsFields = {
  model: ModelRef | null
  effort: string | null
  team: boolean
  maxSubagents: number | null
  language: string
  minStories: number
  maxStories: number
  regions: string[]
  topics: string[]
  scope: 'prefer' | 'only'
  instructions: string
  persona: { preset: Preset; text: string }
}
type SettingsPatch = Partial<Omit<SettingsFields, 'persona'>> & {
  persona?: { preset: Exclude<Preset, 'custom'> } | { preset: 'custom'; text: string }
}
type Timing = { name: string; time: string; timeZone: string; days: number[] }
type SettingsInput = {
  action: 'list' | 'get' | 'create' | 'update' | 'reset' | 'enable' | 'pause'
        | 'resume' | 'run' | 'unlink' | 'delete'
  target?: string
  version?: number
  quote?: string
  fields?: SettingsPatch
  slot?: Partial<Timing>
  reset?: (keyof SettingsFields)[]
}
```

| 动作 | 选择和效果 |
| --- | --- |
| `list`、`get` | `list` 查时段，可按 `target` 筛选。`get` 读取单个目标。省略目标或传 `global` 分别查询全部时段或全局设置。优先按时段 ID 匹配，也接受唯一名称。 |
| `create` | 不传 `target`，须给 `slot.name`、`slot.time`，创建草稿。最多 20 个时段。时区默认宿主时区，默认每天。 |
| `update`、`reset` | 更新至少一个字段。仅创建和更新接受 `fields`、`slot`，全局更新不接受 `slot`。数组、模型和风格整体替换。仅 `reset` 使用同名非空字段列表，移除相应覆盖项以恢复继承。 |
| `enable`、`pause`、`resume`、`run` | 分别为草稿创建任务、暂停、恢复或请求立即投递已绑定任务。`run` 成功只确认投递请求。 |
| `unlink`、`delete` | 前者取消正常绑定的任务并保留草稿，后者同时移除时段。任务或工作区丢失、绑定脱离时，只清理本地关联，注意回执里的残留任务提示。 |

- 写操作须传最新设置 `version` 和 `quote`，除创建外须传 `target`。全局只接受查询、更新和重置。`delete`、`enable`、`run`、`resume`、`unlink` 和修改已绑定时段的 `slot` 会请求额外审批。
- `name` 最多 120 字符。`time` 为 `HH:mm`，`timeZone` 为 `UTC` 或 IANA 地区时区。`days` 是 1–7 的非重复整数列表，周一为 1，至少选一天。
- `model` 指提供方与模型 ID，`effort` 指思考档位，显式 `null` 使用宿主或模型默认值。`team` 允许使用团队任务板，关闭后仍可普通委派。`language` 为简报语言，`auto` 跟随 DSH。篇幅上下限均为 1–20 的整数，继承后最小值不能超过最大值。
- `maxSubagents` 为非负安全整数或 `null`，默认 4。正数要求每期累计最多创建相应人数。`0` 要求主编独立采编并关闭本期任务板，保留已存的 `team`。`null` 明确取消人数要求。`update` 省略此字段保持原值，`reset` 移除该层覆盖。
- 各层普通和团队委派按新建成员 ID 合并计数，主编、任务卡、消息和失败的创建均不计。成员结束不返还名额，复用不重复计数。重试时正数名额用尽仍可联系已有成员。人数要求仅通过提示词传达，超额不会阻断委派或交稿。DSH 的并发和权限限制照常生效。
- 地域和题材各至多 24 个不重复的短名称，每项最多 40 字符。`scope` 区分优先考虑与严格限定。`instructions` 与自定义文风 `text` 各至多 4000 字符，保留用户原文。内置文风只传预设名。

**回执**

```ts
type SettingsCatalog = {
  models: (ModelRef & { name: string; efforts: string[]; defaultEffort?: string })[]
  current?: ModelRef & { effort?: string }
  timeZone: string
}
type SlotSummary = Timing & {
  slotId: string
  regions: string[]
  topics: string[]
  scope: 'prefer' | 'only'
  state: 'draft' | 'enabled' | 'paused' | 'problem' | 'missing' | 'workspace_missing'
       | 'detached' | 'directory_missing' | 'directory_unavailable' | 'unreadable'
  taskId?: string
  workspaceId?: string
  lastAt?: string | null
  nextAt: string | null
  problem?: string
  deliveryError?: string
}
type SettingsResult = {
  ok: boolean
  status: 'ok' | 'saved' | 'unchanged' | 'deleted' | 'invalid' | 'not_found'
        | 'ambiguous' | 'conflict' | 'unavailable' | 'failed'
  version: number
  message?: string
  target?: string
  catalog?: SettingsCatalog
  slots?: SlotSummary[]
  matches?: SlotSummary[]
  slot?: SlotSummary
  fields?: Partial<SettingsFields>
  effective?: SettingsFields
}
```

`list` 返回 `slots` 和模型目录 `catalog`。`get`、`saved`、`unchanged` 通常返回目标 ID 或 `global`、目录、显式覆盖项 `fields` 和继承后的 `effective`，时段目标另有 `slot`。内置风格的 `text` 为空字符串，未启用的自定义草稿不会返回。`deleted` 返回已删除的目标 ID 及剩余时段。

给模型的 JSON 在有 `effective` 时将 `fields` 换为 `explicitFields: (keyof SettingsFields)[]`，只列本目标显式设置的键。`slot` 省略 `regions`、`topics` 和 `scope`。完整生效值统一读 `effective`。重名时从 `matches[].slotId` 选定 `target`。

`SlotSummary.slotId` 是插件时段 ID，`taskId`、`workspaceId` 属于 DSH。`lastAt` 和 `nextAt` 表示上次及下次调度时间，未知或无下次投递时可为 `null`。`problem` 描述绑定或读取问题，`deliveryError` 反映投递异常。

`not_found` 携带时段列表，`ambiguous` 携带 `matches`。`conflict` 回传当前目标配置或列表，`unavailable` 可带上次可读状态。`invalid` 可附模型目录，`failed` 表示无法确认保存结果。写入失败或冲突时先重新查询。

## `briefroom_follow`

按读者要求管理事件与追踪条件。采编期间主编不能使用本工具，含查询。追踪由采编过程核查，不单独创建定时任务。见 [注册](../src/host/tracking.ts)、[事件摘要与操作](../src/host/event-actions.ts)、[事件索引](../src/host/events.ts) 和 [共享类型](../src/events.ts)。

**参数**

```ts
type FollowInput = {
  action: 'list' | 'get' | 'add' | 'update' | 'pause' | 'resume' | 'stop' | 'split'
  version?: number
  quote?: string
  eventId?: string
  storyId?: string
  followId?: string
  name?: string
  aliases?: string[]
  condition?: string
  priority?: 'normal' | 'high'
  slotId?: string | null
  intervalDays?: number | null
  milestone?: string | null
  until?: string | null
  offset?: number
}
```

- `list` 列出有追踪条件的事件，每页至多 20 项，`offset` 为非负整数。`get` 返回单个事件。`eventId`、`storyId`、`followId` 分别指定事件、已刊报道和追踪条件，同时提供时必须共同匹配。未给 ID 时按名称及别名匹配。
- 写操作须传最新事件索引 `version` 和 `quote`。`add` 可按 `name` 建立尚未报道的事件，或为已有事件添加条件，不传 `followId`。名称和每个别名至多 300 字符，支持无凭据的公开 HTTP(S) 地址，别名至多 16 个。`condition` 最多 600 字符，新增时默认「有实质进展时报道」，优先级默认 `normal`。
- `update` 修改选中条件，可替换别名列表。`slotId` 限定简报时段，`intervalDays` 为 1–365 的整数，`milestone` 和 `until` 是带时区的 ISO 日期时间，分别表示关键节点与截止时间。更新时省略保留原值，传 `null` 分别解除时段限制、恢复自动间隔或移除日期。
- `pause`、`resume`、`stop` 管理条件状态。有多个候选条件时传 `followId`。停止后保留历史，继续追踪须重新添加。`split` 须提供 `storyId` 和新事件 `name`，原追踪条件留在原事件。`stop`、`split` 请求额外审批。

**回执**

```ts
type CheckKind = 'baseline' | 'unchanged' | 'repost' | 'progress' | 'met' | 'correction' | 'failed'
type CheckPreview = {
  checkId: string
  checkedAt: number
  kind: CheckKind
  summary: string
  pending: boolean
  sharedConditionIds?: string[]
}
type FollowPreview = {
  followId: string
  condition: string
  status: 'active' | 'paused' | 'stopped'
  priority: 'normal' | 'high'
  slotId?: string
  intervalDays?: number
  milestone?: string
  until?: string
  createdAt: number
  nextAt: number
  lastCheckedAt?: number
  unchangedCount: number
  pendingCount: number
  latestCheckId?: string
  latestPendingId?: string
}
type CheckEntry = {
  checkId: string
  runId: string
  checkedAt: number
  conditionIds: string[]
  conditionLabels: string[]
  replaces?: string
  kind: CheckKind
  summary: string
  unresolved?: string
  sources: (EvidenceNote & { href: string })[]
  pending: boolean
  pendingFor?: string[]
  reportedStoryId?: string
}
type EventPreview = {
  eventId: string
  name: string
  aliases: string[]
  follows: FollowPreview[]
  checks: CheckEntry[]
  previews?: CheckPreview[]
  stories: {
    storyId: string
    issueId: string
    title: string
    topic: string
    publishedAt: number
    previousId?: string
    correction?: string
  }[]
}
type FollowResult = {
  ok: boolean
  status: 'ok' | 'saved' | 'unchanged' | 'invalid' | 'not_found' | 'ambiguous' | 'conflict'
  message: string
  version: number
  event?: EventPreview
  events?: EventPreview[]
  matches?: { eventId: string; name: string }[] | { followId: string; condition: string }[]
}
```

`list` 返回 `events`，`get` 和成功写入返回 `event`。`ambiguous` 的 `matches` 列出候选事件或条件，由读者确认。空页和无候选的拒绝直接用短句说明结果与版本，其余回执附字段说明和 JSON。参数解析失败、时段不存在或写入缺版本时可直接抛出工具错误。

`eventId`、`followId`、`checkId` 分别为事件、追踪条件与核查记录 ID。`pendingCount` 是条件关联的待刊数。`latestCheckId` 指向最新有效核查，若最新待刊记录与它不同，另返 `latestPendingId`。两者优先指向 `checks`，窗口外的核查在 `previews` 中给出至多 140 码点的摘要。共用核查只返回一份。列表、详情、普通写回分别取最近 1、8、6 条报道和有效核查，核查会补齐末端同一期的记录。`split` 返回拆出的新事件。

`conditionIds` 和 `conditionLabels` 是原条件 ID 和文字快照，`pendingFor` 为修改后仍适用的条件子集，省略时全部适用。`reportedStoryId` 关联实际刊登的报道。核查来源只含公开证据，渠道学习字段及内部摘要散列不进入回执。

## `briefroom_check`

当期主编在交稿前记录分派的核查结果，可分批提交。每批限一个事件，整批校验后写入。见 [输入与回执](../src/host/event-plan.ts)、[会话与取页校验](../src/host/newsroom.ts) 和 [工具注册](../src/host/tracking.ts)。

**参数**

```ts
type CheckOutcome = {
  conditionIds: string[]
  kind: CheckKind
  summary: string
  unresolved?: string
  sources?: AnnotatedLink[]
  replaces?: string
}
type CheckInput = { runId: string; eventId: string; results: CheckOutcome[] }
```

`runId` 为本期采编 ID，`eventId` 为受派事件 ID。`results` 与各项的 `conditionIds` 均限 1–4 项。每条判断明确列出适用的受派条件 ID，单项填一个，共用结论填多个。同批条件不可重复，没有调查的条件应省略。采编清单中的 `conditionId` 与管理回执中的 `followId` 指向同一个条件。

`baseline` 建立基线，`unchanged` 无变化，`repost` 为重复报道，`failed` 表示无法核实。仅 `progress`、`met`、`correction` 分别作为新进展、满足条件、更正进入待刊。更正要求事件有旧刊。`summary` 用最多 600 字符说明核实事实及变化或失败原因，`unresolved` 用最多 400 字符说明未决问题。修订时用 `replaces` 指向本期当前 `checkId`，只列出本次修订涉及的条件，并提交包含证据在内的完整替代判断。

`sources` 至多 4 项，除 `failed` 外至少一条来源。每项的 `href` 必须是本次采编尝试中主编或成员成功取页的公开终址，同页的说明写在同一项。忽略片段后的地址不可重复，`reading` 不接受 `title` 或 `blocked`。

**回执**

```ts
type CheckResult = {
  ok: boolean
  status: CheckKind | 'recorded' | 'invalid' | 'conflict'
  message: string
  checkId?: string
  changeId?: string
  duplicate?: boolean
  results?: {
    conditionIds: string[]
    checkId: string
    kind: CheckKind
    changeId?: string
    duplicate?: boolean
  }[]
}
```

成功时 `results` 对应各项已记录判断。单项 `status` 为该项 `kind`，顶层重复给出相应 ID，多项为 `recorded`。`ok: true` 且 `status: 'failed'` 表示已记下无法核实的结论。`checkId` 用于修订，待刊时同一 ID 还以 `changeId` 返回，供实际报道认领。完全重复提交时顶层标记 `duplicate: true`，部分重复时仅标记相应子项。相同摘要提示附在 `message` 中。

`invalid` 表示核查对象、条件或证据不符合要求。`conflict` 返回冲突涉及的当前记录，可能带顶层 ID，本批未保存。模型收到的单项成功及无记录拒绝回执为自然语言，多项结果与带记录的冲突为字段说明和 JSON。会话越权、输入结构不符或缺少对应取页凭据时可直接抛出工具错误。

## `briefroom_sources`

仅当期主编可在交稿前使用。用于在发现候选后查找渠道，复核本次观察与历史经验，提交学习材料或查找待刊进展的旧链接。见 [查询](../src/host/source-query.ts)、[采编尝试](../src/host/source-attempt.ts)、[经验参数](../src/host/source-experience.ts)、[回顾与提交](../src/host/source-review.ts) 和 [待刊查询](../src/host/newsroom.ts)。

**参数**

```ts
type SourceQuery = {
  action: 'lookup' | 'review' | 'report' | 'pending'
  runId: string
  event?: string
  eventId?: string
  changeId?: string
  purpose?: string
  leadUrl?: string
  sourceHint?: ChannelHint
  region?: string
  language?: string
  lessonId?: string
  sourceId?: string
  offset?: number
  note?: {
    href: string
    channel: ChannelHint & { canonicalUrl: string }
    reading?: 'full' | 'partial' | 'title' | 'blocked'
    language?: string
    region?: string
    insight?: string
  }
  lessons?: Lesson[]
}
type Technique = {
  when: string
  approach: string
}
type Lesson = {
  action: 'create' | 'confirm' | 'revise'
  observations: string[]
  sourceId?: string
  lessonId?: string
  revision?: number
  technique?: Technique
  insight?: string
  reason?: string
  retainEvidence?: boolean
}
```

`runId` 是当期采编任务 ID。四个分支共用参数表，实际必填项由动作决定。

| 动作 | 约束 |
| --- | --- |
| `lookup` | 须有调查目的 `purpose`，另给事件描述 `event` 与本次观察到的 `leadUrl`，或本期分配的 `eventId`。`sourceHint` 用于识别渠道，`language` 和 `region` 只调整排序。 |
| `review` | 可按 `leadUrl` 过滤本次观察，以非负整数 `offset` 翻页。传入本期查询过的 `sourceId` 可查渠道经验，用 `lessonId` 展开一条经验。查通用方法时省略 `sourceId`，查渠道经验时必须给出所属渠道。 |
| `report` | 用 `event` 和带 `channel` 的 `note` 提交未采用线索，`note.href` 必须是本次搜索命中或成功取页的链接。提供已核实的同主机 `channel.canonicalUrl`，附注只包含渠道和访问说明。也可在 `review` 后单独提交 1–12 条 `lessons`。两种方式互斥。 |
| `pending` | 使用本期分配清单内仍待刊的 `eventId` 和 `changeId`。来源记忆关闭时仍可使用。 |

- 每条经验的 `observations` 必须包含 1–8 个本次回顾提供的 `ref`。`create` 不传 `lessonId`、`revision`。`confirm` 和 `revise` 需已有经验 ID 和当前正整数修订号。同一次尝试内同一条已有经验最多决策一次。
- 新增或修订通用方法用 `technique`，渠道经验用已回顾的 `sourceId` 和 `insight`。`confirm` 只补证据。仅 `revise` 需 `reason`，可用 `retainEvidence` 声明是否保留旧依据。`when`、`approach` 分别限 160、360 字符，限制与例外写进 `approach`。`insight`、`reason` 分别限 260、240 字符。

**回执**

```ts
type WebTool = 'web_search' | 'web_fetch'
type WebOutcome = 'success' | 'empty' | 'http_error' | 'tool_error'
type ChannelCandidate = {
  sourceId: string
  name: string
  reason: string
  identifiers: string[]
  lastVerifiedAt: number
  insights: string[]
  observations: {
    at: number
    tool: WebTool
    outcome: WebOutcome
    editorReading?: string
    language?: string
    region?: string
    truncated?: boolean
  }[]
}
type LessonSummary = { lessonId: string; revision: number } &
  ({ technique: Technique } | { insight: string })
type SourceQueryResult =
  | { status: 'unavailable' }
  | { status: 'ok'; results: ChannelCandidate[] }
  | {
      status: 'ok'
      methods?: LessonSummary[]
      observations: {
        ref: string
        tool: WebTool
        outcome: WebOutcome
        host: string
        at: number
        position?: number
        statusCode?: number
        truncated?: boolean
      }[]
      nextOffset?: number
      sourceId?: string
      insights?: LessonSummary[]
      detail?: LessonSummary & {
        reason?: string
        observationCount: number
      }
    }
  | { status: 'queued'; count?: number }
  | { historical: true; sources: string[] }
```

`lookup` 最多返回 3 个候选。`reason` 为匹配缘由，每项最多给 2 个标识、4 条观察和 2 条渠道经验。`review` 的观察每页最多 48 条，`ref` 仅在本次采编尝试有效。`position` 是搜索结果位置，`statusCode` 是 HTTP 状态码，`truncated` 表示结果被截断。默认给出通用方法目录 `methods`，指定渠道时另附 `insights`。按 ID 查询只返回 `detail` 和本次观察，省略上述目录。`detail.reason` 表示修订缘由，`observationCount` 是仍有效的不同观察数。

`queued` 表示已入队，批量经验另带 `count`，最终归属与写入在本次尝试收尾时校验。`pending` 单独返回历史链接，不能充当本轮已取页的证明。来源服务或记忆不可用时，非 `pending` 分支可返回 `unavailable`。模型收到的空候选、不可用和入队结果为简短文字，其他分支为字段说明与 JSON。无权访问、观察缺失和经验冲突走工具错误通道。

## `briefroom_source_memory`

按读者要求查看或修改来源记忆。此开关独立于个性化。见 [管理与分页](../src/host/source-management.ts)、[渠道校正与合并](../src/host/source-identity.ts) 和 [证据投影](../src/host/source-learning.ts)。

**参数**

```ts
type SourceMemoryInput = {
  action: 'get' | 'update' | 'correct' | 'merge' | 'forget' | 'clear'
  offset?: number
  sourceId?: string
  lessonId?: string
  duplicateSourceId?: string
  version?: number
  quote?: string
  enabled?: boolean
  name?: string
  publisher?: string
  inactive?: boolean
  identifiers?: string[]
  aliases?: string[]
}
```

`get` 以非负整数 `offset` 读取目录，指定 `sourceId` 读取渠道，指定 `lessonId` 读取通用方法或渠道经验。两种目标互斥。写入均需当前来源记忆 `version` 和 `quote`，不能带 `offset`。除 `update` 关闭来源记忆外，写入均请求额外确认。

| 写操作 | 所需字段和效果 |
| --- | --- |
| `update` | `enabled` 设置来源记忆开关。 |
| `correct` | 按渠道 `sourceId` 全量提交 `name`、`inactive`、`identifiers` 和 `aliases`。省略或清空 `publisher` 会移除原发布方。标识最多 8 个，别名最多 12 个。 |
| `merge` | 将 `duplicateSourceId` 指向的渠道并入 `sourceId`，两个 ID 必须不同。 |
| `forget` | `sourceId` 指定要删除的渠道，或 `lessonId` 指定通用方法或渠道经验。 |
| `clear` | 清空全部渠道、未归属访问、方法与批次记录。 |

**回执**

```ts
type SourceStats = {
  version: number
  enabled: boolean
  unassigned: number
  total: number
  channelCount: number
  methodCount: number
}
type InsightIndex = { lessonId: string; insight: string; at: number; revision: number }
type SourceEntry =
  | { lessonId: string; technique: Technique; at: number; revision: number }
  | {
      sourceId: string
      name: string
      at: number
      inactive: boolean
      publisher?: string
      url?: string
      insightCount: number
    }
type SourceEvidence = {
  at: number
  host: string
  title?: string
  tool: WebTool
  outcome: WebOutcome
}
type ChannelDetail = {
  sourceId: string
  name: string
  publisher?: string
  identifiers: string[]
  aliases: string[]
  inactive: boolean
  at: number
  observationCount: number
  observations: SourceEvidence[]
  insights: InsightIndex[]
}
type InsightDetail = LessonSummary & {
  at: number
  reason?: string
  groups: SourceEvidence[][]
}
type SourceMemoryResult =
  | (SourceStats & { entries: SourceEntry[]; offset: number; nextOffset?: number })
  | (SourceStats & { item: ChannelDetail | InsightDetail })
  | { status: 'saved'; version: number; enabled: boolean }
```

目录先列渠道，再列通用方法，每页最多 8 条。`total` 是这两类记录之和，`unassigned` 单独统计未归属的访问。渠道详情仅附最近至多 3 条观察和渠道经验目录。经验详情的 `groups` 保留共同支撑一次判断所需的证据组合。结合 `tool` 与 `outcome` 区分搜索命中、成功取页和失败。查询无 `status`。空目录和保存成功以简短文字告知模型当前版本及开关状态，非空查询返回字段说明与 JSON。无效 ID 或写入版本冲突会抛错。

## `briefroom_personalization`

采集本轮追问的兴趣观察，向当期主编提供选题建议，或由独立记忆会话回顾和归纳。子代理不能调用。`runId` 在采编和自动归纳中分别指本期采编 ID 和本次自动回顾请求 ID，不能互换。

见 [工具入口](../src/host/personalization.ts)、[主编与追问](../src/host/newsroom.ts)、[记忆会话](../src/host/memory-manager.ts)、[回顾](../src/host/interest-review.ts)、[变更](../src/host/interest-changes.ts) 和 [保存回执](../src/host/library.ts)。

**参数**

```ts
type PersonalizationInput =
  | { action: 'observe'; storyId: string; observation: string; shortInterest?: string }
  | { action: 'observe'; storyId: string; observation?: string; shortInterest: string }
  | { action: 'review'; runId: string; purpose?: 'suggest' | 'learn'; offset?: number }
  | { action: 'report'; runId: string; changes?: InterestChange[]; reviewed?: string[] }
type InterestAction = 'create' | 'update' | 'merge' | 'weaken' | 'resolve' | 'remove'
type InterestChange = {
  action: InterestAction
  topic?: string
  interestId?: string
  version?: number
  evidenceIds?: string[]
  stage?: InterestStage
  mergeId?: string
  mergeVersion?: number
}
```

- `observe` 只接受已开启学习的本轮手写或编辑追问。`storyId` 必须属于选中的报道，未选中时须属于当前期。`observation` 最长 120 字符，`shortInterest` 最长 64 字符，至少填写一项。只有观察时不自动创建兴趣，只有短期兴趣时同时用其原文记录观察。两者都提供时分别使用。不能照抄问题。每问限一份观察，重复提交相同内容可以接受。
- `review` 的 `purpose` 可省略，由当前任务确定。主编在交稿前用 `suggest`，需先取得至少一条本次搜索命中。独立归纳会话用 `learn`，只有明确指定 `learn` 才能传非负整数 `offset`。
- `report` 只能由本次自动回顾会话在 `review` 后提交。`changes` 最多 8 项，`reviewed` 最多 92 个已复核且无需修改的兴趣或观察 ID，至少一组非空。暂缓判断的记录不列入 `reviewed`。读者插话或数据冲突后需要刷新回顾。
- 除 `create` 外均需要本次回顾中现有兴趣的 `interestId` 与正整数 `version`。`evidenceIds` 可提供 1–16 个观察 ID，每条观察每批只能用一次。条目冲突或任一操作无效时整批拒绝。用户修正、排除和证据过期优先于自动判断。

| 变更动作 | 约束 |
| --- | --- |
| `create` | 传 `topic` 和新证据。按支持情况落为观察或短期兴趣。 |
| `update` | 至少提供新描述 `topic`、新支持 `evidenceIds`、目标阶段 `stage` 之一。仅改文字不续期，支持按证据时间生效。未指定阶段时保留现阶段。 |
| `update` 指定阶段 | 可在观察、短期、长期间升降一级。降级不传证据。升级需要新支持且无未决反证，升至短期须符合短期支持条件，升至长期还须有既往独立支持。 |
| `merge` | 保留较高阶段的 `interestId`，传并入项的 `mergeId` 与 `mergeVersion`。可选新描述与新支持。较低阶段的历史记录不能续期，合并保留未决反证。 |
| `weaken`、`resolve` | 传 `evidenceIds`，分别添加未分配反证、用晚于所有未决反证的新支持解除暂停。普通更新不解除暂停。 |
| `remove` | 仅传兴趣 ID 和版本，移除该兴趣。 |

**回执**

```ts
type InterestStage = 'observation' | 'short' | 'long'
type SignalKind = 'more' | 'question' | 'skip'
type QuestionOrigin = 'manual' | 'edited' | 'suggestion' | 'unknown'
type Presentation = 'chat_cursor' | 'unknown'
type ReviewCounts = { observations: number; interests: number }
type ReviewRow = {
  evidenceId: string
  issueId: string
  kind: SignalKind
  topic: string
  at: number
  headlineGroup: string
  articleGroups: string[]
  presentation: Presentation
  eventId?: string
  interestId?: string
  origin?: QuestionOrigin
  angle?: string
  counter?: true
  resolved?: true
  historyOnly?: true
  pending?: true
  sameStoryInterests?: string[]
  eventHasFollows?: true
  context: 'tracked' | 'saved_lead' | 'suggestions_seen' | 'unknown'
}
type ReviewInterest = {
  interestId: string
  topic: string
  version: number
  stage: InterestStage
  contested: boolean
  due: boolean
  lastSupportedAt?: number
  lastReviewedAt?: number
  earlierAngle?: string
}
type PersonalizationResult =
  | { status: 'pending_answer' }
  | { status: 'unavailable' | 'discover_first' }
  | { status: 'ok'; hints: string }
  | {
      now: number
      guidance: string
      pending: ReviewCounts
      evidence: ReviewRow[]
      history: ReviewRow[]
      interests: ReviewInterest[]
      coverage: { issueId: string; eventId: string; presentation: Presentation }[]
      nextOffset?: number
    }
  | {
      status: 'saved'
      at: number
      reviewed: number
      remaining: ReviewCounts
      changes: {
        action: InterestAction
        topic: string
        state: InterestStage | 'removed'
        original?: string
        merged?: string
      }[]
    }
  | { status: 'already_saved'; at: number }
```

| 动作 | 返回内容与边界 |
| --- | --- |
| `observe` | `pending_answer` 表示已暂存，追问成功结束后才尝试写入。 |
| `review` 选题 | `unavailable` 表示无法读取当前建议，`discover_first` 需要先独立发现候选。成功的 `hints` 为可空字符串，可含最多 4 项兴趣、4 个待减少重复的事件 ID 和 2 条收藏线索。 |
| `review` 归纳 | 模型先获得 `guidance` 中的私有归纳说明，再获得其余字段的释义和 JSON。每页最多 32 条观察，先分页再分为未分配且待审的 `evidence` 和其余 `history`。`pending` 汇总待审观察和到期兴趣。`coverage` 最多 8 项，表示相关报道出现过。 |
| `report` | `saved` 返回实际保留状态、复核后仍保留的无变更记录数和剩余数量。`original` 仅在名称改变时给出旧名称，`merged` 是并入的兴趣名称。只有复核、没有变更时，模型收到简短确认和剩余数量。同一请求完成后再次回顾或提交可返回 `already_saved`。 |

`ReviewRow.evidenceId` 是观察 ID，`issueId`、`eventId`、`interestId` 分别是简报、事件、兴趣 ID。`kind` 表示展开、提问或跳过，`origin` 区分手写、编辑建议、直接点击建议和来源未知。`angle` 为追问角度。`counter` 和 `resolved` 表示反证及其解除状态。`evidence` 中的记录均待审，`history` 中已关联且 `pending` 的观察仅可为所属兴趣使用一次，`historyOnly` 仅供回顾。

`headlineGroup` 和 `articleGroups` 仅在本页内用于辨认重复。`chat_cursor` 只表示选中展示。`eventHasFollows` 表示存在追踪历史，`tracked` 才表示本报道认领了追踪进展。`saved_lead` 表示来自收藏线索，`suggestions_seen` 表示本期提供过建议。`sameStoryInterests` 给出跳过时同一报道关联的兴趣 ID。`contested` 标记尚未解除的反证，`due` 表示到期应复核。复核时间和最后有效支持时间分别计算。

## `briefroom_memory`

按读者要求查询或管理个性化、兴趣与记忆会话。见 [工具入口](../src/host/memory.ts)、[管理与读写](../src/host/library.ts) 和 [兴趣展示](../src/host/interests.ts)。

**参数**

```ts
type MemoryInput = {
  action: 'get' | 'update' | 'exclude' | 'restore' | 'correct' | 'forget'
    | 'clear' | 'replaceSession'
  version?: number
  quote?: string
  enabled?: boolean
  followSaved?: boolean
  topic?: string
  replacement?: string
}
```

除 `get` 外均需当前阅读库 `version` 和 `quote`。清空或开启任一开关会请求额外确认。

| 动作 | 选择和效果 |
| --- | --- |
| `get`、`update` | 前者查询，后者至少提供 `enabled`（个性化）或 `followSaved`（从收藏发现后续）之一。后者开关仅在个性化开启时生效。 |
| `exclude`、`restore` | 按 `topic` 加入或撤销排除项。 |
| `correct`、`forget` | 个性化须开启。按 `topic` 选择兴趣，修正时另须 `replacement`。两种名称最多 64 字符。 |
| `clear` | 清空推断并解除记忆会话绑定。 |
| `replaceSession` | 要求已有会话。仅标记下次更换，保留当前回顾和兴趣。 |

**回执**

```ts
type MemoryResult = { version: number } | MemorySnapshot
type MemorySnapshot = {
  version: number
  enabled: boolean
  followSaved: boolean
  excluded: string[]
  notice?: string
  reviewer?: {
    status: 'idle' | 'waiting' | 'running' | 'stopped' | 'failed'
    sessionId?: string
    lastReviewedAt?: number
    replaceNext?: boolean
  }
  interests: {
    topic: string
    eligible: boolean
    corrected: boolean
    stage: InterestStage
    lastSupportedAt?: number
    lastReviewedAt?: number
    summary?: string
    reasons: {
      issueId: string
      storyId: string
      title: string
      kind: SignalKind
      at: number
      exchangeId?: string
      origin?: QuestionOrigin
      observation?: string
      against?: true
      resolved?: true
    }[]
  }[]
}
```

写操作只返回阅读库 `version`，模型看到操作结果和版本号。`get` 返回 `MemorySnapshot`。`reviewer` 指独立记忆会话。`eligible` 表示能否用于建议，`corrected` 表示读者已纠正。`summary` 是较早兴趣的摘要，`reasons` 列出最近至多 4 条依据，`against` 标记反证，`resolved` 表示已解除。关闭个性化时附 `notice`，`interests` 为空。回执省略内部过期时间，保存失败和版本冲突走工具错误通道。
