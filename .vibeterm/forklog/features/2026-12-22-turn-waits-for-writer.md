# A turn waits out a busy SQLite writer, and Stop still ends it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `database-lock-wait` (merge `c08691e070`), `stop-keeps-next` (merge `68e607399b`); `e2c515393b` and `b8a57170ea` came with merge `4a1cd2a77a`
- First local commit: `440474918f`
- Current local commit(s): `440474918f`, `06fc93eb52`, `b255cd2cb4`, `4c8e3cbf05`, `0e05ab1545`, `e2c515393b`; tests only: `b8a57170ea`, `e629f53e31`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: not checked

## Original request

Not stated in the commits. They continue [admission recovery](./sqlite-admission.md), which said on 2026-12-22 that a turn can still die after 60 s and that a longer wait for turns is separate work.

## Goals

- A running turn waits up to ten minutes for SQLite's writer instead of dying after 60 s, and so do the writes between accepting a prompt and starting its run. Requests that someone waits on keep 60 s.
- The wait shows beside the spinner as "waiting for the database" with its time, and as "starting" before the first step.
- Stop ends a waiting turn within a shared minute, and a prompt that was accepted but has no run yet without a model call.
- A prompt sent after a Stop is answered, also when it joins the run that the Stop ended.
- One session's wait does not hold up another session of the same engine.

## Non-goals

- A writer that never comes free: the turn still ends with the lock error after ten minutes.
- Naming the process that holds the writer. The [hold log](./2026-10-11-sqlite-write-hold-log.md) does that from the holder's side.

## Rationale and constraints

- A refused BEGIN has written nothing, so waiting longer loses nothing and repeats nothing.
- Once a run was stopped, or one of its writes gave up, its closing writes share one minute. That ends as soon as a write gets the writer, or when a minute passes without another one giving up.
- Work that outlives the run (a background result, a title, a prune, a summary) has ten minutes of its own instead of the run's closing minute.
- Attaching a live view holds back the session's new writes until the running ones are done. It waits at most 5 s for them and then fails with `LiveEventsBusyError` (503), because Stop, rename and new prompts waited along with it.
- A prompt that lifts a pause can't be interrupted while it releases the subagents; a Stop leaves its waits one shared minute. The release keeps its own limits of one minute without success and five in all, also for the write that is waiting.
- The session's publication lease is taken before the write lock. Taken inside it, a pause waited for a live view being attached, and that attach waited for the same transaction.
- Whether a run still has to act on a new pause is asked inside the write, because the run can end while the pause waits for the writer. The pause was then stored as `pending` with no run left to act on it.
- After the first minute a waiting write polls every 10-40 ms. Measured by the author with a stuck writer: one waiting write went from 4.0% of a core to 1.1%, ten in one process from 12.7% to 5.7%.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `440474918f` | 2026-12-22 | A Stop between publishing a subagent's session ID and listening for the turn's abort ends the `task` call and cancels the child. Before, the child ran on, the stopped turn's call waited for it, and the engine never counted as idle | `stop` and the `ctx.abort.aborted` check in `packages/opencode/src/tool/task.ts` |
| `06fc93eb52` | 2026-12-22 | A pause that waited for the write lock is stored as `pending` only while a run is still going to look at it, and changing a pause takes the publication lease before the lock | `pauseState` and `pauseRead` in `packages/opencode/src/session/prompt.ts`; `SessionPause.mutate` in `pause.ts` |
| `b255cd2cb4` | 2026-12-22 | Auto-switch dispatch holds a lock per session. It was one lock for the engine, so a session waiting for the writer in its pre-dispatch check kept all others from switching or dispatching | `withOwnerDispatch` in `packages/opencode/src/session/auto-switch.ts` |
| `4c8e3cbf05` | 2026-12-23 | The ten-minute wait, who inherits it, the shared closing minute, the stage shown in the TUI, one warning after a minute ("still waiting for the sqlite writer"), the 5 s limit of an attach, and Stop between a prompt's admission and its run | `DatabaseTransaction.Deadline`, `patient` and `observeWait` in `packages/core/src/database/transaction.ts`; `runDeadline` in `packages/opencode/src/session/run-state.ts`; `releaseAdmitted` in `prompt.ts`; `DRAIN_LIMIT` in `live-events.ts`; `LABELS` in `packages/tui/src/prompt/stage.ts` |
| `0e05ab1545` | 2026-12-23 | A run marked as stopped before it began ends before it records or reads anything, and takes the mark off, so a prompt that joined it is answered. Before, that prompt got no answer. A prompt that lifted a pause and then gets no run leaves the session idle instead of busy | `drive` and `idleWithoutRun` in `prompt.ts`; `stopped` of `SessionRunState.ensureRunning` |
| `e2c515393b` | 2026-12-23 | A Stop while a run waits to be recorded also marks the work it canceled. Since `4c8e3cbf05` a due compaction, or a turn left between two steps, came back with the next message | `storeCanceled` in `prompt.ts`; `unrecorded` of `SessionRunState.ensureRunning` |
| `b8a57170ea` | 2026-12-23 | Test only: the stand-in for `SessionPause` in `pause.test.ts` gets the `LiveEvents` its layer needs since `06fc93eb52`; tests that used it died with "Service not found" | `gatedPause` in `packages/opencode/test/session/pause.test.ts` |
| `e629f53e31` | 2026-12-23 | Test only: the shifted clock of the lock tests skips only the retries of a refused BEGIN and the pauses between attempts to record a completion, and the test of a step with open parts waits for a refused write. Three tests were red; the product was right in all three | `otherWriter` in `pause.test.ts`; `packages/opencode/test/session/cleanup-lock-timeout.test.ts` |

## Verification

The commits state no full test run. What they do state:

- `e2c515393b`: "a /compact canceled before it starts does not bring rejected work back" in `prompt.test.ts` failed since `4c8e3cbf05` and passes again.
- `440474918f`: found through `prompt.test.ts`, where the `task` call left behind made "a plugin tool that never finishes" fail a hundred tests later, and eight more tests in a wider run.

The tests they add:

- `packages/core/test/database-acquisition.test.ts`: a caller's own deadline outlasts the default one, and a patient wait ends after ten minutes, or at once when interrupted.
- `packages/opencode/test/session/run-deadline.test.ts`: the ten minutes, the shared closing minute, and that work outliving the run does not inherit it.
- `packages/opencode/test/session/pause.test.ts`: a turn that waits five minutes finishes once; Stop, a pause and an attach during the wait; a turn that never gets the writer; Stop before a run exists, for one prompt, two prompts and one that joins; a prompt that lifted a pause and can't run.
- `packages/opencode/test/tool/task.test.ts`: "execute ends when the turn was stopped before the child started".
- `packages/tui/test/prompt/stage.test.ts`: the wait and its time in the stage line.

`06fc93eb52` says that its tests come with the next commits. `b255cd2cb4` names no test.

## Timeline

- 2026-12-23 [`ses_d6360f8c4ffeX1UrLr16ngUAVF`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d6360f8c4ffeX1UrLr16ngUAVF) - written, the first three commits on 2026-12-22. Recorded on 2027-01-01 from the commits.

## Current maintenance notes

- Related write-lock work of the same days: [a step is closed in one write](./2026-12-14-cleanup-lock-timeout.md), [a minute of short holds is logged](./2026-10-11-sqlite-write-hold-log.md), [project copies](./2026-12-21-project-copy-refresh-writes.md) and [project ID moves](./2026-12-18-project-boot-write-lock.md) in short transactions.
- A write that a run forks to outlive it has to go through `OwnerQuiescence.fork`, or get `DatabaseTransaction.patient` itself, or it inherits the closing minute of a stopped run.
- The later Stop series ([merge record](../sessions/2026-12-30-stop-series-merge.md)) builds on `storeCanceled`, `start` and `stopped`.
