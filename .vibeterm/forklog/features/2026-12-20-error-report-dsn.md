# opencode reports its own errors to a Sentry-compatible DSN

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `error-report-dsn`, `error-report-survived`
- First local commit: `25903a3c70`
- Current local commit(s): `25903a3c70`, `8926e29795`, `2490017f33`
- Upstream base when introduced: `f5019b302d` (upstream `v1`, `v1.19.6`)
- Last checked against upstream: `f5019b302d`
- Upstream: queued as [pr-queue 100](../pr-queue/100-error-report-dsn.md), holding.

## Original request

Fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv), quoting Damian:

> customizable endpoint to submit errors to. if not, backlog it for execution when resources allow. vibeterm's glitchtip may not be running today but it doesn't block implementation.

## Goals

- With `OPENCODE_ERROR_REPORT_DSN` set, the TUI thread's, `serve`'s, `run`'s and the TUI worker's uncaught exceptions and unhandled rejections reach that collector; unset, nothing happens.
- Vibeterm points managed tabs at its own GlitchTip.

## Non-goals

- Warnings, console lines and stray writes (`output.jsonl`, see [the stray-output feature](2026-12-19-tui-stray-output.md)): output, not exceptions; forwarding them would file an issue per library warning.
- Tracing, profiling, breadcrumbs.

## Rationale and constraints

- Same rules and event/envelope shape as opencode-tools `_lib/error-reporter`: never change whether the process dies, never throw or block, only the error (home written as `~`), spool first, 30 a minute, off under `bun test`.
- Bun fires `uncaughtExceptionMonitor` for no unhandled rejection, and any `unhandledRejection` listener suppresses the crash, so the listener rethrows when nobody else handles rejections. Two reporters in one process (Vibeterm's plugin reporter) mark their listeners with a shared symbol and only the first rethrows.
- A compiled binary cannot start a detached flusher script, so delivery is an unref'd flush in the process and, for a crash, at the next opencode start.
- An uncaught exception the process survives (serve has an `uncaughtException` listener) is level `error`, not `fatal` (`8926e29795`, found by the real check).

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `25903a3c70` | 2026-12-20 | `ErrorReport` module, CLI entry hooks, worker capture from its survive-handlers, docs | `packages/core/src/observability/error-report.ts`; `ErrorReport.install` in `packages/opencode/src/index.ts` and `src/cli/tui/worker.ts`; "Error reporting" in `packages/web/src/content/docs/cli.mdx`; `packages/core/test/observability/error-report.test.ts` |
| `8926e29795` | 2026-12-21 | survived uncaught exceptions are handled/`error` | monitor in `ErrorReport.install` |

opencode-tools `88efae4` sets `OPENCODE_ERROR_REPORT_DSN` on managed v1 tabs from `resolveInternalDsn("vibeterm")` (`vibeterm-opencode-client/opencode-launch.ts`).

## Verification

See the [session record](../sessions/2026-12-21-error-report-dsn.md).

## Timeline

- 2026-12-21 [`ses_d721526c6ffeaXmV9lPCDxrq2x`](../sessions/2026-12-21-error-report-dsn.md) - initial build, survived-exception level, Vibeterm wiring; vt-1025 on mini, hania-arch and m4max.

- 2026-12-26 `ses_d63b75b4fffe55RYk6tGVpL6ds` (branch `closed-terminal-exit`, landed as `2490017f33`) - `EIO: i/o error, write` was one report per closed tab, up to 1,500 a day on five machines, not a tab that keeps writing: `app.tsx` prints the session epilogue after the terminal is gone, and Bun turns the failed write into an unhandled rejection, even when `write` has a callback. An `error` listener (`ignoreClosedTerminal`) drops EIO for these last writes and rethrows everything else. Tried with a real tab on a throwaway tmux server: one report before, none after, and the listener did catch an EIO.
- 2026-12-31 `ses_d63614081ffe82fwaUbRl4Y8KI` (branch `closed-terminal-cleanup`), asked for by the forks coordinator (error 1354, about 55 reports since vt-1797) - the renderer writes once more as it is destroyed (it switches focus reports off), and `ignoreClosedTerminal` was only installed after that. It is now there from the renderer's start and drops EIO, EPIPE and ENXIO once the renderer is being destroyed. While OpenCode runs, and for every other code, it throws. Tried with a real tab from source on a tmux server of its own: closing the tab gave the unhandled EIO in 3 of 3 before, and none in 3 of 3 after. It does more than quiet a report. As it is destroyed the renderer takes its own handlers off, so with a report address set ours is the only one left and rethrows: from source in a real tab OpenCode ended with exit code 1 and a report in 3 of 3 closed tabs, and with 0 and none in 3 of 3 after the change. A plugin whose shutdown took 150 ms still finished in both. In a small program with the same renderer, `ses_d3a0adb81ffeHTKcNzq6lvIRc6` saw that what came after the renderer never ran. In these tries `api.prompt.read().input` was already empty in a plugin's shutdown, with and without the change; repaired since, see `2026-09-27-tui-composer-read.md`. By reading, Vibeterm's drafts did not depend on it: they are saved within 200 ms while the person types, and an unmounted prompt is not taken for an emptied one. OpenCode itself writes typed, unsent text nowhere.

## Current maintenance notes

- On an upstream bump, keep `ErrorReport.install` first in `src/index.ts` and the worker's `capture` calls in its own handlers.
- Spool: `<state>/opencode/error-report/spool`.
