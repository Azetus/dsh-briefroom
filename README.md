# dsh-briefroom

English | [中文](README.zh.md)

dsh-briefroom is a personal news editor for [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/) (DSH). It searches the web, checks sources, and writes a briefing with 3–5 stories by default. No feed list or daily keywords required.

- Read one story at a time in **Chat** or scan the whole briefing in **Overview**.
- Compare stories across briefings and ask follow-up questions in the same thread.
- Schedule morning and evening editions with different topics, languages, and writing styles.
- Follow an event and tell DSH which developments are worth covering.

## Install from source

[Requirements](package.json) are Node.js 22.13+ and DSH 0.4.0-rc.1 or later. Build from the repository root.

```sh
npm ci
npm run build
```

Choose your client profile and check `DSH_HOME` if you use it.

**Web**

```sh
dsh plugin --profile web add link:.
dsh web
```

**Desktop**

```sh
dsh plugin --profile desktop add link:.
```

Restart Desktop after linking. Keep this directory in place. After source changes, rebuild and restart DSH.

## Read your first briefing

Configure a model and web access in DSH. Briefroom defaults to DeepSeek Flash with high reasoning effort.

> Briefroom uses your **Web search and fetch** providers without changing DSH settings. DeepSeek Search API and DeepSeek Fetch API may incur additional charges.

1. Open **Briefroom** in the sidebar and select **Generate**.
2. **Tell me more** and **Next** reveal existing content without calling the model. Open a source to check the reporting.
3. Use **+** to select stories and ask “What changed since last week’s announcement, and who pays the extra cost?”

Revisit each briefing’s editor chat and Q&A in the **Briefroom** workspace.

## Customize and schedule

The interface follows DSH’s language. Use the gear to set the briefing language, model, and writing style. You can also ask DSH in a chat with plugin access.

- “Draft a Briefroom schedule for 8 am on weekdays, Shanghai time. Cover AI and games.”
- “Generate one briefing in Japanese. Avoid game spoilers.”
- “Follow the next stable DSH release. Report it once the release notes are public.”

Under **Schedule**, select **Enable schedule** beside a saved draft. Keep DSH running even if you close the panel. Research starts at the scheduled time and includes checks for events you follow.

**Pause schedules before disabling or uninstalling Briefroom.** DSH keeps its scheduled tasks. To remove a task and keep its settings, choose **Edit schedule → Delete schedule → Keep draft only**.

## Memory and privacy

These options are on by default.

- **Personalized memory** infers interests from 30 days of reading activity and questions. Review, correct, or remove them anytime. **Next** has no effect on recommendations.
- **Follow up on bookmarks** uses recent bookmarks as leads when personalization is on. Saving a story never starts tracking it automatically.
- **Source memory** independently stores research methods and lets DSH consult familiar sources after finding a lead.

DSH stores memory on its host and may send relevant content to your model provider. Disabling personalization stops learning and use of inferred interests. Clearing it preserves briefings, chats, bookmarks, and tracked events.

## Development

Tested with DSH Web `0.4.0-rc.1`. Mobile testing with dsh-Go is pending.

```sh
npm run typecheck
npm test
npm run build
```

[Apache-2.0](LICENSE)
