# A TUI plugin can observe the person's own typing and scrolling

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `native-human-activity`
- First local commit: `1e2b1f8837`
- Current local commit(s): `1e2b1f8837`, `cd3f07d409`, `7da751db84`, `20fde32d63`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none.

## Original request

Damian, quoted by the requesting session [`ses_d6eb0a726ffeq6i2hMgTnqvLtl`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d6eb0a726ffeq6i2hMgTnqvLtl):

> i want what already works being recorded, so deploy without cockblocking.

The first prompt that asked for it was not looked up. Reconstructed goal: scrolling and unsent prompt typing in OpenCode should count as activity in his time drafts.

## Goals

- `api.activity.observe(listener)` tells a TUI plugin when the person drafts a prompt (`prompt-draft`) or scrolls the transcript (`transcript-scroll`).
- Only the person's own gestures are reported. Restored, injected and recalled text, streaming, Find and layout are not.

## Non-goals

- Reporting content: an event is exactly `{ kind, sessionID, atMs }`.
- Storing anything. The consumer is `human-activity.ts` in opencode-tools' `opencode-vibeterm-route-plugin`.

## Rationale and constraints

- The listener runs on the TUI thread after the key or scroll was applied. An observer that throws is caught, but a slow one blocks the interface, so observers must do no I/O.
- `activity` is optional in the plugin API. A plugin checks for it, so older engines record nothing and rollout order does not matter.
- Keys a program sends to the pane with `tmux send-keys` cannot be told from typing.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `1e2b1f8837` | 2026-12-21 | the observer API, removed with its plugin | `activity` in `packages/plugin/src/tui.ts`; `packages/opencode/src/plugin/tui/runtime.ts` |
| `cd3f07d409` | 2026-12-21 | reports from the prompt's key handler, the page, half-page and line scroll commands and the vertical wheel | `handleKeyPress` in `component/prompt/index.tsx`; `observeTranscriptScroll` in `routes/session/index.tsx` |
| `7da751db84`, `20fde32d63` | 2026-12-22 | real PTY test against the real collector | `packages/opencode/test/cli/tui/native-activity-runtime.test.ts` |

## Verification

- Landing, on the cherry-picked tree: `tsgo --noEmit` clean in `packages/plugin` and `packages/tui`. `NATIVE_ACTIVITY_TOOLS_ROOT=<opencode-tools master> bun test test/cli/tui/native-activity-runtime.test.ts` - 1 pass, 32 checks. An earlier run failed at load 95 on the 25 s registration wait that `20fde32d63` raises.
- Reported by the requesting session: the cold Home draft and cold session scroll cases (`NATIVE_ACTIVITY_COLD=1`) also pass.
- Reviewed by oracle, accepted: [`ses_d612c83a4ffeu1i7d094Ey40Xv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d612c83a4ffeu1i7d094Ey40Xv).

## Timeline

- 2026-12-22 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - reviewed and landed.

## Current maintenance notes

- A new transcript scroll command must go through `observeTranscriptScroll`, or it is not counted.
- Known gaps, all undercounting: first/last message, message, prompt and block navigation, scrollbar and selection drags, "Older chat", and backspace, delete, newline, undo, paste, shell mode and dialogs in the prompt.
- No test covers a throwing observer or removal on dispose, and `packages/opencode/specs/tui-plugins.md` does not list `api.activity`.
