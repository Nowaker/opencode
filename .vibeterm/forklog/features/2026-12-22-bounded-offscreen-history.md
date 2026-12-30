# Settled history leaves memory once nothing shows it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `bound-settled-history`
- First local commit: `efdccecf8c`
- Current local commit(s): `efdccecf8c`, `1215c942fb`, `0bbcf7404e`, `f231bd3601`, `2337f98635`, `95dfb127fd`, `4c18c88850`, `77ea658fea`, `3f7ebdc866`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none.

## Original request

TBD - no surviving prompt of the user's found. Coordinator `ses_daccd90c8ffezFfuTK3WviUHJ7` started [`ses_d97931f9affeId4jplKLWf9f7W`](https://portal.vibeterm.m2pro.ts.nowaker.net/session/ses_d97931f9affeId4jplKLWf9f7W) to:

> Own causal diagnosis and fix of long-lived OpenCode v1 TUI memory on m2pro

## Goals

- `transcript.bound_offscreen_history` releases a session's messages and parts from the TUI's store once nothing on screen uses them, everything in them is finished and the engine reports the session idle. Opening the session reads it again.
- Off by default. `VIBETERM_BOUND_OFFSCREEN_HISTORY=1` turns it on when the setting is unset; Vibeterm sets it for the tabs it launches.

## Non-goals

- Deleting anything stored, or limiting the history of a session on screen.

## Rationale and constraints

- A TUI kept every session it had shown, subagents included, for as long as it ran.
- Eligibility is read from the store when the sweep runs, not remembered from the first read, so a session that ran a turn can be released too.
- A reread must never undo a newer event: live writes win over the response, and every part is stored even when its message is not loaded yet.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `efdccecf8c`, `2337f98635` | 2026-12-22 | the setting, its environment default and docs | `Transcript.bound_offscreen_history` (`packages/tui/src/config/index.tsx`); `tui.mdx`; `specs/tui-plugins.md` |
| `1215c942fb`, `0bbcf7404e`, `f231bd3601` | 2026-12-22 | release, and holds by routes, dialogs and pending prompts | `packages/tui/src/context/history-residency.ts`; `sync.session.hold` (`sync.tsx`) |
| `95dfb127fd`, `4c18c88850` | 2026-12-22 | sessions that ran live are released; one reread per burst of invalidations | `releasable`, `resyncHeld` (`sync.tsx`) |
| `77ea658fea`, `3f7ebdc866` | 2026-12-22 | live writes survive a reread; finished parts of a hidden message do not keep a session | `touchPart`, `releasable` (`sync.tsx`) |
| `be7a161c9b` | 2026-12-26 | a text part whose `time` is null no longer makes the check throw, which kept the chat in memory (about 460 times a day on mini and m4max) | `settledPart` (`history-residency.ts`) |
| `434ecb9d80` | 2026-12-30 | the same null in a thought: `time: null` ended the TUI in "opencode crashed", `end: null` was shown as a date in 1970 | `ReasoningPart` (`routes/session/index.tsx`); `activeReasoning` (`transcript-classifier.ts`) |

## Verification

- Landing, on the cherry-picked tree: `tsgo --noEmit` in `packages/tui` and `packages/opencode` clean; residency 23, config with admission 46, chat-find with find-older 19, message-actions with automatic-input-view 16 pass, 0 fail. Eight patch-ids equal the reviewed commits. `f231bd3601` had a conflict in `dialog-fork-from-timeline.tsx`, resolved as the reviewer specified: this branch's hold around dev-nowaker's `messagePrompt`.
- Reviewed by oracle, accepted: [`ses_d619b8af9ffeKhxQD0hhURid1m`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d619b8af9ffeKhxQD0hhURid1m).
- Manual surface: not tried in a real tab after the cherry-pick. No test covers the timeline Fork dialog.

## Timeline

- 2026-12-22 [`ses_d97931f9affeId4jplKLWf9f7W`](https://portal.vibeterm.m2pro.ts.nowaker.net/session/ses_d97931f9affeId4jplKLWf9f7W) - build and review rounds.
- 2026-12-22 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - landed.
- 2026-12-30 [`ses_d447e4b30ffeFTfT1bGTN6ZwN7`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d447e4b30ffeFTfT1bGTN6ZwN7) - [a thought without a time](../sessions/2026-12-30-reasoning-without-time.md).

## Current maintenance notes

- Code that reads a session's messages or parts across an `await` holds it with `sync.session.hold(id)` and releases it afterwards, or the history can go meanwhile.
- `sync.data` and a plugin's `api.state` may lack a session that is not on screen. Missing there does not mean deleted.
- An engine older than the TUI can send an absent field as null. Compare a part's `time` and its `start` and `end` with `== null`, not with `undefined`.
