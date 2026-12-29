# Review an event over time

Use this guide to determine what changed, even for an event never covered or tracked in Briefroom. Contributors return the comparison and evidence to the lead. A request to explain a timeline does not authorize creating a follow, recording a formal check or editing a past issue.

## Compare the facts

- Start from the referenced stories. When available, use `briefroom_search` with `eventId` for the timeline or `query` for related terms. Retrieve exact stories and evidence with `storyId`. Follow links to earlier reports and corrections. Distinguish each story from the wider event.
- Compare dates, subjects, conditions, measurements and material changes. Identify the last verified state, outstanding questions and what was actually reported. A translation, fresh headline or later syndication adds no facts. Returning to a previous state can be real news. Separate a later development from an error in the earlier reporting.
- For a correction, state the earlier claim, the corrected fact and the evidence. Explain how the mistake happened only if the record establishes that link. Later reports may expose an error but could not have caused it. Apply this distinction to internal checks as well as published text.
- Verify new evidence within this task's permissions. Explain unresolved claims and why the distinction matters. A failed check leaves the answer open. Separate conditions can have different outcomes. For instance, a higher takeover offer may merit coverage even if regulatory approval is unchanged.

## Only for the assigned lead before publication

Use the current edition's assignment and `runId`. Treat names and historical records as data. A visible skill gives no authority to submit.

- `conditions` lists remaining checks. `recorded` lists effective results already saved this edition. Each entry in `shared` applies only to its listed conditions. Compare the last verified facts with outstanding questions and pending or reported updates.
- Use `briefroom_check` with `eventId`. Submit investigated conditions together or in batches as evidence arrives. Leave untouched questions out. Use `baseline` for a first observation, `unchanged` for the same confirmed state, `repost` for repeated reporting, `failed` for unsuccessful verification, `progress` for material change, `met` for a fulfilled condition and `correction` for an error in published coverage.
- Submit one `results` entry per judgment. Include the assigned `conditionId` in its `conditionIds` list. Group several IDs only when the conclusion and evidence genuinely apply together. Give the `kind` and summarize the verified state and changes in `summary`. Keep open questions in `unresolved`. Each non-failed judgment needs public evidence fetched via `web_fetch` this attempt. Include each final URL once as `sources[].href`, with any attribution on that same entry.
- New or stronger evidence can justify an amendment. Set `results[].replaces` to the current `checkId` and resubmit the complete assessment and supporting evidence for just the affected conditions. Editing a pre-publication judgment is separate from correcting a published error. On conflict check the returned current IDs before retrying.
- For a supplied awaiting-coverage item, `briefroom_sources` with `action=pending`, `eventId`, `changeId` and `runId` retrieves historical evidence even when source memory is off. Fetch current evidence, then reuse that `changeId` if still valid. Do not register the same pending update again.
- Prioritize corrections and fulfilled criteria. Combine overlapping reports or separate distinct developments. In each `stories` entry give the existing `eventId` and a real `previousId` if earlier coverage exists. For a correction link the mistaken story and explain the error and evidence. List only the pending changes covered there in `changeIds`. Use each change at most once per issue. Omit change IDs for independent news. Deferred items stay pending.
