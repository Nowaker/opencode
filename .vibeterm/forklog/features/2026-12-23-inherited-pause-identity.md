# An unpause releases only the subagents its own pause stopped

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `inherited-pause-identity` (on `f35ef254d0`), `stuck-subagent-release` (on `e351c93275`)
- First local commit: `528c2bc9ae`
- Current local commit(s): `528c2bc9ae`, `cc121249f8`, `70dcae8579`, `d7a531970c`, `7901e4ac38`, `c95c9fb0d5`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not applicable, [the session pause](./2026-11-14-session-pause.md) is local

## Original request

The fork coordinator found 79 subagents, paused by a restart a day earlier, that any later pause and unpause of their coordinator would have started all at once.

## Goals

- Unpausing a session releases the subagents that hold that same pause: same time, same source.
- A subagent an older pause left behind stays paused.
- A session whose own pause went away without an unpause (session sync, a move) still releases them when it is unpaused: those that hold the newest pause. Older leftovers go with a further unpause. A subagent whose pause is unreadable, that may not be changed or that is under maintenance is passed over when the newest pause is looked for, and the log names it.
- A session paused again while its subagents are still being released keeps the remaining ones paused, and the next unpause releases them.

## Non-goals

- Clearing pauses that were left behind. They go with an unpause of the subagent itself, or of its root while the root is not paused, newest pause first.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `528c2bc9ae` | 2026-12-23 | Compare the pause, and hand subagents over to a newer one | `releaseInherited` in `packages/opencode/src/session/prompt.ts`; `inherited`, `sameSource` in `packages/opencode/src/session/pause.ts` |
| `cc121249f8` | 2026-12-23 | Skip a subagent that cannot be released, finish an unpause whose caller left, claim a handed-over pause | `releaseInherited`, `unpause`, `admit`, `waitForUnpause`, `claimWaiter` in `prompt.ts` |
| `70dcae8579` | 2026-12-23 | One time limit for all subagents, a second try, `skipped` in the answer; `waiter` stored with `stoppedAt` | `releaseInherited`, `RELEASE_LIMIT_MS`, `stopForPause`, `claimWaiter`, `UnpauseResult` in `prompt.ts`; `skippedText` in `pause.ts` |
| `d7a531970c` | 2026-12-23 | An unpaused root releases only the newest pause; the limit counts from the last release; the TUI names skipped subagents | `releaseInherited`, `RELEASE_STALL_MS`, `RELEASE_LIMIT_MS` in `prompt.ts`; `inherited` in `pause.ts`; `pauseAction` in `packages/tui/src/component/prompt/index.tsx` |
| `7901e4ac38` | 2026-12-25 | One stuck subagent no longer keeps the older ones paused | `newest` in `releaseInherited` in `prompt.ts` |
| `c95c9fb0d5` | 2026-12-26 | Nor does one under maintenance, which made the whole unpause fail | the same |
| `eeac32de86` | 2026-12-30 | The same for the ones that hold the lifted pause: linked resubmission had put a read of the subagent before the point where a failure is caught, so one under maintenance ended the unpause halfway | `attempt` in `releaseInherited` in `prompt.ts` |
| the commit that adds this row | 2026-12-30 | A subagent under maintenance no longer ends a pause halfway either: the ones after it were not paused, and the session got no notice. It keeps working, and the log names it | `hold` in `announcePause` in `prompt.ts` |

## Verification

- On m4max: `pause` 104 pass; with `approved-action`, `pause-refusal`, `pause-contention`, `pause-list-bound`, `async-snapshot`, `run-state`, `exact-owner-fence` and `compaction` 250; `prompt` 249, one of them only when run alone (a plugin tool test with its own 30 s limit, known to be flaky under load); `httpapi-session` and `httpapi-exact-abort` 84. The eight new tests fail without the change: another time or another source, each with an unpause, a guarded unpause and a prompt on another model; and a second pause of the root or of its parent during the release. So do those of the later commits.
- `bun typecheck` in `packages/opencode`: clean.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.

## Current maintenance notes

- Unpausing a session that is not paused once more, as the message about skipped subagents suggests, releases the next older group. Its work can be days old by then.
- A subagent that a pause passes over, because it is under maintenance or its write gave up waiting for the database lock, keeps working. The pause still reports success, and only the log names the subagent ("subagent not paused").
- Known gaps: a skipped subagent stays paused until another unpause of the session, and a parent waiting for its result waits with it. A wait for the write lock that is already running is not cut short by the shared limits, so an unpause can take about two minutes on a locked database, and six when some releases succeed. The TUI message for skipped subagents has no test. When OpenCode is killed after a session's pause is lifted and before its subagents are released, the remaining ones stay paused until the session is unpaused once more. Before this change any later unpause of it released them.
