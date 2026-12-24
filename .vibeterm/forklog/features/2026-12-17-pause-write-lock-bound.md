# Unpause and prompt admission hold the shared write lock for a bounded number of statements

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `unpause-lock`
- First local commit: `e013116e27`
- Current local commit(s): `e013116e27`, `c59e95b0e4`
- Upstream base when introduced: `006d837c50` (`v1.19.5`)
- Last checked against upstream: `006d837c50` (`v1.19.5`)

## Original request

From coordinator [`ses_d797831efffeXjbIxgnRvQ39Nn`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d797831efffeXjbIxgnRvQ39Nn), 2026-12-18 01:24 UTC:

> Damian's coordinator sessions on m4max spin for minutes and do nothing. One measured cause: single transactions hold opencode.db's write lock (shared by every opencode process on the machine) for tens of seconds, so every other session's writes wait behind them.

> Restructure so reads that don't need the write lock run before `BEGIN IMMEDIATE` (with a cheap re-validation inside, e.g. pause `at`/row version), and history lookups use indexed narrow queries (latest user row by `(session_id, time_created)` index, not a hydrated scan). Keep the existing pause/unpause semantics and their tests green.

## Goals

- Unpause, unpause with a composer selection, `prompt(unpause: true)`, pause and prompt admission run a bounded number of statements per write transaction, whatever the session's history length and subagent tree.
- Pause and unpause semantics stay as they were, including releasing subagents whose root pause went away without its unpause.

## Non-goals

- Revert cleanup inside prompt admission (`SessionRevert.cleanup`) still reads every message under the lock when a revert is pending. It runs only after a revert, and was not changed here.
- `unpause`'s count of deferred calls (`deferredParts`) and the notice's `findMessage` still read history, but outside any transaction.
- Main-thread blocking by long synchronous history reads in other fibers of the same process is not addressed.

## Rationale and constraints

- On m4max on 2026-12-18 (build vt-838), `SessionPrompt.unpause` held the write lock for 55,791 ms (529 statements, `ses_ef8235798ffejGr4sa22eXmVNv`, 24k messages) and 78,346 ms (557 statements, `ses_db3847fb5ffejnoEK26vSvBe4c`, 15.8k messages, 693 MB message JSON). Native samples showed SQLite's JSON functions, matching `projectedMessageColumns` re-parsing each message row.
- Measured on a fixture (3,000 messages, 20-40 subagents): the single `clearPause` transaction walked the subagent tree (about 27 statements per inherited pause: `Session.get`, `requireExecutionHome`, a full `setMetadata` write) and, with a selection, read the compacted history page by page (about 2 statements per 50 messages, each re-parsing message JSON). `prompt(unpause: true)` ran the same walk inside the admission transaction.
- Inherited pauses are released one short transaction per child after the root's commit, mirroring how `pause()` writes them. A root paused again in between keeps its children waiting: that new pause skipped them because they held the old one, and its own unpause releases them.
- A selection's history is read before `BEGIN IMMEDIATE`. Inside, it is used only while the pause (JSON-equal) and the newest message's id, `time_updated`, part count and newest part `time_updated` are unchanged; otherwise the unpause rolls back, reads again outside the lock and retries; only the third attempt reads under it, with an info log line (`22ba1e664d`, 2026-12-21, `ses_d6360f8c4ffeX1UrLr16ngUAVF`). `/discard` still reads a moved history under the lock.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `e013116e27` | 2026-12-17 | Root-only `clearPause`; `releaseInherited` per-child transactions; history observed before the lock (`observeHistory`, `historyMark`, `currentHistory`) for selection unpause and `discard`; index-only ID scan for a pending run's eligible inputs | `SessionPrompt` `clearPause`, `releaseInherited`, `finishRelease(input, root)`, `release`, `discard`, `admit`; `SessionPause.inherited` |
| `e013116e27` | 2026-12-17 | `WriteHold.observe` reports every released write transaction with its statement count | `packages/core/src/database/write-hold.ts` `observe`, `Released` |
| `c59e95b0e4` | 2026-12-21 | Prompt admission, unpause and every other pause write no longer let other work run while they hold the lock. On a swapping m2pro an admission had held it for 56 s over 56 statements. Statement counts are unchanged (`ses_d6360f8c4ffeX1UrLr16ngUAVF`) | `DatabaseTransaction.boundedBatch` in `SessionPause.mutate` (`pause.ts`), `createUserMessage` and `unpause` (`prompt.ts`); "prompt admission and unpause do not give the event loop away while they hold the writer" in `test/session/pause.test.ts` |

## Verification

- `bun test test/session/pause.test.ts -t "bounded number of statements"` - on unchanged `prompt.ts`/`pause.ts`: fail, `Received: 569` statements in one transaction (`<= 80` expected); with the fix: pass.
- `bun test test/session/pause.test.ts` - 82 pass, 0 fail (worktree with `tree-sitter-powershell` copied from the Bun cache; without it the same 10 deferred-call tests fail on unchanged code too).
- `bun test test/session/prompt.test.ts` - two full runs: 124 pass, 1 skip, 1 fail each, a different timing-out test each time (`concurrent loop callers get same result`, `subtask child inherits parent session external_directory allow`) at mini load average 33-41; each passes alone with the fix.
- `bun test test/database-write-hold.test.ts` (core) - 7 pass.
- `bun run typecheck` in `packages/opencode` and `packages/core` - clean.

## Timeline

- 2026-12-17 [`ses_d793f6b2fffekdondqy2SVSZv2`](../sessions/2026-12-17-unpause-write-lock.md) - initial build; not installed.

## Current maintenance notes

- The regression test is `pause, unpause and prompt admission hold the write lock for a bounded number of statements in a long session` in `packages/opencode/test/session/pause.test.ts`; its fixture (`longHistory`) writes message and part rows directly.
- An upstream bump must keep `WriteHold.observe` called for every released hold in both SQLite adapters, or the test sees no transactions and fails its `holds.length > 0` check.

### Upstream integration checklist

- Locate each stable seam in the new upstream tree.
- Classify the customization as preserved, conflicted, superseded, or removed.
- Reverse any deliberate uncommitted patch before merging, then reapply its canonical patch afterward.
- Run `pause.test.ts` and `bun typecheck` in `packages/opencode` and `packages/core`.
- Build through `.vibeterm/build.sh` and verify the installed binary.
- Confirm protected services kept the same PID and start timestamp.
- Link a new timeline row to the current session record.
- Update `Last checked against upstream`.
