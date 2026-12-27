# An unpause survives an engine that dies before the run begins

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/unpause-survives-crash` (on `e351c93275`)
- First local commit: `56e3febcad`
- Current local commit(s): `56e3febcad`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not applicable, [the session pause](./2026-11-14-session-pause.md) is local

## Original request

`ses_d6467fdc0ffeY32nimoecUgT9m`, 2026-12-26: "an unpause clears the pause in the database, the note that a run is owed lives only in memory (`takingUp`), and the engine dies before the run starts. Then nothing continues the session."

## Release note

- A session that is unpaused just before its opencode dies stays paused with everything it held, so another unpause continues it.

## Goals

- A held prompt or a cut turn goes on once, whichever engine unpauses it after the crash.
- While the engine that unpaused lives, the session is unpaused for every client, as before.

## Non-goals

- Repeating the unpause without anybody asking. That is Vibeterm's.

## Rationale and constraints

- An unpause that a run has to follow keeps the pause stored, with `lifted`: the engine that lifted it (`Engine.Identity`). `SessionPause.read`, `get` and `list` take such a pause for gone while that engine lives on this host. Once it is dead, or on another machine, the pause holds again.
- The first thing the run stores ends the pause in the same transaction (`storeFirst`): a step, a command's step, a deferred tool that starts, or a summary's row.
- A run that ends with nothing to do, and a Stop, end it too. A run that cannot begin gives the pause back, without `lifted`.
- An engine that closes the session in order (a tab that ends, `/global/dispose`) interrupts the run while it still lives itself. It then notes `lifted.left: true`: the pause holds again at once, and its end is still owed. `opencode serve` has no handler for SIGTERM, so there the process just dies.
- So a pause that holds and has `lifted` is one whose unpause is still owed. `SessionPause.owed` says so.
- A new pause before the run takes over what the lifted one held. If the run had already looked at the pause, it goes on, and with its first row the new pause gives up what it took over: the cut turn and the held prompts are the run's. Prompts that came in since stay held.
- A new pause also takes over one whose unpause is owed, whoever set either, and so for the subagents. Otherwise Vibeterm's repeated unpause would lift a session that somebody has just asked to stop.
- Held prompts that are stored again under new IDs are renamed in the lifted pause too (`SessionPause.follow`), in the same transaction.
- `lifted` is in no API and no event. An older engine sees an ordinary pause.
- Before its first row the run asks whether what it was given is still its own (`SessionPause.taken`), and otherwise ends without storing or sending (`RunsElsewhere`). It is not when the pause is gone, when another engine lifted the pause that stands there, or when that pause has nothing of the one this run goes on from (`carries`: the same `stoppedAt` and the held prompts first). The last one is a session that another engine ran meanwhile and that was paused again since. A subagent whose loop waits in this engine (`waiter`) never steps back: the other engines leave its turn to this one, also when they end the pause.
- A resumed subagent whose run steps back reports nothing to its parent. The engine that runs it does.
- What became of an unpause whose run stored nothing (`done`, `failed`, `left`) is stored by `SessionPause.settle`. If the database refuses, it is tried 8 more times over at least a minute, and each time waits up to 60 seconds for the writer. An outcome for a session that has moved away or was deleted is dropped. The next pause or unpause in that engine stores it first, in its own transaction. A Stop, or a new run, turns an outcome still waiting into `done`.
- `ps`, which tells an engine from a process that got its number, runs only outside a transaction, and its last answer is remembered for the reads inside one. If `ps` fails or says nothing readable, that answer stands, and an engine whose process number is there counts as alive.
- A subagent that inherited the pause has the field on its own pause, also while its loop waits in a living engine. An unpause of just that subagent leaves its turn to that engine.

### Together with [linked resubmission](./2026-12-21-linked-resubmission.md)

A recovery pause says whether the linked input of a parked child may still be sent. Both features write to `session/pause.ts`, and a merge without conflicts would still be wrong. What has to hold:

- A recovery pause keeps its source, reason and `recovery`. Written over a lifted pause it takes only the held prompts, never the old refusal: with that pause's `resubmissionEvidence` a final one would read as liftable, and the step could run twice (`write` in `pause.ts`).
- A final recovery pause is never lifted (`claimedRetry`).
- A pause whose end reopens a receipt is cleared at once and not marked `lifted` (`reopened` in `endPause`). The open receipt says by itself that a run is owed, and `recoverParkedChildren` brings it back after a crash. A pause that holds again would keep the recovery from it, and every later unpause would be refused.
- So there is no lifted recovery pause that a new pause could take over.
- A subagent that gets a recovery pause while its own subagents are released does not hand it to them, they are released. It is about the input of its own session, and would read as final there (`releaseInherited`). This one is wrong in the linked resubmission alone as well.

## Known limits

- An older engine that unpauses in that moment, and dies before it stored anything, loses the wake as before.
- A subagent waits in engine A, and engine B unpauses it. If A dies before its loop has stored a step, nobody goes on, as before: B has left the turn to A and cleared the pause.
- Closing a tab right after an unpause does not take the unpause back: it is owed, and Vibeterm runs the work in another engine.
- If the database refuses an outcome through all retries and the engine then ends, a finished or stopped unpause looks owed.
- An engine that dies after the host changed its name is on another machine for everybody else: its pause holds, but nobody repeats the unpause.
- Vibeterm reads the database, where the session looks paused from the unpause until the run stores its first row.
- `src/owner/engine.ts` is the file of `killed-compaction-resumes`, except that `livesElsewhere` answers `undefined` when `ps` told nothing. Whichever lands second keeps that and checks its callers. The hunks in `prompt.ts` that replace `waiterElsewhere` can conflict.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `56e3febcad` | 2026-12-26 | The pause stays stored until the run has begun | `lift`, `begun`, `taken`, `carries`, `settle`, `supersede`, `owed`, `follow`, `isLifted`, `read` in `packages/opencode/src/session/pause.ts`; `endPause`, `stopsFor`, `storeFirst`, `settleTakingUp`, `tracked` in `packages/opencode/src/session/prompt.ts`; `storeFirst` in `compaction.ts`; `settleContinuation` in `compaction-continuation.ts`; `packages/opencode/src/owner/engine.ts` |

## Verification

On m4max:

- `test/server/unpause-survives-crash.test.ts`: 6 pass, with engine processes that end between the unpause and the run, by SIGKILL, by SIGTERM, or after `/global/dispose`. The held prompt and the cut turn fail on `e351c93275`. A second unpause starts no other run. A subagent cut in its turn goes on once after two engines died.
- `test/session/pause.test.ts`: 172 pass, with a subagent and its own subagent that wait here while another engine ends their pause, a failing `ps`, and an outcome for a session that moved away or was deleted. `test/owner/engine.test.ts`: 2 pass. `test/session/pause-refusal.test.ts`: 10 pass. `test/server/parked-subagent-replacement.test.ts`: 1 pass. `test/server/message-history-boundary.test.ts`: 2 pass. `test/server/httpapi-session.test.ts`: 78 pass, three of which now ask `SessionPause.read` instead of the stored key.
- With the installed 1.19.6-vt-1398 as the older engine: after the crash it sees the pause and answers the held prompt once. If it unpauses while the new engine lives, the prompt goes out once.
- 2026-12-27, GitHub runners (Linux), as part of the wind down (`dafb114d17`, [run](https://github.com/Nowaker/opencode/actions/runs/52046494053)): 10,547 pass and only the type check is red beyond the baseline, with two errors from here. `storeFirst` in `compaction.ts` did not allow the error of `createMessage`, and the test read its event stream with `for await`. The commit that adds this line fixes both. It has not been checked yet.

## Timeline

- 2026-12-26 `ses_d61397930ffeCRDTK1d1Eim3W8` - written.
