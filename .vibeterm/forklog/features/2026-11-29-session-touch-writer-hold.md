# Session.touch keeps the SQLite writer without scheduler yields

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `sqlite-writer-hold`
- First local commit: `67abe5d58c`
- Current local commit(s): `67abe5d58c`; merge `15a28baa0c`
- Upstream base when introduced: `006d837c50` (v1.19.5)
- Last checked against upstream: `006d837c50` (v1.19.5)

## Original request

> something to go deep into and find some optimizations on the table. desktop is loaded, that's true, but it's a perfect place where unoptimized paths can present themselves, be identified and improved. ask meridian coordinator about improvements it built in meridian to get faster sqlite reads and writes - i know we introduced plenty of optimization there.

Asked in reply to the collector's desktop writer-contention question `qst_22adc2666001N3fUdOtDctLY9I` (2026-11-30T05:17Z). Assigned by `ses_ef8235798ffejGr4sa22eXmVNv`; built by `ses_dd51839d3ffeOQUwqEt5UDd5IE`.

## Goals

- `Session.touch` holds the SQLite writer only for its own synchronous statements: no automatic Effect scheduler yield from `BEGIN IMMEDIATE` through `COMMIT`/`ROLLBACK`, nested savepoint included.

## Non-goals

- Changing any other transaction (`updatePart`, `setPermission`, `updateMessage`, `unpause` batches keep the default yielding behavior).
- PRAGMA, checkpoint or durability changes; moving SQL off the event loop.

## Rationale and constraints

- Desktop's 24 h window (2026-11-29 05:36:59Z to 2026-11-30 05:36:59Z) logged 493 thresholded writer holds totalling 5,610.682 s; `touch` accounted for 285 / 3,475.806 s (62%), all with the expected 13 indexed statements. `/proc/locks` samples confirmed real WAL byte-120 ownership for the full logged intervals, with no checkpoint.
- Effect beta.83 auto-yields after 2,048 operations. A yielded holder cannot resume while another connection on the same JS thread runs a synchronous `busy_timeout` wait, so the writer stays held until that wait gives up.
- Opt-in via `DatabaseTransaction.boundedBatch` -> `EffectDrizzleSqlite.PreventTransactionYield` -> Effect `PreventSchedulerYield` on the outer transaction only. Acquisition retry, backoff and post-commit observers stay outside the region. Work under `boundedBatch` must not fork or suspend.
- Reviewer note (`ses_dd4a3b42bffeJarlC5MZkKDQGv`): the other large holders remain exposed to the same mechanism; this is a first mitigation, not a general fix.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `67abe5d58c` | 2026-11-29 | `touch` uses a no-yield bounded batch | `DatabaseTransaction.boundedBatch`, `EffectDrizzleSqlite.PreventTransactionYield`, `Session.touch` |
| `15a28baa0c` | 2026-11-29 | Merge into `dev-nowaker` | - |

## Verification

- `packages/opencode/test/session/touch-writer.test.ts` - red on base (second connection sees `SQLITE_BUSY` at the first post-`BEGIN` dispatch), green on the candidate; `setTitle` stays a positive control. Reported by `ses_dd51839d3ffeOQUwqEt5UDd5IE`.
- hania-arch ext4 A/B, 22,700 synthetic sessions: busy 19/96 -> 0/96; p95 101.8/104.0 -> 44.9/22.7 ms; forced-yield arm max touch 5,035.8 -> 29.4 ms. Reported by `ses_dd51839d3ffeOQUwqEt5UDd5IE`.
- Source review ACCEPT by `ses_dd4a3b42bffeJarlC5MZkKDQGv`.
- Evidence and runbook: Tools `docs/sqlite-lock-contention.md`, section "OpenCode v1 writer holds during prompt admission" (Tools `eaf8114e01b`).

## Timeline

| Workday | Session | Event |
|---|---|---|
| 2026-11-29 | `ses_dd51839d3ffeOQUwqEt5UDd5IE` | Diagnosis, fix and A/B |
| 2026-11-29 | `ses_ef8235798ffejGr4sa22eXmVNv` | Review, merge `15a28baa0c` |
