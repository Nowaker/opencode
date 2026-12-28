# The saved context of a summary is one line until it is clicked

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/fold-saved-context`, on `copy-modes`
- First local commit: `4ef8be75d5`
- Current local commit(s): `4ef8be75d5`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Original request

Damian, 2026-12-15 (`msg_277638766001ZT2nAzQdGZ5xhu`):

> tui: `<!--vibeterm-ledger-end-->` thingie - it should be click to expand/collapse. it's massive, not needed to be seen by default. settable by vibeterm settings, default: true (collapse).

## Goals

- The record Vibeterm adds to a compaction summary (opencode-tools `_lib/compaction-ledger`) shows as `▸ Saved context · N records`; a click opens and closes it.
- `transcript.collapse_saved_context` (default `true`); `false` starts it open. opencode-tools has a settings row for it on `feat/saved-context-setting`.
- Find in chat looks into it and opens it on a match. A copy takes the line, an expanded copy the whole record.

## Non-goals

- Changing the stored summary or what the model reads.
- Folding the same markers in an ordinary answer.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `4ef8be75d5` | 2026-12-28 | The folded line, its setting, find and copy | `splitSavedContext` in `packages/tui/src/util/saved-context.ts`; `TextPart` and `SpeechText` in `routes/session/index.tsx`; `savedContextRowID` in `routes/session/find-projection.ts`; `open` of `TranscriptDisclosure` |

## Verification

- See the [session record](../sessions/2026-12-28-saved-context-folded.md#verification).

## Timeline

- 2026-12-28 [`ses_d447e4b30ffeFTfT1bGTN6ZwN7`](../sessions/2026-12-28-saved-context-folded.md) - replaces `2aafa488a5` of `feat/tui-ui-batch`, which was never merged.

## Current maintenance notes

- The markers and the `### ` of each record come from opencode-tools `_lib/compaction-ledger/text.ts`. A change there needs one in `saved-context.ts`.
