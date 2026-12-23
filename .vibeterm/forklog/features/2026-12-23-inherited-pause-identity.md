# An unpause releases only the subagents its own pause stopped

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `inherited-pause-identity` (on `f35ef254d0`)
- First local commit: `528c2bc9ae`
- Current local commit(s): `528c2bc9ae`, `cc121249f8`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not applicable, [the session pause](./2026-11-14-session-pause.md) is local

## Original request

The fork coordinator found 79 subagents, paused by a restart a day earlier, that any later pause and unpause of their coordinator would have started all at once.

## Goals

- Unpausing a session releases the subagents that hold that same pause: same time, same source.
- A subagent an older pause left behind stays paused.
- A session whose own pause went away without an unpause (session sync, a move) still releases all its subagents when it is unpaused.
- A session paused again while its subagents are still being released keeps the remaining ones paused, and the next unpause releases them.

## Non-goals

- Clearing pauses that were left behind. They go with an unpause of the subagent itself, or of its root while the root is not paused.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `528c2bc9ae` | 2026-12-23 | Compare the pause, and hand subagents over to a newer one | `releaseInherited` in `packages/opencode/src/session/prompt.ts`; `inherited`, `sameSource` in `packages/opencode/src/session/pause.ts` |
| `cc121249f8` | 2026-12-23 | Skip a subagent that cannot be released, finish an unpause whose caller left, claim a handed-over pause | `releaseInherited`, `unpause`, `admit`, `waitForUnpause`, `claimWaiter` in `prompt.ts` |

## Verification

- On m4max: `pause`, `approved-action`, `pause-refusal`, `pause-contention`, `pause-list-bound` and `async-snapshot` 127 pass; `prompt` 249; `run-state`, `exact-owner-fence` and `compaction` 120; `httpapi-session` and `httpapi-exact-abort` 84. The eight new tests fail without the change: another time or another source, each with an unpause, a guarded unpause and a prompt on another model; and a second pause of the root or of its parent during the release. So do the four of the second commit.
- `bun typecheck` in `packages/opencode`: clean.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.

## Current maintenance notes

- Known gaps: a subagent skipped because it could not be released stays paused, with a warning in the log. When OpenCode is killed after a session's pause is lifted and before its subagents are released, the remaining ones stay paused until the session is unpaused once more. Before this change any later unpause of it released them.
