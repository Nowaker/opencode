# The TUI shows the prompt an automatic compaction continues with

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `compaction-continue-visible`
- First local commit: `102d4e4f38`
- Current local commit(s): `102d4e4f38`, `d174a0b681`, `a61004b34b`, `01a899f466`, `44be3c0924`, `e2fcefa2f0`, `43c237a49d`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`
- Upstream: none.

## Original request

Damian, relayed by coordinator [`ses_d797831efffeXjbIxgnRvQ39Nn`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d797831efffeXjbIxgnRvQ39Nn):

> it;s a visiblity problem. compaction trigger adds `--------- compaction ----------` into the output but absolutely nothing was printed afterwards. agsin, we don't even know the stage of prompt processing it's stuck in.

> how are continuations involved here? why are they not visible to tthe user? if it's an automatic promtp from somewhere, why do i not see it?

## Goals

- After an automatic compaction, the transcript shows the continuation prompt under the compaction divider, naming the agent, model and variant the resumed turn runs on.
- Every other automatic input the model reads as part of a user message (background task results, file reads behind an attachment, the shell note) shows too, under an "automatic" label, so the transcript matches what the model was sent.

## Non-goals

- Changing when a continuation is created or which profile it uses (`SessionCompaction` in `packages/opencode/src/session/compaction.ts` is unchanged).
- Showing ignored synthetic text or approved-action receipts; they stay hidden.
- Searching automatic text with Find; only typed text is indexed.
- Portal; it already renders synthetic text, as an ordinary user message.

## Rationale and constraints

- `SessionCompaction` writes a user message whose only part is `synthetic: true` text with `metadata: { compaction_continue: true }`, stamped with the interrupted turn's agent and model. `UserMessage` in the TUI drops synthetic text, so the divider was followed by an empty gap until the model replied. In [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv) that hidden continuation ran on Hephaestus/GPT while Damian's Opus prompts waited behind it.
- The line keys on `metadata.compaction_continue`, not on the prompt text. It follows the compaction filter and carries no delivery badge: `promptDeliveries` can mark the message `queued` while the summary still streams, and it is not a person's prompt.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `102d4e4f38` | 2026-12-18 | dim `auto-continue after compaction · <agent> · <model>[ · <variant>]` line plus the prompt text under the divider | `TranscriptFilter.compactionContinue` and its use in `anyShown` (`packages/tui/src/routes/session/transcript-filter.ts`); the `continuation()` block in `UserMessage` (`packages/tui/src/routes/session/index.tsx`); test `packages/tui/test/routes/session/compaction-continue.test.tsx` |
| `d174a0b681` | 2026-12-18 | every non-blank, non-ignored synthetic text shows in its user message under an "automatic" label with its own bar color; long text folds after six lines or 600 characters and opens with a click, the message's actions or `/automatic`; the continuation keeps its place under the divider in the same style | `AutomaticInput` (`packages/tui/src/routes/session/automatic-input.ts`); user-message sections in `index.tsx`; tests `automatic-input.test.ts`, `automatic-input-view.test.tsx` |
| `a61004b34b` | 2026-12-22 | undo, Revert and Fork restore typed text and files only; `AutomaticInput.automaticOnly` is the one predicate for the badge, the menu's Unqueue/Send now and `promptKind`, so a file-only prompt is QUEUED again; a head-only message shows its section; `tui.mdx` "Automatic input" | `messagePrompt` (`revert.ts`); `automaticOnly`; `packages/web/src/content/docs/tui.mdx` |
| `01a899f466`, `44be3c0924` | 2026-12-22 | a prompt that comes back to the composer keeps a file with no marker in its text, and the draft it is put above keeps its files; both forks before a prompt keep its files | `mergeFailedPrompt` (`packages/tui/src/prompt/merge.ts`); `packages/tui/src/prompt/part.ts`; `messagePrompt` (`revert.ts`) |
| `e2fcefa2f0`, `43c237a49d` | 2026-12-22 | Unqueue over a draft with a pasted file gives the prompt back instead of losing it; a file in the draft whose numbered label the returned prompt also has gets the next free number, and nothing the user typed is rewritten | `renumbered` (`packages/tui/src/prompt/merge.ts`); `freePlaceholder` (`prompt/part.ts`) |

## Verification

See the [session record](../sessions/2026-12-18-compaction-continue-visible.md).

## Timeline

- 2026-12-18 [`ses_d743347c3ffeDyDeXOkB6meTGG`](../sessions/2026-12-18-compaction-continue-visible.md) - initial build; vt-877 on the mini.
- 2026-12-22 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - automatic input in every user message (`d174a0b681`, `a61004b34b`); reviewed by oracle ([`ses_d6295327dffeOnIr4gygZZHU1N`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6295327dffeOnIr4gygZZHU1N), delta [`ses_d62086b61ffe5j34uU3FEZROGA`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d62086b61ffe5j34uU3FEZROGA)); landed by the forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu).

## Current maintenance notes

- If upstream renames or drops the `compaction_continue` marker (the code calls it "not a stable plugin contract"), move `compactionContinue` to whatever marks the continuation part; the copilot plugin in `packages/opencode/src/plugin/github-copilot/copilot.ts` reads the same marker.
- Known gap: a file's stored position can be off (a tab, or a paste expanded on submit). The renumbering then leaves the label alone, but the highlight and the caret can be a few cells off; `messagePrompt` should find the label in the sent text again.
