# A held SQLite writer no longer ends a run at a step's completion write

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/cleanup-lock-timeout`, `cleanup-lock-retry`
- First local commit: `b42535e446` (on `fix/cleanup-lock-timeout`, not landed)
- Current local commit(s): `0d8f9994b4`
- Upstream base when introduced: `006d837c50` (v1.19.5)
- Last checked against upstream: `c618499abc` (upstream `v1`, v1.19.6)

## Original request

Damian, 2026-12-15 07:00Z, about m2pro session `ses_d881405d1ffeiEwngB0jj1D0c8`:

> i honestly can't say what this session is doing. it doesn't seem to have any running tool call, thres's a message queued. ... whatever got this session stuck needs a systemic fix.

## Goals

- A step's terminal `time.completed` write survives another process holding SQLite's writer past the transaction's 60 s acquire budget, and never ends the run when it cannot be made, so the prompts waiting on that run are not failed with it.
- Stop ends a run whose completion write is waiting for another process's writer without waiting for that writer.

## Non-goals

- Naming the process that holds the writer from the waiting side. SQLite exposes no lock owner across processes; the holder already reports itself through the `sqlite write lock held` warning (`WriteHold`, pid, operation and session ID, from 5 s on), which is the record to correlate with.
- Retrying any write other than the step's completion write, or any failure other than an acquire-phase lock timeout.
- Running a run again after it dies with unread joined input (`7961f56ff8` on `fix/cleanup-lock-timeout`). Not landed: it replays the whole run, and a slash-command subtask that already ran but whose finish write died is dispatched a second time (`handleSubtask` launches the task before writing `finish`, and `MessageV2.latest` re-selects a subtask after the last finished assistant). A safe version needs an idempotent subtask dispatch plus settling the orphaned running task part, which is more than one guard.

## Rationale and constraints

- `SessionProcessor.cleanup` runs under `Effect.ensuring`. `Session.updateMessage` turns a database failure into a defect, so the `LockTimeoutError` from `DatabaseTransaction` acquisition died inside the finalizer and ended `SessionPrompt.run`. On m2pro (memory-starved, snapshot patch taking 1367 s) this left the assistant row with `finish=tool-calls`, no `time.completed` and no error, and failed both queued `prompt_async` calls with the same defect.
- `e3dd449ef6` (busy `BEGIN` retried in Effect instead of on the thread) does not cover this: the 60 s acquire budget and the bare completion write remain. The branch's own test failed both cases on `bc6dbc5b78` without this change.
- Only an acquire-phase timeout is retried: the transaction never entered, so nothing was written and a retry cannot duplicate the event. Retries stop after about ten more minutes.
- The retries are not wrapped in `Effect.uninterruptible`. `DatabaseTransaction.immediateWith` already protects an admitted transaction with `uninterruptibleMask` and restores interruptibility for its own acquire backoff; an outer uninterruptible made that restore a no-op, so a Stop during a retry waited up to the full 60 s acquire budget. The first attempt still runs under cleanup's finalizer mask, as every finalizer write does.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `0d8f9994b4` | 2026-12-19 | Retry the completion write on an acquire-phase lock timeout, interruptible, then log `step completion not recorded` (rebased from `b42535e446`, uninterruptible attempt removed) | `recordCompletion`, `COMPLETION_RETRY` in `packages/opencode/src/session/processor.ts`; `test/session/cleanup-lock-timeout.test.ts` |

## Verification

- `bun run test test/session/cleanup-lock-timeout.test.ts` on `bc6dbc5b78` with only the test - 0 pass / 2 fail (run ended instead of retrying).
- Same file with the Stop case on `b42535e446` rebased (attempt still uninterruptible) - 2 pass / 1 fail (`Stop waited for the other process's SQLite writer`); 3 pass on `0d8f9994b4`. Receipts in the [2026-12-19 session](../sessions/2026-12-19-cleanup-lock-retry-landing.md).
- `bun typecheck` in `packages/opencode` - exit 0.

## Timeline

- 2026-12-14 [`ses_d86e9f743ffeKcPD2z63QkKhxP`](../sessions/2026-12-14-cleanup-lock-timeout.md) - initial build on `fix/cleanup-lock-timeout`. Evidence: `b42535e446`, `7961f56ff8`.
- 2026-12-19 [`ses_d83391c98ffe48nZzeev6fqAQP`](../sessions/2026-12-19-cleanup-lock-retry-landing.md) - review, interruptible retry, landing without the runner rerun. Evidence: `0d8f9994b4`.

## Current maintenance notes

- `recordCompletion` reads `TransactionDiagnostic` from the fork's `sqlite-admission` seam (`packages/core/src/database/transaction.ts`). If that seam moves or changes its phase vocabulary, re-check the `phase === "acquire" && retryAcquisition` predicate.
- If `DatabaseTransaction` stops restoring interruptibility around its acquire backoff, the Stop case in `cleanup-lock-timeout.test.ts` goes red.
- Upstream v1 (`c618499abc`) has the same finalizer write (`processor.ts` cleanup, `Effect.ensuring(cleanup())`) but not the transaction acquire budget, so the change would need a different shape upstream.

### Upstream integration checklist

- Locate each stable seam in the new upstream tree.
- Classify the customization as preserved, conflicted, superseded, or removed.
- Run `test/session/cleanup-lock-timeout.test.ts`, then `bun typecheck` in `packages/opencode`.
- Link a new timeline row to the current session record.
- Update `Last checked against upstream`.
