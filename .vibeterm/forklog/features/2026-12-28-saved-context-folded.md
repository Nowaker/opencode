# The saved context of a summary is one line until it is clicked

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/fold-saved-context`, on `copy-modes`; `fix/click-folds-found-output`
- First local commit: `4ef8be75d5`
- Current local commit(s): `4ef8be75d5`, `0e3197df8c`, `1ff3454553`, `d00d23ef8a`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Original request

Damian, 2026-12-15 (`msg_277638766001ZT2nAzQdGZ5xhu`):

> tui: `<!--vibeterm-ledger-end-->` thingie - it should be click to expand/collapse. it's massive, not needed to be seen by default. settable by vibeterm settings, default: true (collapse).

## Goals

- The record Vibeterm adds to a compaction summary (opencode-tools `_lib/compaction-ledger`) shows as `▸ Saved context`; a click opens and closes it.
- `transcript.collapse_saved_context` (default `true`); `false` starts it open. opencode-tools has a settings row for it on `feat/saved-context-setting`.
- Find in chat looks into it and opens it on a match. A copy takes the line, an expanded copy the whole record.

## Non-goals

- Changing the stored summary or what the model reads.
- Folding the same markers in an ordinary answer.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `4ef8be75d5` | 2026-12-28 | The folded line, its setting, find and copy | `splitSavedContext` in `packages/tui/src/util/saved-context.ts`; `TextPart` and `SpeechText` in `routes/session/index.tsx`; `savedContextRowID` in `routes/session/find-projection.ts`; `open` of `TranscriptDisclosure` |
| `0e3197df8c` | 2026-12-28 | A click closes any fold find opened, until find goes to another match or until the note around it is opened again; find opens a hidden progress note around the saved context and scrolls to the match in it; no count in the line; a record without its end marker stays as written | `findReveal` and `closedAt` of `TranscriptDisclosure`; `revealing` in `find-session.ts`, `chosen` in `find-state.ts`; `savedContextPartID` in `find-projection.ts`, used by `matchY` in `find-jump.ts` |
| `1ff3454553` | 2026-12-28 | The record ends at the last end marker | `splitSavedContext` |
| `d00d23ef8a` | 2026-12-29 | A click also closes the other parts find opened: a command, a tool's input and output, what a read or grep found, a written file, a thought, the details of an error | `createFindFold` in `routes/session/find-fold.ts`, used by `TranscriptDisclosure`, `Shell`, `GenericTool`, `useFoundOutput`, `useBlockCollapse`, `ReasoningPart` and `ErrorBox`; `test/routes/session/find-fold.test.tsx` |

## Verification

- See the [session record](../sessions/2026-12-28-saved-context-folded.md#verification).

## Timeline

- 2026-12-28 [`ses_d447e4b30ffeFTfT1bGTN6ZwN7`](../sessions/2026-12-28-saved-context-folded.md) - replaces `2aafa488a5` of `feat/tui-ui-batch`, which was never merged. `0e3197df8c` and `1ff3454553` after the reviews.
- 2026-12-29 [`ses_d447e4b30ffeFTfT1bGTN6ZwN7`](../sessions/2026-12-29-click-folds-what-find-opened.md) - the parts with a state of their own. Evidence: `d00d23ef8a`.

## Current maintenance notes

- A new part of the chat that find can open takes `createFindFold`, not a signal of its own.
- The markers come from opencode-tools `_lib/compaction-ledger/text.ts`. A change there needs one in `saved-context.ts`.
