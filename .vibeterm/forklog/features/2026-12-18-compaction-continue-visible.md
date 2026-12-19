# The TUI shows the prompt an automatic compaction continues with

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `compaction-continue-visible`
- First local commit: `102d4e4f38`
- Current local commit(s): `102d4e4f38`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`
- Upstream: none.

## Original request

Damian, relayed by coordinator [`ses_d797831efffeXjbIxgnRvQ39Nn`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d797831efffeXjbIxgnRvQ39Nn):

> it;s a visiblity problem. compaction trigger adds `--------- compaction ----------` into the output but absolutely nothing was printed afterwards. agsin, we don't even know the stage of prompt processing it's stuck in.

> how are continuations involved here? why are they not visible to tthe user? if it's an automatic promtp from somewhere, why do i not see it?

## Goals

- After an automatic compaction, the transcript shows the continuation prompt under the compaction divider, naming the agent, model and variant the resumed turn runs on.

## Non-goals

- Changing when a continuation is created or which profile it uses (`SessionCompaction` in `packages/opencode/src/session/compaction.ts` is unchanged).
- Showing other synthetic text parts; they stay hidden.
- Portal; it already renders synthetic text, as an ordinary user message.

## Rationale and constraints

- `SessionCompaction` writes a user message whose only part is `synthetic: true` text with `metadata: { compaction_continue: true }`, stamped with the interrupted turn's agent and model. `UserMessage` in the TUI drops synthetic text, so the divider was followed by an empty gap until the model replied. In [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv) that hidden continuation ran on Hephaestus/GPT while Damian's Opus prompts waited behind it.
- The line keys on `metadata.compaction_continue`, not on the prompt text. It follows the compaction filter and carries no delivery badge: `promptDeliveries` can mark the message `queued` while the summary still streams, and it is not a person's prompt.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `102d4e4f38` | 2026-12-18 | dim `auto-continue after compaction · <agent> · <model>[ · <variant>]` line plus the prompt text under the divider | `TranscriptFilter.compactionContinue` and its use in `anyShown` (`packages/tui/src/routes/session/transcript-filter.ts`); the `continuation()` block in `UserMessage` (`packages/tui/src/routes/session/index.tsx`); test `packages/tui/test/routes/session/compaction-continue.test.tsx` |

## Verification

See the [session record](../sessions/2026-12-18-compaction-continue-visible.md).

## Timeline

- 2026-12-18 [`ses_d743347c3ffeDyDeXOkB6meTGG`](../sessions/2026-12-18-compaction-continue-visible.md) - initial build; vt-877 on the mini.

## Current maintenance notes

- If upstream renames or drops the `compaction_continue` marker (the code calls it "not a stable plugin contract"), move `compactionContinue` to whatever marks the continuation part; the copilot plugin in `packages/opencode/src/plugin/github-copilot/copilot.ts` reads the same marker.
