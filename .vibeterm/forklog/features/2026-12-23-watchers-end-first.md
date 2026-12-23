# Closing a tab ends its file watchers before the worker

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `close-watchers-first`
- First local commit: `ec175003dd`
- Current local commit(s): `ec175003dd`, `cd637b0bf7`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: TBD

## Original request

Three crash reports from m2pro (2026-12-19 and 2026-12-20): `@parcel/watcher` aborted the process while a tab was closing. The fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> finish the unsubscribes first, with a limit so a hanging one can't keep a tab from closing.

## Goals

- No watcher is still unsubscribing when `stop()` in `packages/opencode/src/cli/cmd/tui.ts` terminates the worker.
- Closing a tab takes no noticeably longer.

## Non-goals

- The segfault inside `exit()` while the worker still runs.

## Rationale and constraints

- Waiting for the worker's `close` event instead made it worse: with an unsubscribe pending, 40 of 40 runs aborted.
- A watcher left subscribed didn't abort in 60 runs, one still unsubscribing did. So watchers of locations that are still in use must be ended too, not only those that instance disposal reaches.
- Disposal is refused while the owner is sealed, so the wait is in a `finally`.
- Closing is final: no watcher starts after it. The tests use their own `registry()` for that reason.
- Known limit: a watcher that takes over a second to start or to end can still abort.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `ec175003dd` | 2026-12-23 | `closeAll` ends each watcher of the process once; the worker's shutdown starts with it | `closeAll` in `packages/core/src/filesystem/watcher.ts`; `shutdown` in `packages/opencode/src/cli/tui/worker.ts` |
| `cd637b0bf7` | 2026-12-23 | the wait also happens when disposal is refused; no watcher starts after closing began; one whose location closed while it was starting is ended | `registry` in `watcher.ts`; the `finally` in `shutdown` |

## Verification

- Script on m4max: a worker with this watcher code on three directories under constant file changes, a 1.5 million object heap and 60 ms of exit handlers. Terminated 0, 1 or 3 ms after its answer it aborted in 26 of 60 runs before (`NAPI FATAL ERROR: Error::ThrowAsJavaScriptException napi_throw`) and in 0 of 60 with the fix. `closeAll` took 0.9 ms (median), 39 ms at most.
- Real TUI from source on m4max, closed with `ctrl+d` under constant file changes: 6 times before and 6 with the fix, all exit 0 after 83 to 163 ms. The abort did not occur there without the fix either.
- `watcher-preflight.test.ts`: four new cases. `owner-retirement.test.ts`: a shutdown whose disposal is refused by a sealed owner. Each failed without its part of the change.
- An abort from a watcher that is still starting was not reproduced; it follows from the native module's shared completion code.

## Timeline

- 2026-12-23 [`ses_d63614081ffe82fwaUbRl4Y8KI`](../sessions/2026-12-23-watchers-end-first.md) - introduced.

## Current maintenance notes

- On an upstream bump, check that every `subscribe` of `@parcel/watcher` still goes through the registry's `open`, or `closeAll` misses it.
