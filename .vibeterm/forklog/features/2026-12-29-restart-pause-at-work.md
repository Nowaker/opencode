# A Meridian restart pauses only what is at work

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `pause-busy-only` (on `3220680687`)
- First local commit: the two commits of that branch
- Current local commit(s): the same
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
- A new subagent's prompt is not held at admission. Its sender, often the parent's `task` call, would get the prompt back as the answer. The run starts and waits at its first step instead.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `fix(session): a metadata write can leave the session's time alone` | 2026-12-29 | `touch: false` | `setMetadata`, `storeMetadata` in `packages/opencode/src/session/session.ts` |
| `fix(session): a Meridian restart pauses only what is at work` | 2026-12-29 | Which subagents get the record, how others find it, what leaves no trace | `atWork`, `inheritPause`, `exempt`, `orphaned`, `finishRelease` in `packages/opencode/src/session/prompt.ts`; `onlyAtWork`, `stoppedNothing`, `covering` in `packages/opencode/src/session/pause.ts` |

## Verification

- On the NAS: `test/session/pause.test.ts` 149 pass, `test/session/prompt.test.ts` 354 pass and 1 skipped, 0 fail in both.
- Six new tests in `pause.test.ts` failed on the code before. One has a session with one running and 200 finished subagents: the 200 keep their session, message and part rows unchanged over a restart, and a subagent started meanwhile waits and is answered afterwards. Two write the pause as an older engine did and release it with this one.
- "a takeover cut off before it reached the subagents" now gives its subagent a waiting prompt, as a restart no longer pauses an idle one.
- `bun typecheck` in `packages/opencode`: clean.
- Not tried: a real Meridian restart with an installed build.

## Timeline

- 2026-12-29 [`ses_d62dc5dbcffe4NT1yWubfKxJjy`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d62dc5dbcffe4NT1yWubfKxJjy) - written.

## Current maintenance notes

- An engine built before this still writes into every subagent of the sessions it owns, until its tab is restarted.
- `onlyAtWork` names Vibeterm's tool `vibeterm_schedule_meridian_restart`. Renaming that tool brings the old behavior back.
- A subagent unpaused by itself during a restart is remembered in the engine's memory only. An engine replaced meanwhile holds it again at its next run, until the restart ends.
