# v2: OMO foreground tasks report exactly once on the merged engine

## Identity

- Workday: 2026-12-27 (continued into the morning of 2026-12-28)
- Session: [`ses_d6f311996fferXJQdQtb7X6i9I`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d6f311996fferXJQdQtb7X6i9I) on hania-arch, for the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu)
- Agent/platform: Sisyphus (OMO) on `anthropic/claude-opus-5-6` / linux
- Repository: `forks/oh-my-openagent` (GitHub `Nowaker/oh-my-openagent`); no OpenCode source changed
- Integration branch: not decided; `feat/v2-phase8-omo` is unchanged
- Development branch: `feat/v2-foreground-wait` (local), pushed as `review/v2-foreground-wait`
- Upstream base: unchanged since the [v2.6.4 merge](./2026-12-19-v2-merge-upstream-264.md)
- Source result commits: `a7f64352e2` (round 1), `324c718337` (round 2)
- Forklog commit: this file's introducing commit

## User requests

The fork coordinator's order, after questions from this session on round 1:

> 1. The 10-minute cap: foregroundHandoffMs has to mean what it says.
> 2. No recorded outcome after the wait: never answer "running" without somebody who reports the end. Either wait on, or hand the child to the background with a notice and say so.
> 3. Engine shutdown: the child must not be cancelled by it; after the restart it goes on, as any background child does.
> 5. Reported twice within the hand-over time: please fix it in the same commit if it is in the bridge. If it is in the engine, only write it down.

## Goals

- A foreground task on an engine that runs every subagent in the background returns the child's answer, or its end is reported exactly once.
- One stable commit for an outside reviewer.

## Constraints and non-goals

- Nothing lands and nothing is installed live.
- A limit for a stuck child is not part of this work: `syncPollTimeoutMs` and `syncMaxAssistantTurns` have no counterpart in the v2 bridge, so a stuck child blocks its parent. It is on the v2 sub-coordinator's list.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `forks/oh-my-openagent` | `review/v2-foreground-wait` | `a7f64352e2` | `324c718337` | commit, fast-forward push |
| `forks/oh-my-openagent` | `feat/v2-phase8-omo` | `bdc5fde013` | `bdc5fde013` | unchanged |

## What changed

- The engine's completion notice is off for every foreground task. The bridge records on the child that its parent is owed one notice, and settles that debt once, with the call's answer or with the notice.
- `foregroundHandoffMs` waits as long as it says; the ten-minute cap applies only to `background_output`.
- A child that finishes within the handoff time is no longer reported a second time. The fault was in the bridge.
- A user stop cancels the child and no longer wakes the stopped parent. With the engine notice on, a real engine woke it.
- An engine shutdown doesn't cancel the child. The merged engine continues it after the restart and the bridge reports its end once.

## Features touched

None. The change is in OMO's v2 bridge.

## Verification

- On `254cf2e923`, the commit before the final amend: plugin-v2 unit tests 265/0; both typechecks clean; whole OMO v2 parity suite on the merge build (`opencode v2.6.5-vt-67-748a86ceb7`) 35 covered, 0 failed, 9 skipped.
- The amend changed only the `foreground-restart` probe and the commit message. On `324c718337`: script typecheck clean; `foreground-restart` passes on the merge build and skips on the pre-merge build. The whole suite was not repeated.
- New probes on the pre-merge build (`opencode v2.2.7-vt-65-5f76acb125`): `foreground-stop`, `foreground-stop-handoff` and `foreground-within-handoff` pass.

## Build and install

- Build command: OMO's `index` bundle into a scratch directory
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `a7f64352e2` - returns a foreground task's answer on background-only engines
- `324c718337` - reports a foreground task exactly once, whatever ends the wait
- Required trailer: `AI-Session-ID: ses_d6f311996fferXJQdQtb7X6i9I`

## Historical evidence carried forward

- This replaces the [v2.6.4 merge record](./2026-12-19-v2-merge-upstream-264.md)'s statement that a machine needs `a7f64352e2` before it runs the merge: it needs `324c718337`, or the commit the review settles on.

## Unknowns and blocked verification

- Outside review: TBD.
- The pre-merge engine never continues an unfinished foreground child after a restart, so there its end stays unreported.
- Vibeterm's pause on v2 was checked by reading code only: nothing found in the engine interrupts a run for it.
