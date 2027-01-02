# A Meridian restart pauses only what is at work

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `pause-busy-only` (reviewed first), `restart-pause-joined` (with `timed-session-pause`)
- First local commit: `814047db30`
- Current local commit(s): `814047db30`, `9aa85aa270`, `da2ba34d49`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not applicable, [the session pause](./2026-11-14-session-pause.md) is local

## Original request

From the Meridian coordinator `ses_fe8a27c6effe6KEx3TRNvOLgUo`, 2026-12-29:

> A restart puts its pause on a subagent only if it has a turn running, a deferred tool call, or a prompt waiting. Finished and idle ones get no pause record. The pause on the root must still cover a subagent that is started or prompted DURING the restart, so check first how that works when the subagent carries no record of its own.

> Lifting the pause of a session that had nothing stopped writes no message and doesn't change its `time_updated`. The same for the pause itself. The session whose turn really was stopped keeps its message as today.

> Pauses set by a person or another tool stay exactly as they are.

## Goals

- A restart's pause is recorded on the session and on its subagents at work, not on the finished ones.
- A subagent that starts to run during the restart waits, and goes on when the session above it is released.
- Pausing and unpausing an idle session for a restart leaves no message and the same `time_updated`.
- Finished subagents that an older engine paused are still released, just as silently.
- A prompt that a pause of the parent held in an idle subagent is answered after the unpause. Before, it stayed unanswered, whoever had paused.

## Non-goals

- Pauses by a person or another tool: they still go to every subagent, with a notice.
- A message in a subagent that is released with its parent. There never was one; only a subagent unpaused by itself has it.

## Rationale and constraints

- On 2026-12-29 two restarts on mini wrote into about 750 finished subagents. Session sync copies a session whose `time_updated` moved and ran hours behind. The release of two large trees also ran past Vibeterm's limit of 300 s, which then unpaused the rest one by one, with a message each.
- The sessions above are looked at once per run, as it starts, not at every step: a pause that lands later finds the run and is written to it.
- A write that leaves `time_updated` alone looks like a stranger's to Vibeterm's continuation journal, which then never applies the claim waiting there. A session with `metadata.vibeterm.continuationAuthority` therefore gets a new time as before.
- The pause above counts only if that session lives on this machine. The machine it lives on could not lift a copy taken here.
- When OpenCode is killed while a step runs, the pause stays `pending`, and only an engine that is gone could have changed it. The record therefore names the engine (`runner`). A prompt held in such a subagent starts after the unpause only once that engine's process is gone. If it lives, it reads the prompt itself; if it isn't named, as in a record of an older engine, the prompt is left alone, as two engines could otherwise run it.
- The record says when the engine started, by the boot on Linux, so a process number that went to another process does not keep the prompt waiting. An engine of another machine counts as gone only once this machine is the session's recorded home, because the move here has fenced it. Without a recorded home that cannot be told, and the prompt is left alone.
- A new subagent's prompt is not held at admission. Its sender, often the parent's `task` call, would get the prompt back as the answer. The run starts and waits at its first step instead.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `814047db30` | 2026-12-29 | One write per pause, and `touch: false` | `setPauseMetadata` in `packages/opencode/src/session/session.ts` |
| `9aa85aa270` | 2026-12-29 | Which subagents get the record, how others find it, what leaves no trace | `atWork`, `coveringHere`, `letGoOn`, `inheritPause`, `finishRelease` in `packages/opencode/src/session/prompt.ts`; `onlyAtWork`, `stoppedNothing`, `covering` in `packages/opencode/src/session/pause.ts` |
| `da2ba34d49` | 2026-12-29 | A pending pause names the engine that runs the step | `runner` in `packages/schema/src/session-pause-event.ts`; `thisEngine`, `livesElsewhere`, `handOver`, `finishRelease` in `prompt.ts` |

## Verification

- On the NAS, joined with `timed-session-pause`: `test/session/pause.test.ts` 156 pass, 0 fail. On `pause-busy-only` before that also `test/session/prompt.test.ts`, 354 pass and 1 skipped.
- The new tests failed on the code before. One has a session with one running and 200 finished subagents: the 200 keep their session, message and part rows unchanged over a restart, and a subagent started meanwhile waits and is answered afterwards. Two write the pause as an older engine did and release it with this one. Five cover the outside review: a session with a continuation claim, a subagent deleted meanwhile, a session above that lives elsewhere, and an unpause of an idle subagent, without a pause of its own and with a person's.
- "a takeover cut off before it reached the subagents" now gives its subagent a waiting prompt, as a restart no longer pauses an idle one.
- `bun typecheck` in `packages/opencode`: clean.
- Crash rounds with a real OpenCode, killed with SIGKILL (`ses_d4371ff31ffeUYbgpGh31bpmkB`): before the last commit the subagent's prompt was lost in 4 of 4 kills after both records were written, and in none of 2 between the two writes. The test for the killed engine in `pause.test.ts` failed on that code.
- A real Meridian restart on mini with an installed build (2026-12-31 07:20Z): 3 finished subagents were still written under sessions on the new build, against 742 on 2026-12-29.

## Timeline

- 2026-12-29 [`ses_d62dc5dbcffe4NT1yWubfKxJjy`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d62dc5dbcffe4NT1yWubfKxJjy) - written.

## Current maintenance notes

- An engine built before this still writes into every subagent of the sessions it owns, until its tab is restarted. A subagent it starts during a restart is not held.
- `onlyAtWork` names Vibeterm's tool `vibeterm_schedule_meridian_restart`. Renaming that tool brings the old behavior back.
- A subagent unpaused by itself during a restart is remembered in the engine's memory only. An engine replaced meanwhile holds it again at its next run, until the restart ends.
