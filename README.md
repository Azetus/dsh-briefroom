# dsh-briefroom

English | [简体中文](README.zh.md)

dsh-briefroom is a personal news editor for [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/) (DSH). Choose a few topics that interest you or let DSH pick the stories. It searches the web, checks sources, and brings you 3–5 stories per briefing by default. You don’t need a feed list or a fresh set of keywords every day.

## Features

- **Read at your own pace.** Follow one story at a time in **Chat**, or switch to **Overview** to scan the whole briefing. Each story links to its sources.
- **Ask follow-up questions.** Select stories from one or more briefings and compare them. Answers appear in the same thread.
- **Follow an event.** Tell DSH which developments matter to you. It checks for updates as it prepares future briefings, even for events Briefroom hasn’t covered before.
- **Find earlier coverage.** Bookmark stories, browse past briefings by year and month, or search by keyword or date.
- **Schedule different editions.** Choose topics, regions, language, and writing style separately for your morning and evening briefings. Pick a model and ask the editor to work alone or with subagents.
- **Manage your interests.** Personalization is on by default. DSH can use what you read and ask about to help select future stories. You can review, correct, or clear the interests it remembers.

When DSH restarts, only the latest missed edition is eligible for catch-up. The window closes halfway to the next scheduled edition or four hours after the missed time, whichever comes first. You can still generate a briefing manually at any time.

Briefroom stores memory on the machine running DSH. When updating your interests, DSH may send relevant reading activity and questions to your model provider.

## Installation

### Prerequisites

Install DSH `0.4.0-rc.1` or later. For the Web UI, make sure you can run `dsh` in your terminal. Configure a model and web access in DSH before generating your first briefing.

> Briefroom uses the providers you select in DSH’s **Web search and fetch** settings. DeepSeek Search API and DeepSeek Fetch API may incur additional charges.

- **npm** — Install `dsh-briefroom` for the latest version, or specify a version such as `dsh-briefroom@0.1.1`.
- **Offline** — Copy the `.tgz` package to the machine running DSH without extracting it. If you need the package, run `npm pack dsh-briefroom@0.1.1` on a machine with internet access.

### DSH Desktop

In the sidebar, open **Plugins → Add plugin**. Enter **`dsh-briefroom`** for the latest version or **`dsh-briefroom@<version>`** for a specific release. To install offline, enter the **absolute path** to the `.tgz` file in the same dialog.

### Install into a specific DSH profile

> This example uses the `web` profile.

Stop the running `dsh web` service first. If you use a custom profile, replace `web` after `--profile` with your profile name and start DSH with the same profile.

#### Install from npm

```sh
dsh plugin --profile web add dsh-briefroom
dsh web
```

#### Install offline (.tgz)

Replace the example path with the **absolute path** to your package.

```sh
dsh plugin --profile web add "/absolute/path/to/dsh-briefroom-<version>.tgz"
dsh web
```
