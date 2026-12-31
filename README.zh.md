# dsh-briefroom 简报室

[English](README.md) | 简体中文

dsh-briefroom 是 [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/)（DSH）的私人新闻编辑插件。你可以选几个感兴趣的题材，也可以让 DSH 自主选题。它会搜索新闻、核对来源，默认每期整理 3–5 条报道。无需预先订阅网站，也不用每天指定关键词。

## 主要功能

- **逐条阅读与速览**　在「逐条」模式下像聊天一样读新闻，或切到「速览」浏览整期。每条报道都附有来源链接。
- **随时追问**　选择一条或多条报道提问，也可以跨期对比。回答会直接追加在当前对话里。
- **事件追踪**　告诉 DSH 你关心哪些进展，后续采编时它会查找更新。此前没有报道过的事件也可以追踪。
- **回看往期**　收藏感兴趣的报道，按年月浏览往期简报，或用关键词和日期搜索。
- **定时出刊**　为晨报、晚报分别设置题材、地域、语言和文风。还可以选择采编模型，让主编独立采编或与子智能体协作。
- **个性化记忆**　默认开启。DSH 可以根据你读过的报道和提出的问题了解你的兴趣，供后续选题参考。你可以查看、纠正或清空这些兴趣。

记忆保存在运行 DSH 的主机上。归纳兴趣时，DSH 可能将相关的阅读记录和追问内容发送给模型服务商。

## 安装

### 准备

安装 DSH `0.4.0-rc.1` 或更高版本。使用浏览器 WebUI 时，请确保终端可以运行 `dsh` 命令。首次生成简报前，请在 DSH 中配置好模型和网页访问能力。

> 简报室沿用你在 DSH「网页搜索与获取」中选择的提供方。使用 DeepSeek Search API 或 DeepSeek Fetch API 可能产生额外费用。

- **npm 安装**　使用包名 `dsh-briefroom` 安装最新版，也可以指定版本，例如 `dsh-briefroom@0.1.0`。
- **离线安装**　将 `.tgz` 安装包复制到运行 DSH 的电脑上，无需解压。如果还没有安装包，可以在联网的电脑上运行 `npm pack dsh-briefroom@0.1.0` 获取。

### DSH 官方桌面版

点击左侧栏 “插件” -> "添加插件"，在添加插件弹窗输入 **`dsh-briefroom`**，或指定版本 **`dsh-briefroom@<version>`**。若需要离线安装，请在弹窗中输入 tgz 的**绝对路径**。

### 安装至特定 dsh profile

> 以 web 为例

先停止正在运行的 `dsh web` 服务。以下命令使用 `web` profile。如果使用自定义 profile，请将安装命令中的 `web` 替换为对应名称，并用同一 profile 启动 DSH。

#### npm 安装

```sh
dsh plugin --profile web add dsh-briefroom
dsh web
```

#### 离线安装（tgz）

将示例路径替换为本地安装包的**绝对路径**。

```sh
dsh plugin --profile web add "/绝对路径/dsh-briefroom-<version>.tgz"
dsh web
```


