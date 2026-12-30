# Prompts and tools an interruption left behind are settled

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `interrupted-turn-followups` (on `inherited-pause-identity`), rebased and changed as `killed-compaction-resumes` (on `e351c93275`)
- First local commit: `806b3bf469`
- Current local commit(s): `806b3bf469`, `dbe283a6c2`, `2eeda9c963`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Original request

Two gaps the reviews of [canceled and held turns](./2026-12-23-canceled-and-held-turns.md) and [ended turns](./2026-12-23-ended-and-cut-turns.md) left open.

## Goals

- When OpenCode dies between a finished compaction summary and what follows it, the queued prompts are still answered and the interrupted work goes on.
- A tool call a pause held back never runs once another call of its step was rejected.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `806b3bf469` | 2026-12-23 | A held-back call next to a rejected one is recorded as not run | `neverRun` in `prompt.ts` |
| `dbe283a6c2` | 2026-12-23 | The same for one an engine that died left pending | `runLoop`, before `runDeferred`, in `prompt.ts` |
| `2eeda9c963` | 2026-12-23 | A compaction request stays marked as open until its continuation and queued prompts are stored; cut-off summaries are marked as such | `openPart`, `openSummary` and `Input.open` in `compaction-continuation.ts`; `cutOff` in `processCompaction` in `compaction.ts`; `reopenCompaction` in `prompt.ts`; `cutOffSummary` in `message-v2.ts` |
| the commit that adds this row | 2026-12-28 | The mark is closed instead of removed, and a cut note is written over | `closedPart` in `compaction-continuation.ts`; `cutNote` in `compaction.ts` |
| `5a42ff868f` | 2026-12-26 | The mark names its engine, and an open compaction is left to it while it lives | `Engine` in `packages/opencode/src/owner/engine.ts`; `openParts`, `openSummary`; `withoutFailedCompactions` in `message-v2.ts` |
| `refactor(session): a finished summary is never reopened` | 2026-12-29 | `openSummary` and `reopenCompaction` are gone: since `ee49305228` an engine finishes a summary only together with what follows it | `cutOff` in `processCompaction` in `compaction.ts` does what is left |

- The mark is an ignored, synthetic text part on the request with `metadata.compaction_open`, which holds the engine's owner ID, process number, host and start time, on Linux also the boot's ID and the start in clock ticks since that boot. The transaction that stores the continuation closes it: `compaction_closed` takes the place of `compaction_open`. An unfinished summary whose engine is gone gets the state of one whose engine shut down: a `MessageAbortedError`, `time.completed` and no `finish`. Its request still waits, so the compaction runs again.
- An attempt that ends without a summary closes its mark too: only an engine that is at it, or died at it, leaves one open.
- No row of the request is ever removed. A copy of the session made while the mark was open would keep it, and session sync, which never removes a row only the copy has, would refuse every later move (`ses_d702ffa6fffe3UKPPYHReIhpw0`, 2026-12-28). So a closed mark stays, empty and ignored, one for each attempt, and a compaction made again writes over the lost one's cut note, or empties it when the message to cut at is gone.
- The old summary is not deleted. Another machine can hold a copy, and session sync would bring it back or take the two for diverged. Agreed with session sync (`ses_d702ffa6fffe3UKPPYHReIhpw0`), which copies a changed message without a change on its side. In the chat the old one stays, marked as interrupted.
- A finished summary says that the compaction is settled, whatever the mark says. An OpenCode from before this change ignores the mark and leaves it.
- While that engine lives, another one on the same host does not mark its unfinished summary as cut off, but writes its own beside it. A summary is unfinished until what follows it is stored, so also while the autocontinue hook runs.
- A process number can go to a new process, which then started at another time than the engine. Linux tells that by `/proc/PID/stat` and the boot's ID, which no clock change moves: `ps` there adds the uptime to a boot time that moves with the clock, so after a clock step a living engine looked like a later process, and its summary was cut off. macOS stores the start itself, and `ps` reads it.
- When the start cannot be told, the engine may live and is left alone: `ps` fails, as on a machine short of memory, `/proc` hides the process, or a mark on Linux has no boot.
- Two engines can so summarize for the same request side by side. The first to store its summary counts and goes on with the turn. The other finds that summary under the write lock, stores its own as interrupted and closes its mark: no second continuation, no prompt moved once more (`summarizedElsewhere`, outcome `superseded`).
- The other one then waits for the end of that turn, looking every two seconds (`turnElsewhere` in `prompt.ts`), as its callers, a parent's task call among them, need the answer. That is the first step behind the summary that ended the turn, or the summary when nothing was to go on. The closed mark names the engine that finished the compaction (`compaction_finished_by`). When that engine is gone before the answer, the waiting one goes on with the turn itself.
- It answers no input stored until that step ended, as the first engine does. Later input gets a run of its own. The caller of an input the first engine answers gets the answer of the turn, not that input's own.
- Behind some ends the first engine stops and leaves what waits to the callers of those prompts, who can be in the other one (`stopsBefore`): an error, but for a prompt that never fits, a rejected tool and a structured answer; in a linked turn any error. There what has no answer yet is unread again, by the old ID of a moved prompt too. After a cancel it stays.
- A pause at which the first engine ended its run (`stoppedAt` without a `waiter`), or a first engine from before this change, which leaves no name: there is no waiting. Callers get the interrupted summary, whose error says that another OpenCode process finished the compaction.
- `Engine.processElsewhere` is the check a paused session's waiter already had, moved out of `prompt.ts`.
- A summary without a finish is never sent to a model.
- When the continuation cannot be stored, the mark is closed, as this engine is done with the attempt. Since `ee49305228` the summary is not finished then either, so the next run summarizes the conversation once more and answers the queued prompt. Before, the summary stood and hid that prompt, which nobody answered. A plugin's autocontinue hook that throws counts as "go on".

## Release note

- When OpenCode dies while it compacts a conversation, your queued prompts are still answered and the work goes on at the next start.

## Verification

- `packages/opencode/test/session/prompt.test.ts`: the engine goes away in the `experimental.compaction.autocontinue` hook, then its next run or a new prompt answers the queued prompt once, after one continuation, and neither request holds the lost summary; before the change nothing was sent. A finished summary under an open mark is not made again. A hook that throws causes no second summary; a continuation that cannot be stored causes one, and the queued prompt is answered once. Half a summary reaches neither the next summary nor the answer. A held-back `bash` next to a rejected `glob` never runs. Each rule was taken out once and made its test fail.
- Two engines on one request: "a turn whose compaction another engine finished first" in `prompt.test.ts`, "a linked turn whose compaction another engine finished first" in `parked-child-resubmission.test.ts`. The other engine's rows are stored while this one still summarizes. On GitHub on 2026-12-29 (`fork-ci/compaction-settled-once-1`): `parked-child-resubmission` 230 pass, `pause` 179, `message-v2` 99, `compaction` 88, `task` 24, type check clean. After the outside review (`155161d246`, `fork-ci/compaction-settled-once-5`, 2026-12-30): `prompt` 474 pass, `parked-child-resubmission` 231; the 10 tests added for it fail on the source of `a30d0fd910`.
- `5a42ff868f`: the unfinished summary of an engine that lives stays as it is beside the one the run writes, and is cut off when only the process number is taken; a half-written summary of a living engine stays unmarked and reaches no request; marking a summary moves its `time_updated`, which session sync needs. On m4max: `compaction` 86 pass, `message-v2` 96. With a `ps` that fails, both are left alone too; each test fails when that counts as gone.
- Before the rebase, on m4max: `prompt` 254 of 255 pass; the other one downloads from npm and ran into its 30 s limit (fixed on `prompt-tests-without-npm`). `compaction`, `message-v2`, `approved-action` and `pause` 244.
- `bun typecheck` in `packages/opencode`: clean.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written; on 2026-12-26 the old summary is marked instead of deleted; on 2026-12-28 the start on Linux no longer depends on the clock, found by the outside review.
- 2026-12-29 same session - two engines that compact for the same request; the fault was found by `ses_d695bbd88ffeBBmTT52yFUvglR` while reading. The outside review by `ses_d3f17933affe6G8dyOmqH8wS3T` found that a shutdown of the first engine counted as its answer, and that the second one could wait without end; both corrected on 2026-12-30.

## Current maintenance notes

- Since `ee49305228` a summary is finished in the transaction that stores what follows it, and that one also closes the mark. An engine that dies before it leaves an unfinished summary, which the next run makes again.
- Known limit: an engine dies in the middle of a compaction, one from before `ee49305228` completes that compaction and dies before it stores what follows. The compaction then counts as settled, and the prompts it hid stay unanswered.
- Known limit: two engines, one of which fails its compaction and goes on without it while the other succeeds. Both go on.
- When a run ends, it rewrites the marks of the compactions it finished (`leaveFinished` in `prompt.ts`): `compaction_left` tells a waiting engine to go on with the turn, a mark without a name tells it to end, after a Stop or at a pause. A time limit instead would not do: a project can be closed between two steps, and a step can take an hour.
- Known limit: a Stop in the waiting engine ends only its wait, not the other one's turn. If the mark cannot be written while the process of the other engine lives on, the waiting one waits until that process ends or a Stop; the log says so.
- Known limit: three engines on one request. When the first is gone, both others go on.
- Known limit: a prompt both engines take up is answered twice. That can happen to one stored between the end of the first engine's last step and its next read, and behind a turn that ended because its model is gone, where the first engine goes on by itself. So can one that reaches the first engine within the two seconds between two looks of the waiting one, right after the run that compacted has ended. Not telling these apart is on purpose: the other side would be a prompt nobody answers.
- Known gap: the summary written before the interruption is written a second time, which costs one more model call. An engine whose process lives but whose project was closed between the summary and what follows it leaves the mark: another process then writes its own summary, and the unfinished one is never marked as cut off unless that process ends. A host that changes its name makes its engines look gone. So do engines with one host name in separate process namespaces, such as containers, which cannot see each other's processes.
