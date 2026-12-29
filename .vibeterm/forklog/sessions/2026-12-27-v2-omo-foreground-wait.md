# v2: OMO foreground tasks report exactly once on the merged engine

## Identity

- Workday: 2026-12-27 (continued on 2026-12-28 and 2026-12-29)
- Session: [`ses_d6f311996fferXJQdQtb7X6i9I`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d6f311996fferXJQdQtb7X6i9I) on hania-arch, from 2026-12-28 12:42Z on the NAS, for the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu)
- Agent/platform: Sisyphus (OMO) on `anthropic/claude-opus-5-6` / linux
- Repository: `forks/oh-my-openagent` (GitHub `Nowaker/oh-my-openagent`); no OpenCode source changed
- Integration branch: `feat/v2-phase8-omo`, after the outside review; unchanged so far
- Development branch: `feat/v2-foreground-wait` (local), pushed as `review/v2-foreground-wait`
- Upstream base: unchanged since the [v2.6.4 merge](./2026-12-19-v2-merge-upstream-264.md)
- Source result commits: `a7f64352e2` (round 1), `324c718337` (round 2), `c946f5f874` (round 3)
- Forklog commit: this file's introducing commit

## User requests

The fork coordinator's order, after questions from this session on round 1:

> 1. The 10-minute cap: foregroundHandoffMs has to mean what it says.
> 2. No recorded outcome after the wait: never answer "running" without somebody who reports the end. Either wait on, or hand the child to the background with a notice and say so.
> 3. Engine shutdown: the child must not be cancelled by it; after the restart it goes on, as any background child does.
> 5. Reported twice within the hand-over time: please fix it in the same commit if it is in the bridge. If it is in the engine, only write it down.

The fork coordinator's decisions on the outside review of round 2, which did not clear it:

> 1. Crash between clearing owedNotice and the stored answer: clear the debt only once the parent's tool result is stored (seen in the parent's next step). After a crash in that gap ONE notice too many is fine, none is not. Write that down as the rule.
> 2. A child that finished while the engine died, or whose notice failed once, is never reported again. At startup go through all open debts, finished children included; repeat a failed write; same notice ID.
> 3. Bind each debt to its call and clear exactly that one at the moment of writing.
> 4. Stop: only an explicit cancel of this call or an event with reason "user" counts. The watch gets a limit, and the parent's Stop still holds after "running" was answered: a stopped parent isn't woken.
> 5. The probe "within-handoff" sets no limit; give it one, and add a case on the real engine where it runs out.
> Follow-up: a deleted parent settles the debt without sending; a moved or archived one is looked up at sending.

## Goals

- A foreground task on an engine that runs every subagent in the background returns the child's answer, or its end is reported. After a crash one notice too many is acceptable, none is not.
- One stable commit for an outside reviewer.

## Constraints and non-goals

- Nothing lands and nothing is installed live.
- Rollout order: a machine needs this fix before or together with the merged engine. Pushing `v2-nowaker` starts that rollout by itself: the collector's fork sync (`fork:opencode2`) rebuilds and installs `opencode2` on every machine that follows the branch. So `v2-nowaker` is not pushed before the landing is approved and this fix is in place.
- A limit for a stuck child is not part of this work: `syncPollTimeoutMs` and `syncMaxAssistantTurns` have no counterpart in the v2 bridge, so a stuck child blocks its parent. It is on the v2 sub-coordinator's list.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `forks/oh-my-openagent` | `review/v2-foreground-wait` | `a7f64352e2` | `324c718337` | commit, fast-forward push |
| `forks/oh-my-openagent` | `review/v2-foreground-wait` | `324c718337` | `c946f5f874` | commit, fast-forward push |
| `forks/oh-my-openagent` | `feat/v2-phase8-omo` | `bdc5fde013` | `bdc5fde013` | unchanged |

## What changed

The state after round 3:

- The engine's completion notice is off for every foreground task. Each call stores its own debt in the plugin's storage (`foreground-task/<child>/<notice>`) before the child is admitted, and clears exactly that one. Round 2 kept a single debt in the child's metadata.
- An answer settles its debt only once the engine has stored it as the call's result, which the bridge checks at the parent's next step.
- When the bridge starts it takes up every open debt, finished children included. A refused notice is repeated after 1 s, 5 s, 30 s and 2 min under the same message ID, which the engine admits once.
- `foregroundHandoffMs` waits as long as it says; the ten-minute cap applies only to `background_output`.
- Only an interrupt with reason `user` counts as a stop: it cancels the child without a notice. An aborted call waits at most 60 s for that event. After any other abort, a shutdown included, the child runs on and its end is reported.
- After the handover, a stopped or archived parent gets the notice without being woken, a moved one is looked up when the notice is sent, and a deleted one settles the debt.

## Features touched

None. The change is in OMO's v2 bridge.

## Verification

Round 3, on the NAS:

- `c946f5f874`: plugin-v2 unit tests 278/0; both typechecks clean.
- Real engines and the whole parity suite: TBD (`hrd_my8ifobbd663c2eb9f`).

Round 2, on hania-arch:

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
- `c946f5f874` - keeps a foreground task's debt until its answer is stored
- Required trailer: `AI-Session-ID: ses_d6f311996fferXJQdQtb7X6i9I`

## Historical evidence carried forward

- This replaces the [v2.6.4 merge record](./2026-12-19-v2-merge-upstream-264.md)'s statement that a machine needs `a7f64352e2` before it runs the merge: it needs `c946f5f874`, or the commit the review settles on.

## Unknowns and blocked verification

- Outside review: round 2 not cleared, five points, all addressed in round 3. Review of round 3: TBD.
- The review's claim that the `within-handoff` probe set no limit was wrong: it ran with 600 s. The case where the limit runs out was missing; `foreground-past-handoff` and `foreground-stop-past-handoff` cover it.
- The engine has no cancel for a single tool call, only a stop of the whole session.
- A notice sent while the engine is still carrying out the parent's stop can wake the parent once. From reading the code, the engine's own notices have the same gap.
- The pre-merge engine never continues an unfinished foreground child after a restart, so there its end stays unreported.
- Vibeterm's pause on v2 was checked by reading code only: nothing found in the engine interrupts a run for it.
