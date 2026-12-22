# A waiting prompt stays at the bottom, and its footer says when it was read

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `queued-prompt-order`
- First local commit: `e2903791b5`
- Current local commit(s): `e2903791b5`, `36ff4a18b3`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none.

## Original request

Damian, `msg_27c87dc280017tZ6FqZuf5OPVo`, 2026-12-16:

> also, when a message is QUEUED, it's plucked in a place where it arrived to the sqlite but it shouldn;'t be like that. it should be stickied to the bottom, and only persist its location when it gets read, whether mid-turn or after turn end.
>
> queued messages should bear timestamp of arrival (the moment tui becomes aware of it). and when it's read, timestamp of arrival, and timestamp of being read.

The rest of that message, which queued prompts a running turn reads, is the separate branch `queued-prompt-match`.

## Goals

- A prompt no step has read yet is drawn below everything else. Once read, it stays just before the step that read it, also after a restart.
- Its footer shows when it was submitted and when a turn started on it or read it mid-turn.

## Non-goals

- Changing the stored order. Revert, undo and transcript export keep it.
- Moving notices, compaction requests, or anything before a gap of unloaded history.

## Rationale and constraints

- The place is derived from stored messages, the first later step whose prompt is this one or a newer one, so nothing new is stored.
- A finished compaction summary counts as having read the prompts stored before it, as `MessageV2.answered` does on the server. A failed or running one leaves them QUEUED.
- Reverting from a moved prompt also removes steps drawn above it, because revert follows the stored order; `tui.mdx` says so.
- A prompt that compaction stores again behind its summary shows the copy's time.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `e2903791b5` | 2026-12-22 | drawn order for the transcript, block navigation, Find and the approved-action row; footer with submit and read times | `transcriptOrder`, `promptDeliveries` (`packages/tui/src/routes/session/prompt-delivery.ts`); `transcript`, `findOrder` and `UserMessage`'s `details` (`index.tsx`); `Locale.timeAfter` |
| `36ff4a18b3` | 2026-12-22 | test for Find next and previous through a moved prompt; docs line on reverting | `packages/tui/test/routes/session/queued-prompt-order.test.tsx` |

## Verification

- Landing, on the tree with the question list: `tsgo --noEmit` in `packages/tui` clean; prompt-delivery and queued-prompt-order 30 pass, automatic-input-view and chat-find 16 pass, message-actions 9 pass, 0 fail.
- Reviewed by oracle, accepted: [`ses_d619b0849ffex62vV5gEnQz8zk`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d619b0849ffex62vV5gEnQz8zk). The later rebase conflict in `UserMessage` was checked by the coordinator.
- Manual surface: not tried in a real tab before landing.

## Timeline

- 2026-12-22 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - initial build.
- 2026-12-22 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - reviewed and landed.

## Current maintenance notes

- Anything that walks the transcript as the user sees it reads `transcript()`; anything that acts on history reads `messages()`.
