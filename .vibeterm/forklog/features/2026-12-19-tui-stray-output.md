# A running TUI never writes outside its renderer

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `tui-stray-output`
- First local commit: `27fe0e082e`
- Current local commit(s): `27fe0e082e`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`
- Upstream: none.

## Original request

Fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv), quoting Damian:

> i've started seeing a random error out of nowhere being randomly printed to stdout, which should never be the case. errors go in log, in popup etc, but never to stdout wherever block cursor is located.

## Goals

- Process warnings, console calls and raw stdout/stderr writes from the TUI thread and its server worker never reach the terminal while the renderer owns it; each is in the log with its stack.
- Errors the worker survives also show a rate-limited error toast; warnings go to the log only.

## Non-goals

- `--print-logs`, which asks for log lines on stderr: it keeps the terminal as it was.
- Output after the renderer is gone (exit errors, the session epilogue).

## Rationale and constraints

- Bun prints process warnings itself (the reported `MaxListenersExceededWarning`), and a plugin or library can write anywhere; the renderer passes stdout through (`externalOutputMode: "passthrough"`).
- Writes made only of control sequences must pass: the TUI copies with OSC 52, wrapped in a tmux DCS passthrough inside tmux. `stripVTControlCharacters` alone leaves the passthrough's `tmux;`, so DCS/SOS/PM/APC and OSC strings are removed before the printable check.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `27fe0e082e` | 2026-12-19 | `StrayOutput.install` replaces the warning printer and wraps `console.*` and `process.stdout/stderr.write`, recording to `output.jsonl` through `ErrorRecord` (per-writer budget, `suppressed` counts); installed for the renderer's lifetime in the TUI thread and for the worker's life; worker error toast every 30 s at most | `packages/core/src/observability/stray-output.ts`, `error-record.ts`; `run` in `packages/tui/src/app.tsx`; `packages/opencode/src/cli/tui/worker.ts`; tests `packages/opencode/test/cli/tui/stray-output.test.ts`, `packages/core/test/observability/stray-output.test.ts` |

## Verification

See the [session record](../sessions/2026-12-19-delivered-prompt-profile.md).

## Timeline

- 2026-12-19 [`ses_d721526c6ffeaXmV9lPCDxrq2x`](../sessions/2026-12-19-delivered-prompt-profile.md) - initial build (`27fe0e082e`); vt-952 on hania-arch.
- 2026-12-22 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - `bd1de9c1da`, test only: `stray-output.test.ts` removes its tmux socket file even when the tmux server died before the clean-up.

## Current maintenance notes

- A test plugin or fixture that reports by printing into a TUI's stdout no longer reaches the terminal; report to a file instead, as `test/fixture/native-owner-probe.ts` does (`NATIVE_OWNER_TEST_PROBE`).
