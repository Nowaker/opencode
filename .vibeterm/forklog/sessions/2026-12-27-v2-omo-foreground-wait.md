# v2: OMO foreground tasks report exactly once on the merged engine

## Identity

- Workday: 2026-12-27 (continued on 2026-12-28, 2026-12-29 and 2026-12-30)
- Session: [`ses_d6f311996fferXJQdQtb7X6i9I`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d6f311996fferXJQdQtb7X6i9I) on hania-arch, from 2026-12-28 12:42Z on the NAS, for the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu)
- Agent/platform: Sisyphus (OMO) on `anthropic/claude-opus-5-6` / linux
- Repository: `forks/oh-my-openagent` (GitHub `Nowaker/oh-my-openagent`); no OpenCode source changed
- Integration branch: `feat/v2-phase8-omo`, fast-forwarded to `4ca95dd80a` on 2026-12-30 after the outside review
- Development branch: `feat/v2-foreground-wait` (local), pushed as `review/v2-foreground-wait`
- Upstream base: unchanged since the [v2.6.4 merge](./2026-12-19-v2-merge-upstream-264.md)
- Source result commits: `a7f64352e2` (round 1), `324c718337` (round 2), `c946f5f874` (round 3), `bd195c5342` and `4ca95dd80a` (follow-ups)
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
- Rollout order: before the merged engine is installed on a machine, that machine needs both this fix and the Vibeterm Tools change reviewed as `cdc19b63a4` (`fix/v2-tools-on-merged-engine` in `nowaker/opencode-tools`), landed on Tools master before `v2-nowaker` moves. It lands under another SHA, because it is rebased first. Without the Tools commit, Tools reports every native spawn on the merged engine as refused.
- `v2-nowaker` is never pushed before the landing is approved and both are in place. The push itself starts the rollout: the collector's fork sync (`fork:opencode2`) rebuilds and installs `opencode2` on every machine that follows the branch.
- A limit for a stuck child is not part of this work: `syncPollTimeoutMs` and `syncMaxAssistantTurns` have no counterpart in the v2 bridge, so a stuck child blocks its parent. It is on the v2 sub-coordinator's list.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `forks/oh-my-openagent` | `review/v2-foreground-wait` | `a7f64352e2` | `324c718337` | commit, fast-forward push |
| `forks/oh-my-openagent` | `review/v2-foreground-wait` | `324c718337` | `c946f5f874` | commit, fast-forward push |
| `forks/oh-my-openagent` | `review/v2-foreground-wait` | `c946f5f874` | `4ca95dd80a` | two commits, fast-forward pushes |
| `forks/oh-my-openagent` | `feat/v2-phase8-omo` | `bdc5fde013` | `4ca95dd80a` | fast-forward push |

## What changed

The state after round 3 and its follow-ups:

- The engine's completion notice is off for every foreground task. Each call stores its own debt in the plugin's storage (`foreground-task/<child>/<notice>`) before the child is admitted, and clears exactly that one. Round 2 kept a single debt in the child's metadata.
- An answer settles its debt only once the engine has stored it as the call's result, which the bridge checks at the parent's next step.
- When the bridge starts it takes up every open debt, finished children included. A refused notice is repeated after 1 s, 5 s, 30 s and 2 min under the same message ID, which the engine admits once.
- `foregroundHandoffMs` waits as long as it says; the ten-minute cap applies only to `background_output`.
- Only an interrupt with reason `user` counts as a stop: it cancels the child without a notice. An aborted call waits at most 60 s for that event. After any other abort, a shutdown included, the child runs on and its end is reported.
- After the handover, a stopped or archived parent gets the notice without being woken, a moved one is looked up when the notice is sent, and a deleted one settles the debt.
- One failed parent lookup at start no longer skips the debts after it, and a deleted parent is recognised by the older engine's error tag too.
- The debt of a child whose launch ended before the engine admitted it is never dropped; it costs one wait and one lookup per start. `bd195c5342` dropped it and `4ca95dd80a` took that out again: `v2-nowaker` `168e030634` doesn't mark an admitted child, so one that was shut down before its first step looks the same and would have gone unreported.

## Engine changes in the merge that Vibeterm has to know

Reported on 2026-12-29 by the v2 sub-coordinator [`ses_e383ee7faffe6JX8m2EP26dXUC`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_e383ee7faffe6JX8m2EP26dXUC) from Tools' tests on the merge build; they add to the merge record's list.

- `server.connected` now carries `data.stream`. Tools' event reader accepted only empty data; fixed in the Tools change reviewed as `cdc19b63a4`.
- A child session sends its last reply to its parent as `<background-result kind="subagent">` each time it finishes, and wakes the parent. A child created with `metadata.subagentNotice: "none"` does neither.
- Plugins get a missing session as `SessionNotFoundError`, the public API's tag, and no longer as the internal `Session.NotFoundError`.
- `GET /api/provider`, and `model`, `generate`, `voice` and `websearch`, no longer wait for plugins (upstream `ce7b4252d8`). The provider list can be empty right after start; `provider.updated` follows.
- A child cancelled during a forced restart sends its parent `<background-result kind="subagent" ... state="cancelled">` and wakes it, so the parent can start one short turn before the engine is sealed.
- The command palette's title is "Search commands".

## Features touched

None. The change is in OMO's v2 bridge.

## Verification

Round 3, on the NAS:

- `c946f5f874`: plugin-v2 unit tests 278/0; both typechecks clean.
- `c946f5f874` on real engines (`hrd_my8oz3vjd0520dd4da`): the whole parity suite on the merge build 35 covered, 0 failed, 9 skipped; 61 probes pass and one is skipped (`baseline-native-glob-rejection`, no baseline bundle given). The six foreground probes pass on the merge build; on the pre-merge build five pass and `foreground-restart` is skipped, because that engine doesn't continue foreground children after a restart.
- `4ca95dd80a` (`hrd_my9gn77p17d44cbca2`): both typechecks clean, unit tests 281/0. The six foreground probes pass on the merge build; on the pre-merge build five pass and `foreground-restart` is skipped. Whole parity suite on the merge build 35 covered, 0 failed, 9 skipped.
- `bd195c5342` (`hrd_my9fjx1y44da06e5ff`): both typechecks clean, unit tests 286/0, six foreground probes pass on the merge build, parity 35 covered, 0 failed, 9 skipped. None of these tests caught the fault the review found by reading.
- An earlier run (`hrd_my8ifobbd663c2eb9f`) is void: the copied bundle folder lacked `node_modules`, so OMO never loaded.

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
- `bd195c5342` - settles debts of deleted parents and survives a failed lookup; its clean-up of never-admitted children is taken out by the next commit
- `4ca95dd80a` - keeps the debt of a child that was never admitted
- Required trailer: `AI-Session-ID: ses_d6f311996fferXJQdQtb7X6i9I`

## Historical evidence carried forward

- This replaces the [v2.6.4 merge record](./2026-12-19-v2-merge-upstream-264.md)'s statement that a machine needs `a7f64352e2` before it runs the merge: it needs `4ca95dd80a`.

## Unknowns and blocked verification

- Outside review: round 2 not cleared, five points, all addressed in round 3. Round 3 (`c946f5f874`) is clear, by reading only. `bd195c5342` was not cleared, for the clean-up above only. `4ca95dd80a` is clear, by reading only.
- The review of round 3 left three follow-ups. A debt that never ends is accepted, see above. Both engines give plugins `storage` whenever they announce `subagentOptions` (checked in the source of `168e030634` and `2c6a77b797`). Debts that a build at `324c718337` left in a child's metadata are not read; that build was never installed.
- The review's claim that the `within-handoff` probe set no limit was wrong: it ran with 600 s. The case where the limit runs out was missing; `foreground-past-handoff` and `foreground-stop-past-handoff` cover it.
- The engine has no cancel for a single tool call, only a stop of the whole session.
- A notice sent while the engine is still carrying out the parent's stop can wake the parent once. From reading the code, the engine's own notices have the same gap.
- The pre-merge engine never continues an unfinished foreground child after a restart, so there its end stays unreported.
- Vibeterm's pause on v2 was checked by reading code only: nothing found in the engine interrupts a run for it.
- For the later v2.6.7 merge: two ways to end the debt of a never-admitted child without losing a report. Either the engine announces a capability of its own, such as `subagentNoticeMark`, and also writes the mark on a child that is already running. Or OMO records the admission itself in the `prompt` session hook, which both engines run before they admit a prompt (seen in the source, not tried).
