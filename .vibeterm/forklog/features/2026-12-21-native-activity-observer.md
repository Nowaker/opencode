# A TUI plugin can observe the person's own typing and scrolling

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `native-human-activity`, `activity-observer-followups`, `activity-dialog-jumps`
- First local commit: `1e2b1f8837`
- Current local commit(s): `1e2b1f8837`, `cd3f07d409`, `7da751db84`, `20fde32d63`, `ad1889d1ab`, `95a0a7b466`, `5db15d4146`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none.

## Original request

Damian, quoted by the requesting session [`ses_d6eb0a726ffeq6i2hMgTnqvLtl`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d6eb0a726ffeq6i2hMgTnqvLtl):

> i want what already works being recorded, so deploy without cockblocking.

The first prompt that asked for it was not looked up. Reconstructed goal: scrolling and unsent prompt typing in OpenCode should count as activity in his time drafts.

## Goals

- `api.activity.observe(listener)` tells a TUI plugin when the person drafts a prompt (`prompt-draft`) or scrolls the transcript (`transcript-scroll`).
- Jumps through the transcript by key (first, last, last user message, next and previous message, block and landmark) count as scrolling.
- Only the person's own gestures are reported. Restored, injected and recalled text, streaming, Find and layout are not.

## Non-goals

- Reporting content: an event is exactly `{ kind, sessionID, atMs }`.
- Storing anything. The consumer is `human-activity.ts` in opencode-tools' `opencode-vibeterm-route-plugin`.

## Rationale and constraints

- The listener runs on the TUI thread after the key or scroll was applied. An observer that throws is caught, but a slow one blocks the interface, so observers must do no I/O.
- `activity` is optional in the plugin API. A plugin checks for it, so older engines record nothing and rollout order does not matter.
- Keys a program sends to the pane with `tmux send-keys` cannot be told from typing here. The recorder in opencode-tools leaves them out by checking that a terminal showing the tab had input (`gesture-presence.ts`).
- A command counts only when a key press ran it: `moveTranscript` checks for the key's raw input, which a dispatched command does not have.
- The page, half-page and line keys work while a dialog is open: they close it and move the transcript, and that counts. Only the wheel is checked for an open dialog, because it can turn over one.
- Dragging the scrollbar or a selection is left out on purpose: one drag is many events, and wheel and keys already show the reader is there.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `1e2b1f8837` | 2026-12-21 | the observer API, removed with its plugin | `activity` in `packages/plugin/src/tui.ts`; `packages/opencode/src/plugin/tui/runtime.ts` |
| `cd3f07d409` | 2026-12-21 | reports from the prompt's key handler, the page, half-page and line scroll commands and the vertical wheel | `handleKeyPress` in `component/prompt/index.tsx`; `observeTranscriptScroll` in `routes/session/index.tsx` |
| `7da751db84`, `20fde32d63` | 2026-12-22 | real PTY test against the real collector | `packages/opencode/test/cli/tui/native-activity-runtime.test.ts` |
| `ad1889d1ab` | 2026-12-22 | transcript jumps count; the PTY test types through an attached terminal that owns its tmux server; `api.activity` documented | `moveTranscript` in `routes/session/index.tsx`; `### Activity` in `packages/opencode/specs/tui-plugins.md` |
| `95a0a7b466` | 2026-12-22 | tests for a throwing observer and removal on dispose | `packages/tui/test/component/prompt-activity.test.tsx`; `packages/opencode/test/cli/tui/plugin-lifecycle.test.ts` |
| `5db15d4146` | 2026-12-22 | a scroll key that closes a dialog and moves the transcript is reported; the check for an open dialog ran before the move and dropped it | `observeTranscriptScroll` and the wheel's `processMouseEvent` in `routes/session/index.tsx` |
| `b582a1c6be` | 2026-12-22 | test only: `withPrompt` empties its prompt before it ends, so the next test file does not start with its text. `prompt-startup-draft` failed after `prompt-activity` | `packages/tui/test/fixture/prompt-app.ts` |
| `7e8bc0a081` | 2026-12-24 | test only: the PTY test expects one recorded gesture per 15 s for each kind and session, as the opencode-tools recorder stores them now; `api.activity` still reports every event | `packages/opencode/test/cli/tui/native-activity-runtime.test.ts` |

## Verification

- Landing, on the cherry-picked tree: `tsgo --noEmit` clean in `packages/plugin` and `packages/tui`. `NATIVE_ACTIVITY_TOOLS_ROOT=<opencode-tools master> bun test test/cli/tui/native-activity-runtime.test.ts` - 1 pass, 32 checks. An earlier run failed at load 95 on the 25 s registration wait that `20fde32d63` raises.
- Reported by the requesting session: the cold Home draft and cold session scroll cases (`NATIVE_ACTIVITY_COLD=1`) also pass.
- Reviewed by oracle, accepted: [`ses_d612c83a4ffeu1i7d094Ey40Xv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d612c83a4ffeu1i7d094Ey40Xv).
- `ad1889d1ab`, `95a0a7b466`, before their rebase onto `f8770e4435`, on macOS: the PTY test passes with and without the opencode-tools recorder, the cold cases pass, and it fails on the first jump when the `routes/session/index.tsx` change is removed. After SIGKILL of the test process its tmux client, tmux server and OpenCode were gone within 200 ms.
- After the rebase: typecheck clean in all 30 packages.

## Timeline

- 2026-12-22 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - reviewed and landed.
- 2026-12-22 [`ses_d6eb0a726ffeq6i2hMgTnqvLtl`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d6eb0a726ffeq6i2hMgTnqvLtl) - counted transcript jumps, closed the test and documentation gaps found in review.
- 2026-12-22 [`ses_d6eb0a726ffeq6i2hMgTnqvLtl`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d6eb0a726ffeq6i2hMgTnqvLtl) - scroll keys over a dialog (`5db15d4146`). The PTY test has a case for it; the commit states no result.
- 2026-12-22 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - `0ad19fb81e`, test only: three type errors in `native-activity-runtime.test.ts` failed the pre-push typecheck of every branch cut from `dev-nowaker`.

## Current maintenance notes

- A new command that moves the transcript must be wrapped in `moveTranscript`, or it is not counted.
- Known gaps, all undercounting: the transcript following the selection in the "Jump to message" and "Fork session" dialogs (`DialogSelect` also calls `onMove` when its filter or current item changes), scrollbar and selection drags, "Older chat", and backspace, delete, newline, undo, paste, shell mode and dialogs in the prompt.
