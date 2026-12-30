# dsh-briefroom

English | [中文](README.zh.md)

dsh-briefroom is a personal news editor for [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/) (DSH). It searches the web, checks sources, and writes a briefing with 3–5 stories by default. No feed list or daily keywords required.

- Read one story at a time in **Chat** or scan the whole briefing in **Overview**.
- Compare stories across briefings and ask follow-up questions in the same thread.
- Schedule morning and evening editions with different topics, languages, and writing styles.
- Follow an event and tell DSH which developments are worth covering.

## Install a packaged plugin

In DSH's plugin manager, enter the absolute path to `dsh-briefroom-<version>.tgz` without extracting it. Restart DSH after installation. For the Web profile, you can also use the CLI with the path to your file.

```sh
dsh plugin --profile web add "C:/Downloads/dsh-briefroom-0.1.0.tgz"
```

To **build the package** from the repository root, run `npm ci` once, then `npm run bundle`. This rebuilds the plugin and writes `bundles/dsh-briefroom-<version>.tgz` using the version in [package.json](package.json).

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

DSH decides how far to investigate each story. Briefroom sets no default limit on searches or page reads. You can ask DSH to limit research for one edition or save a standing request under **Editorial instructions**. The editor coordinates these limits with contributors. Briefroom does not enforce a spending cap.

1. Open **Briefroom** in the sidebar and select **Generate**.
2. **Tell me more** and **Next** reveal existing content without calling the model. Open a source to check the reporting.
3. Use **+** to select stories and ask “What changed since last week’s announcement, and who pays the extra cost?”

Revisit each briefing’s editor chat and Q&A in the **Briefroom** workspace.

## If a briefing takes a while

After about 15 minutes of work, Briefroom sends the lead editor one reminder to wrap up. The clock pauses while waiting for your approval or answers. The editor sees the reminder at the next available step and can continue essential checks. There is no automatic cutoff or spending cap. Select **Stop generation** to stop the attempt yourself.

With the default DeepSeek retry policy, the editor can retry a recognized stream interruption once within the same step. If the latest briefing still fails or you stop it, choose **Try again** in Briefroom. It keeps your instructions and rechecks sources. It reuses the editor chat when safe and starts a fresh one if, for example, you took over the chat or cleared memory. Continuing the chat in DSH alone does not restore permission to publish.

## Research in a chat

Use `/briefroom` in a DSH chat with plugin access to request an edition, find stories or manage preferences. To investigate a question without starting an edition, open a chat in the local Briefroom directory and ask something like “Which reports about this acquisition rely on the same announcement?”

DSH can choose from four additional skills there for public research, event timelines, source learning and editing. They are available to local contributors working in the same directory. Only `/briefroom` appears in the command menu. A regular chat can use the research guidance without gaining permission to publish.

## Customize and schedule

The interface follows DSH’s language. Use the gear to set the briefing language, model, and writing style. You can also ask DSH in a chat with plugin access.

- “Draft a Briefroom schedule for 8 am on weekdays, Shanghai time. Cover AI and games.”
- “Generate one briefing in Japanese. Use at most two subagents this time and avoid game spoilers.”
- “Follow the next stable DSH release. Report it once the release notes are public.”

By default, Briefroom asks the editor to create at most **4 subagents per edition**. You can change or remove the limit globally, for a schedule, or for one edition. Choose **0** for a solo editor. Each subagent counts once across retries, even if it finishes or resumes work. The editor may exceed the requested total. DSH enforces its own concurrency limit.

Under **Schedule**, select **Enable schedule** beside a saved draft. Keep DSH running even if you close the panel. Each edition includes checks for events you follow.

Briefroom works on one edition at a time. A different slot waits and the editor gets a reminder. A later automatic run of the same slot can replace an unfinished automatic run if it covers the same scope and time window. The new editor waits for the old team to finish. Manual runs and articles being saved are protected. Only published editions count toward coverage.

**Pause schedules before disabling or uninstalling Briefroom.** DSH keeps its scheduled tasks. To remove a task and keep its settings, choose **Edit schedule → Delete schedule → Keep draft only**.

If only the local directory is missing, Briefroom tries to recreate it when a task starts. If DSH reports a deleted workspace, a missing task or a changed target, check the original task in DSH. **Keep draft only** then removes the local link and leaves any remaining native task untouched. To resume, confirm the old task won't duplicate delivery, then choose **Enable schedule** and check the next run time.

## Memory and privacy

These options are on by default.

- **Personalized memory** can pick up a short-term interest from one clear question. Starting with the next briefing, DSH can use it after finding candidate stories. You can review, correct, or forget interests. **Next** is neutral. Skipping asks for less repetition of that event. The reviewer assesses whether the feedback also applies to a broader interest.
- **Follow up on bookmarks** uses recent bookmarks as leads when personalization is on. Saving a story never starts tracking it automatically.
- **Source memory** stores reusable research methods and can link evidence to a publishing channel when DSH confirms its identity and homepage. DSH can consult familiar channels after finding a lead.

After publication, Briefroom reviews pending observations and interests in a separate DSH session. You can keep reading while it works. Under **Personalized memory → Memory review session**, choose **Open in DSH** to see what changed, ask why, correct an interest, or stop the review. You can also ask DSH to use a new session next time. Switching or archiving the session keeps your saved interests.

Briefroom stores memory on the DSH host. It uses up to 30 days of observations and can retain a short summary for longer-term interests. The briefing’s model reviews interests across schedules and topics. Each editor receives suggestions within the scope of its briefing. Relevant observations and the history of a reused conversation may go to the model’s provider. Briefroom starts a new session when the provider changes.

Turning personalization off pauses learning and the use of inferred interests. Clearing it erases those interests and their evidence and disconnects the session. Briefings, bookmarks, tracked events, and DSH conversation history remain available.

## Development

Tested with DSH Web `0.4.0-rc.1`. Mobile testing with dsh-Go is pending.

```sh
npm run typecheck
npm test
npm run build
```

[Apache-2.0](LICENSE)
