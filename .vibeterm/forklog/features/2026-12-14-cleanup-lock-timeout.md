# A held SQLite writer no longer ends a run or strands its queued prompts

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/cleanup-lock-timeout`
- First local commit: `b42535e446`
- Current local commit(s): `b42535e446`, `7961f56ff8`
- Upstream base when introduced: `006d837c50` (v1.19.5)
- Last checked against upstream: `c618499abc` (upstream `v1`, v1.19.6)

## Original request

Damian, 2026-12-15 07:00Z, about m2pro session `ses_d881405d1ffeiEwngB0jj1D0c8`:

> i honestly can't say what this session is doing. it doesn't seem to have any running tool call, thres's a message queued. ... whatever got this session stuck needs a systemic fix.

## Goals

- A step's terminal `time.completed` write survives another process holding SQLite's writer past the transaction's 60 s acquire budget, and never ends the run when it cannot be made.
- A run that dies never fails queued input it never read: the prompts waiting on it get one fresh run.

## Non-goals

- Naming the process that holds the writer from the waiting side. SQLite exposes no lock owner across processes; the holder already reports itself through the `sqlite write lock held` warning (`WriteHold`, pid, operation and session ID, from 5 s on), which is the record to correlate with.
- Retrying any write other than the step's completion write, or any failure other than an acquire-phase lock timeout.

## Rationale and constraints

- `SessionProcessor.cleanup` runs under `Effect.ensuring`. `Session.updateMessage` turns a database failure into a defect, so the `LockTimeoutError` from `DatabaseTransaction` acquisition died inside the finalizer and ended `SessionPrompt.run`. On m2pro (memory-starved, snapshot patch taking 1367 s) this left the assistant row with `finish=tool-calls`, no `time.completed` and no error, and failed both queued `prompt_async` calls with the same defect.
- Only an acquire-phase timeout is retried: the transaction never entered, so nothing was written and a retry cannot duplicate the event. Retries stop after about ten minutes; their waits are interruptible so an abort is not held up by them.
- `Runner` already ran the work again when a joined caller's input was still unread as a run succeeded. A run that dies now does the same, once per caller set, so a deterministic defect reports to the callers instead of looping. Typed failures (such as `execution-home-elsewhere`) and interrupts complete the callers as before, because running again would fail the same way or override an abort. The rejected alternative, writing an error on the assistant row and restarting only the queued prompt, needs per-caller result channels in `Runner`; one shared fresh run reads the history the dead run left and answers every waiting prompt.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `b42535e446` | 2026-12-14 | Retry the completion write on an acquire-phase lock timeout, then log `step completion not recorded` | `recordCompletion`, `COMPLETION_RETRY` in `packages/opencode/src/session/processor.ts`; `test/session/cleanup-lock-timeout.test.ts` |
| `7961f56ff8` | 2026-12-14 | Run again once when a run dies with a joined caller's input unread | `RunHandle.recovery`, `finishRun` in `packages/opencode/src/effect/runner.ts`; `test/effect/runner.test.ts` |

## Verification

- `bun run test test/session/cleanup-lock-timeout.test.ts` - red before the fix (2 fail: the run ended with `Die(SqlError LockTimeoutError: database is locked)`), green after (2 pass).
- `bun run test test/effect/runner.test.ts` - red before the fix (2 fail, 32 pass), green after (34 pass).
- `bun typecheck` in `packages/opencode` - exit 0.

## Timeline

- 2026-12-14 [`ses_d86e9f743ffeKcPD2z63QkKhxP`](../sessions/2026-12-14-cleanup-lock-timeout.md) - initial build. Evidence: `b42535e446`, `7961f56ff8`.

## Current maintenance notes

- `recordCompletion` reads `TransactionDiagnostic` from the fork's `sqlite-admission` seam (`packages/core/src/database/transaction.ts`). If that seam moves or changes its phase vocabulary, re-check the `phase === "acquire" && retryAcquisition` predicate.
- Upstream v1 (`c618499abc`) has the same finalizer write (`processor.ts` cleanup, `Effect.ensuring(cleanup())`) but neither the transaction acquire budget nor the runner's joined `again` checks, so both changes would need a different shape upstream.

### Upstream integration checklist

- Locate each stable seam in the new upstream tree.
- Classify the customization as preserved, conflicted, superseded, or removed.
- Run `test/session/cleanup-lock-timeout.test.ts` and `test/effect/runner.test.ts`, then `bun typecheck` in `packages/opencode`.
- Link a new timeline row to the current session record.
- Update `Last checked against upstream`.
