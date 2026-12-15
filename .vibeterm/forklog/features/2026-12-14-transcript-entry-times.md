# Transcript entries say when they were sent and when a mid-turn prompt was read

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/tui-transcript-visibility`
- First local commit: `371b6449b6`
- Current local commit(s): `371b6449b6`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`), on `dev-nowaker` `0976097edf`
- Last checked against upstream: `006d837c50`

## Original request

Damian, 2026-12-14, about a notice rendered as "The session you asked to be told about still running past the deadline you set. 17:21:01 · read mid-turn · msg_...":

> add: read mid-turn [TIMESTAMP HERE] - so it's clear how long it waited. and screen all entries that end up in tui chat log - for missing properties like time submitted, how long it ran (if it applies), etc. - and add where missing. all of these elements that we add on top of opencode defaults should be tui.conf configurable, like all the other ones we added.

## Goals

- A prompt read mid-turn shows when the turn read it and how long it waited: `read mid-turn 10:21 PM after 3m 9s`.
- Entries that showed no time at all show when they were sent: Vibeterm and plugin notes and notices, QUEUED / PAUSED / INBOX prompts (the badge used to take the time's place) and SUBMITTING previews.
- Every element this fork adds is a `tui.json` `entry_details` knob, default on, documented in `tui.mdx` "Entry details" and in the schema description.

## Non-goals

- No invented times: where the stored data has no time, the audit says so and nothing is added.
- opencode's own `footer` elements keep their defaults; `entry_details` adds to them.

## Rationale and constraints

- The read time is the start of the step that took the prompt in: the assistant message whose `parentID` is the prompt (`promptDeliveries`, `next.time.created`). No separate read event exists; this message is the stored record of the read.
- Permission and question prompts dock below the transcript; their asking tool part's start time is already shown by `footer.time: tool`, so no new element was added there.

## Entry audit

Times as of `371b6449b6`. "Knob" is the `tui.json` key that governs the element; `footer.*` keys are the fork's earlier footer settings.

| Entry | Renderer | Shown before | Stored time data | Added | Knob |
|---|---|---|---|---|---|
| Typed prompt | `UserMessage` (`routes/session/index.tsx`) | Sent time when `footer.time` selects `user` (or `/timestamps`) | `message.time.created` | Nothing; already configurable | `footer.time` |
| Prompt badged QUEUED / PAUSED / INBOX | `UserMessage`, `deliveryBadge` (`prompt-delivery.ts`) | Badge only; it replaced the sent time; INBOX wake=later also shows `wakes <time>` | `message.time.created`; wake deadline computed | Sent time after the badge | `entry_details.submitted_time` |
| Prompt read mid-turn | `UserMessage`, `promptDeliveries` | `read mid-turn`, no time | Prompt `time.created`; reading step's `time.created` | `read mid-turn <time> after <wait>` (`readAt` on `PromptDelivery`) | `entry_details.read_time`, `entry_details.read_wait` |
| Vibeterm delivery / plugin notice (finish notices, `vibeterm_bash_exit`, queued notes) | `UserMessage` + `VibetermSection` (`provenance.tsx`) | Time only with `footer.time: user` | `message.time.created` | Sent time without `footer.time` | `entry_details.submitted_time` |
| SUBMITTING / ACCEPTED / UNCONFIRMED preview | `SubmittingPrompt` | Status badge only | Admission entry `time.created` | Sent time after the badge | `entry_details.submitted_time` |
| NOT SENT row (refused prompt) | `RefusedPrompt` | New in `44b67d0bba` | Refusal `time.refused` | Refusal time | `entry_details.refusal_time` (row: Errors filter) |
| Assistant text / final answer | `AssistantMessage`, `TextPart` | Turn end, own duration, prompt-to-end total | `time.created`, `time.completed`; text part `time` | Nothing | `footer.time`, `footer.duration`, `footer.total` |
| Reasoning | `ReasoningPart` | End time and duration | part `time.start` / `time.end` | Nothing | `footer.time`, `footer.duration` |
| Tool call (generic, Bash, task) | `ToolPart`, `formatToolTimestamp` | Start time and stopwatch while running; end time and duration after | `state.time.start` / `end` | Nothing | `footer.time`, `footer.duration` (`tool`) |
| Backgrounded Bash call | `Shell` + `BackgroundJobRow` | Nothing (the bg-send bug) | `state.time.end` (moment it moved); exit notice summary | `IN BACKGROUND ... since <time>`; `BACKGROUND DONE ... after <ran>` | `entry_details.background_jobs` |
| Subagent (task) | task tool, `formatCompletedSubagentDetail`; `SubagentFooter` | Task call time/duration; completed detail duration | Child messages' times | Nothing; covered by the task tool's duration | `footer.duration` (`tool`) |
| Compaction divider | `UserMessage` compaction block | Start time | `message.time.created` | Nothing | `footer.time` (`compaction`) |
| Assistant error | `AssistantMessage` error box | Failure time | `time.completed` / `time.created` | Nothing | `footer.time` (`error`) |
| Permission prompt | `PermissionPrompt` (`permission.tsx`) | None | No request time; asking tool part `time.start` | Nothing; the tool part shows it | `footer.time` (`tool`) |
| Question prompt | `QuestionPrompt` (`question.tsx`) | Times inside the text dated by the asking tool | No request time; asking tool part `time.start` | Nothing; the tool part shows it | `footer.time` (`tool`) |
| Approved-action row | `ApprovedActionRow` | None | None (`ApprovedActionActivity` stores no time) | Nothing; no data | - |

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `371b6449b6` | 2026-12-14 | `readAt` for mid-turn prompts; read time and wait, sent time on badged and delivered entries and previews, refusal time; four `entry_details` knobs; docs | `PromptDelivery.readAt` in `packages/tui/src/routes/session/prompt-delivery.ts`; `UserMessage`, `SubmittingPrompt`, `RefusedPrompt` in `routes/session/index.tsx`; `EntryDetails` in `packages/tui/src/config/index.tsx`; `tui.mdx` "Entry details" |

## Verification

- `test/routes/session/prompt-delivery.test.ts` 16 pass; "a prompt read mid-turn carries when the step that read it started" red before (`readAt` missing).
- `test/routes/session/transcript-filter-dialog.test.tsx` 13 pass; "a prompt read mid-turn says when the turn read it and how long it waited" red with the source change stashed; the knobs-off test hides both.
- `prompt-preview.test.tsx` + `provenance.test.tsx` 29 pass; `in-text-time-user.test.tsx` + `prompt-footer.test.tsx` 9 pass; `bun typecheck` in `packages/tui` clean.
- Real TUI from source with a scripted model: a prompt sent during a 25 s foreground Bash call read `QUEUED 10:28 PM`, then `read mid-turn 10:28 PM after 26.8s`; a wake=never note stored over HTTP read `INBOX 10:29 PM`.

## Timeline

- 2026-12-14 [`ses_d885410d8ffel83H6dWMFM5Kqc`](../sessions/2026-12-14-tui-transcript-visibility.md) - initial build. Evidence: `371b6449b6`.

## Current maintenance notes

- `entry_details` is a fork-only `tui.json` key. Vibeterm changes TUI knobs only through its settings (`opencodeTui.<key>`); register these there if Vibeterm should enforce them.
- If upstream records an explicit read time for queued prompts, prefer it over the reading step's `time.created`.
