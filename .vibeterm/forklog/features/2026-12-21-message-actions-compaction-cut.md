# Message actions button, compaction at a chosen message, and revert from a step

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `message-actions`
- First local commit: `6ea4988d9f`
- Current local commit(s): `6ea4988d9f`, `c306e3c3e0`, `48b0b7851a`, `47f3b93719`, `27d50081b8`, `45eb0febc0`, `4dbee8f51b`, `dcffe75f84`, `271e962b7a`, `15271dce7c`, `69bd604ce3`
- Upstream base when introduced: `e945b6adff` (dev-nowaker tip)
- Last checked against upstream: `e945b6adff`
- Upstream: none. v1 engine only; the v2 engine (`packages/core`) has neither `cut` nor `exact`, and a v2 port is pending.

## Original request

Damian, relayed by the implementing session [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds):

> perfect, plus in tui, let me click any message to open modal where i pick compact before this message, and compact after this message (or on eligible messages only, i don't know if compaction can be triggered after a tool call but no turn ended). actually maybe only on my prompts for now, since clicking on say tool calls has expand/collapse, which would conflict with modal with options list. so i have an idea - for messages like tool calls - only if they can be compacted from - on the right, e.g.
>
> ```
> Click to expand · 00:13:04 · 1.8s                   [ actions ]
> ```
>
> actions button that will show similar modal to what shows on my prompt click

> in there, include reverts also (because why can't we revert to a given point? we can, my cli scripts can do anything, only opencode cannot because no), and any action that makes sense.
>
> and i like it so mmuch that i'd like this to be behind a setting switch, default on, for this to also work on prompts. so the click on prompt no longer opens that modal, only on actions button does.

## Goals

- An `[ actions ]` button on the footer of prompts, block tools and answers opens Message Actions, which now offers Compact before / Compact after this message and revert from any step.
- `session.summarize` accepts `cut: { messageID, side }`: everything before the cut is summarized, everything from it on stays verbatim through the existing `tail_start_id`, whatever its size.
- `session.revert` accepts `exact` to start at a step inside a turn, through the existing snapshot/patch path.
- tui.json `message_actions.prompt_button` (default `true`) moves prompts from click-to-open to the button; `false` restores clicking the prompt.

## Non-goals

- Cutting inside one assistant message: cuts and exact reverts land on message boundaries only, so a `tool_use` never loses its `tool_result`.
- Inline one-line tool rows and compaction summaries get no button.

## Rationale and constraints

- Opus 5.6 sessions overflowed and every automatic compaction failed; the only recovery was a hand-chosen cut.
- Behavior change for every session: a failed compaction (request plus errored attempt) is no longer sent to the model or summarized later.
- A refused cut stores nothing: `SessionCompaction.checkCut` runs before `SessionRevert.cleanup`, counts a pending revert as applied, and shares `cutStart` with `cut`, so the two refuse in the same cases. The busy check lives in the service.
- The engine advertises `messageCut: 1` in `/global/health`; the TUI checks it before each cut or step revert and refuses locally ("This server cannot stop at a chosen message. Nothing was changed") on older servers, v2 and vibeterm-api.
- After a cut the model gets a synthetic note with a `[vibeterm_metadata]` block (`call: compaction_cut`, held-back count, first and last id, `compacted_at` with its `compacted_at_local` sibling), then the original messages.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `6ea4988d9f` | 2026-12-21 | Compact at a chosen message; revert from a step | `SessionCompaction.cut`, `CompactionPart.cut`, `SessionRevert.revert` `exact`, `withoutFailedCompactions` in `message-v2.ts` |
| `c306e3c3e0` | 2026-12-21 | Message Actions from a footer button with compact and step reverts | `packages/tui/src/routes/session/dialog-message.tsx`, `index.tsx`, `message_actions.prompt_button` |
| `48b0b7851a` | 2026-12-21 | A spinner row without a text reference no longer crashes the session screen (came in with `ade088756e`) | `approved-action-row.test.tsx` |
| `47f3b93719` | 2026-12-21 | Test: busy refusal of a cut and an exact revert | `test/server/httpapi-session.test.ts` |
| `27d50081b8` | 2026-12-21 | A refused cut keeps a pending revert; busy check in the service | `SessionCompaction.checkCut`, `cutStart` |
| `45eb0febc0` | 2026-12-21 | `compacted_at_local` in the cut note | `cutNote` in `compaction.ts` |
| `4dbee8f51b` | 2026-12-21 | TUI asks `/global/health` `messageCut` before a cut or step revert | `requireMessageCut`, health response `messageCut` |
| `dcffe75f84` | 2026-12-21 | Test: redo after an exact revert with files | `revert-compact.test.ts` |
| `271e962b7a` | 2026-12-21 | A cut is allowed when the pending revert's message no longer exists, because applying that revert removes nothing | `cutStart` in `packages/opencode/src/session/compaction.ts`; `compaction.test.ts` |
| `15271dce7c`, `69bd604ce3` | 2026-12-21 | The TUI's check whether the server supports a cut gives up after 10 s and says nothing was changed. The second commit races a timer against the answer, because a TUI that reaches its server through a worker never passes the abort on | `requireMessageCut` in `packages/tui/src/routes/session/compact-cut.ts`; `packages/tui/test/routes/session/compact-cut.test.ts` |

## Verification

- Reported by [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) on m4max: compaction 71, revert-compact 17, httpapi-session 70, prompt 137, pause 84, message-actions 9 and 16 more TUI files passing; pre-push typecheck of all 30 packages passed; a real cut on a copy of a stuck 348-message session (Opus 5.6 via Meridian) held back 21 messages and dropped 14 failed compactions, and the next turn was accepted.
- Oracle reviews by coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu): CHANGES on `48b0b7851a` (refused cut could lose redo), then ACCEPT on the delta `47f3b93719..dcffe75f84`.
- Not yet verified: a cut with OMO and the compaction retention plugin loaded; installed builds on m4max and mini.

## Timeline

- 2026-12-21 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - initial build and review fixes; landed on `dev-nowaker` `e945b6adff..dcffe75f84` by [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu).

## Current maintenance notes

- v2 port pending: hide or refuse the cut and exact actions on a v2 engine until `packages/core` has them (the `messageCut` capability already refuses).
- opencode-tools registers `call: compaction_cut` in `_lib/content-class/deliveries.ts`.
- Both follow-ups from review are closed: a revert whose message no longer exists no longer blocks a cut (`271e962b7a`), and `requireMessageCut` gives up after 10 s (`15271dce7c`, `69bd604ce3`).
