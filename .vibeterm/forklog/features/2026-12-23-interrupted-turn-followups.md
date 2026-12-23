# Prompts and tools an interruption left behind are settled

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `interrupted-turn-followups` (on `inherited-pause-identity`), rebased and changed as `killed-compaction-resumes` (on `e351c93275`)
- First local commit: `806b3bf469`
- Current local commit(s): `806b3bf469`, `dbe283a6c2`, `2eeda9c963`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Original request

Two gaps the reviews of [canceled and held turns](./2026-12-23-canceled-and-held-turns.md) and [ended turns](./2026-12-23-ended-and-cut-turns.md) left open.

## Goals

- When OpenCode dies between a finished compaction summary and what follows it, the queued prompts are still answered and the interrupted work goes on.
- A tool call a pause held back never runs once another call of its step was rejected.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `806b3bf469` | 2026-12-23 | A held-back call next to a rejected one is recorded as not run | `neverRun` in `prompt.ts` |
| `dbe283a6c2` | 2026-12-23 | The same for one an engine that died left pending | `runLoop`, before `runDeferred`, in `prompt.ts` |
| `2eeda9c963` | 2026-12-23 | A compaction request stays marked as open until its continuation and queued prompts are stored; cut-off summaries are marked as such | `openPart`, `openSummary` and `Input.open` in `compaction-continuation.ts`; `cutOff` in `processCompaction` in `compaction.ts`; `reopenCompaction` in `prompt.ts`; `cutOffSummary` in `message-v2.ts` |

- The mark is an ignored, synthetic text part on the request with `metadata.compaction_open`. It is removed in the transaction that stores the continuation. A finished summary whose request still carries it gets the state of one whose engine shut down: a `MessageAbortedError`, `time.completed` and no `finish`. So the compaction runs again.
- The old summary is not deleted. Another machine can hold a copy, and session sync would bring it back or take the two for diverged. Agreed with session sync (`ses_d702ffa6fffe3UKPPYHReIhpw0`), which copies a changed message without a change on its side. In the chat the old one stays, marked as interrupted.
- The check runs again under the write lock, with the session's home, as another run or machine may have gone on meanwhile.
- A step or a continuation after the summary says that the compaction is settled, whatever the mark says. An OpenCode from before this change ignores the mark and leaves it. Compactions stored without one are taken as complete.
- When the continuation cannot be stored, the mark is cleared: otherwise every run would summarize the conversation again. A plugin's autocontinue hook that throws counts as "go on".

## Release note

- When OpenCode dies while it compacts a conversation, your queued prompts are still answered and the work goes on at the next start.

## Verification

- `packages/opencode/test/session/prompt.test.ts`: the engine goes away in the `experimental.compaction.autocontinue` hook, then its next run or a new prompt answers the queued prompt once, after one continuation, and neither request holds the lost summary; before the change nothing was sent. A marked compaction followed by a step is not reopened. A hook that throws and a continuation that cannot be stored cause no second summary. Half a summary reaches neither the next summary nor the answer. A held-back `bash` next to a rejected `glob` never runs. Each rule was taken out once and made its test fail.
- A run that finds the compaction settled once it holds the write lock leaves it alone.
- Before the rebase, on m4max: `prompt` 254 of 255 pass; the other one downloads from npm and ran into its 30 s limit (fixed on `prompt-tests-without-npm`). `compaction`, `message-v2`, `approved-action` and `pause` 244.
- `bun typecheck` in `packages/opencode`: clean.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written; on 2026-12-26 the old summary is marked instead of deleted.

## Current maintenance notes

- Known gap: the summary written before the interruption is written a second time, which costs one more model call. An engine that does not know the mark and has nothing to store after its summary leaves no sign that it was settled, so that compaction runs once more.
