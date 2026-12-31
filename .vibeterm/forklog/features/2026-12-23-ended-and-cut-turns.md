# Work a person ended stays ended, and work a pause cut goes on

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `canceled-work-followups` (on `cb94103d0c`), `esc-compaction` and `esc-ends-older-work` (on `87e4caa472`)
- First local commit: `b55280164c`
- Current local commit(s): `b55280164c`, `86d9b45a15`, `4718fa03c9`, `ecb22fd9d4`, `70dfbfce59`, `1b9a01046c`, `2dd2b0ff32`, `c3263191c2`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

TBD - no request of the user names this. It came out of the reviews of [the match rule](./2026-12-22-queued-prompt-match.md), [the takeover](./2026-12-22-compaction-prompt-takeover.md) and [canceled and held turns](./2026-12-23-canceled-and-held-turns.md); the forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) approved the two stored fields.

## Release note

- After you reject a permission, a prompt for another model goes there at once. Before, the old model first got a request to go on with the rejected work, without your prompt.
- Work you rejected or interrupted no longer comes back by itself through a compaction that a later message needs.
- After ESC during an automatic compaction, your next message is answered without a request to go on with the stopped work.
- A turn that `/compact` and a pause cut together goes on after the unpause.
- A prompt waiting for an automatic compaction is still answered when opencode is killed during the summary.
- API: `POST /session/{id}/abort?endsTurn=true` says that a person wants the turn to end.

## Rationale and constraints

- A finished step of tool calls without an error is what a running turn, a rejected one, a canceled one and a killed one all leave behind. So each fact is stored where it happens, and a missing field means "not known" and changes nothing: sessions stored before this behave as before.
- `ended` on the assistant message: "reject" from the processor and from a deferred call rejected after an unpause, "cancel" from the end of a canceled run whose last step has no error. On the message it survives forks and compactions.
- `ended: "cancel"` needs proof that somebody wanted the turn to end. A shutdown, a tab restart that ends the process and a moved session have the cause `dispose`; a pause interrupts nothing. The interrupts of the TUI, `opencode run` and an ACP client count, and the TUI's revert. An API abort counts only with `endsTurn=true`, as a forced restart and the stuck-session recovery use the same route to go on with the turn. The exact-abort route refuses unknown fields on older engines, so it never marks. An ESC that Vibeterm types into a pane cannot be told from a person's; a wrong mark there costs only the automatic "Continue".
- A cancel during a step leaves an error in place of `ended`. Since 2026-12-29 `error.data.endsTurn` says there that somebody asked for the turn to end, for an interrupt in the TUI and for an API abort with `endsTurn=true` alike. Before, an API stop in the middle of a step looked like the abort of a restart. Readers check both fields. The engine itself goes on as before: for it an error at the last step is enough.
- The marks of a canceled run are written before it waits for its snapshots, and only from what was stored when the cancel came: the session is free for a new turn from then on.
- A shutdown fails an open permission or question with the same error as a rejection. With the abort cause `dispose` nothing is written.
- `cutTurn` on the pause: `stoppedAt` is also set by a run that only found the pause, as `/compact` on a paused idle session does.
- Input that cannot move behind a summary, an approved action's outcome, still gets a continuation: nothing else would have it answered.
- Neither field is sent to the model, so no cached prefix changes.
- A canceled compaction stores `compaction_canceled: "end"` when a person ended the turn, and a continuation that nothing had read gets `compaction_ended`. An ended debt also cancels the older ones, and only a newer one can bring work back. An older build reads "end" on an automatic compaction as before: it brings the work back.
- ESC in a compaction is stored in two writes, first on the compaction and then on the step in front of its newest attempt, which can be that of a command. A run can begin in between, and a crash can lose the second one, so the loop reads that step as ended when the compaction says "end" (`withEndedSteps`). "end" wins over any other mark on the same compaction.
- An aborted step does not say whether a person ended the turn, so a compaction requested while it ran is marked at the end of the run too when `endsTurn` is set.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `b55280164c` | 2026-12-23 | `ended` and `cutTurn` | `Assistant` in `packages/schema/src/v1/session.ts`; `Info` in `packages/schema/src/session-pause-event.ts`; `hasOutstandingTurn`, `turnAt`, `stopForPause` in `packages/opencode/src/session/prompt.ts` |
| `86d9b45a15` | 2026-12-23 | An unpause's mark ends with a canceled run | `dropTakingUp` in `prompt.ts` |
| `4718fa03c9` | 2026-12-23 | A cancel marks only its own turn, before the snapshot wait; rejected work stays away after a canceled compaction | `tracked` in `prompt.ts`; `owedContinuation` in `compaction-continuation.ts` |
| `ecb22fd9d4` | 2026-12-23 | A prompt waiting for a killed automatic compaction, or held at the very end of a turn, is answered | `unreadAfter`, `unpause` in `prompt.ts` |
| `70dfbfce59` | 2026-12-23 | OpenAPI snapshot | `packages/sdk/openapi.json` |
| the commit that adds this row | 2026-12-29 | An abort error says that the turn was to end | `markCanceled` in `packages/opencode/src/session/abort.ts`; `AbortedError` in `packages/schema/src/v1/session.ts` |
| `1b9a01046c` | 2026-12-23 | A person's ESC around an automatic compaction ends its work too | `owedContinuation`, `canceledPart`, `waitForPrompt`, `pendingCompactions` in `compaction-continuation.ts`; `endsTurn` in `abort.ts` |
| `2dd2b0ff32` | 2026-12-23 | Ended work does not go on before its step says so | `withEndedSteps`, `canceledStamp`, `pendingCompactions` in `compaction-continuation.ts` |
| `c3263191c2` | 2026-12-23 | ESC in an ordinary step also ends older work that a plain cancel left waiting | the `onInterrupt` of `tracked` in `prompt.ts` |
| the merge that adds this row | 2026-12-30 | On top of the Stop series: all marks of a Stop in one write, a command's step counts as the ended one, and an ended continuation stays out of a kept tail | `storeCanceled`, `storedLinkedTurn` in `prompt.ts`; `withEndedSteps`, `withoutEnded` in `compaction-continuation.ts` |
| `c851e6adda` | 2026-12-30 | One request to go on behind a summary, not two | `unreadContinuations`, `replaced` in `compaction-continuation.ts`; `processCompaction` in `compaction.ts`; "canceled work whose step is too long to be kept ..." fails without it |
| `7e412ae63f` | 2026-12-30 | after the review: only a request for canceled work is replaced, so "Do not take that work up again" is not deleted unread | `unreadContinuations` in `compaction-continuation.ts`; "a /compact before any step has read that a person ended the work tells the summary so" fails without it |
| `86e2bcc94e` and the commit after it | 2026-12-30 | A Stop reaches a run that is not registered yet, also that of a /compact, a send-now or an approved action's outcome | `announced`, `starting` in `prompt.ts`; "Stop just before the run of ..." in `pause.test.ts` |
| `935e788443` | 2026-12-30 | A Stop just before a `!` command begins keeps it from running, and leaves a turn that rests in a pause alone | `announced` around `shell`, `shell` on `Starting` in `prompt.ts`; "Stop just before a shell command begins ..." in `pause.test.ts` |
| `10a5763477` | 2026-12-30 | A Stop reaches a /compact while its request is stored, and a send-now while it reads the history. The run stores the request itself, and marks one that a Stop overtook | `compact` (first the second argument of `loop`), `after` of `announced` in `prompt.ts`; "Stop while ..." in `pause.test.ts` |
| `9c3af47211` | 2026-12-30 | A Stop reaches a subagent whose engine was replaced, from the moment an unpause releases it; its parent gets no old answer as the result | `announce`, `reached` on `Starting`, `resumeOrphan` in `prompt.ts`; "... of a subagent an unpause takes up ..." in `pause.test.ts` |
| `30d820be62` | 2026-12-30 | `loop` runs the request before its own check of where the session is, so a /compact of a session on another machine still answers 409 | since the review the route checks that itself, before `compact`; "session actions return the typed transfer-home conflict ..." in `prompt-admission.test.ts` gets a 500 without it |
| `1785266d0a` | 2026-12-30 | A session shows as busy as soon as a /compact is asked for. ESC in the terminal sends a Stop only for a busy session, so one that came while the request was being stored did nothing | `compact` in `prompt.ts`; "Stop while a /compact is stored ..." in `pause.test.ts` |
| `0980d068c5` | 2026-12-30 | after the review: a program's abort of a resumed subagent tells the parent "Stopped before it was finished", and only a person's Stop, also by run name, tells it nothing; an unpause that fails leaves no start behind; a /compact has its own call, marks the request it stored itself, and one stopped before that stores nothing and leaves an undo open | `reached`, `orLeave`, `resumeOrphan` and `compact` in `prompt.ts`; `summarize` in `handlers/session.ts`; "... of a resumed subagent ...", "an unpause that fails ...", "a /compact that was stopped ..." in `pause.test.ts` and "a /compact that is stopped ..." in `httpapi-session.test.ts` |
| `eff5f39649` | 2026-12-30 | A /compact that is stopped while it reads the session, or while it waits for an undo at work, leaves the undo open. It made the undo permanent and then stored nothing | `settle` in `packages/opencode/src/session/revert.ts`; `summarize` in `handlers/session.ts`; "a /compact that is stopped while ..." in `httpapi-session.test.ts` |
| `0c819989c8`, `39fc408983` | 2026-12-30 | after the second review: an exact abort of a resumed subagent tells the parent too; a Stop while settling an undo waits for the database leaves the undo open; a run waits for an undo at work | `exactAbort` and `runLoop` in `prompt.ts`; `settle` in `revert.ts`; `over` in `file-work.ts`; "an exact abort before ...", "a Stop while a /compact waits ...", "... during an undo begins once the undo is over ..." in `pause.test.ts` |
| `4236562617` | 2026-12-30 | after the third review: a `!` command that is stopped while it waits for an undo leaves the undo open, and nothing of the command is stored | `persist` in `shellImpl` in `prompt.ts`; "... that is stopped while it waits for an undo leaves the undo open" in `pause.test.ts` |
| `c055da4fd0` | 2026-12-30 | A Stop or an abort of a session, also by run name, ends the subagents whose turn its unpause took up after a restart, and they tell it nothing | `resumed` and `withParent` on `Starting`, `stopResumed` in `prompt.ts`; "... of the parent ... ends the subagents that its unpause took up ..." in `pause.test.ts` |
| `f3dc06b502` | 2026-12-30 | after its review: the same for subagents that a prompt with `unpause` releases, or an unpause of a session without a pause of its own, while the Stop comes; and a report of a subagent that had just answered no longer starts the stopped parent again | `stopReleased`, `releaseAdmitted` and `resumeOrphan` in `prompt.ts`; "... ends the subagents that a prompt that unpauses it ...", "a Stop of the parent after a resumed subagent answered ..." in `pause.test.ts` |
| the commit that adds this row | 2026-12-30 | after the second review: an exact abort of the parent's turn, while an unpause still releases its subagents, leaves them running; since `c055da4fd0` it ended them without a word | `subagentsToo` on `Starting` in `prompt.ts`; "an exact abort of the parent's turn while ... releases subagents ..." in `pause.test.ts` |
| the commit that adds this row | 2026-12-31 | A person's ESC also ends a request to go on that a killed engine left unread, and one written while the ESC came is stored as ended at once instead of by a later write | `pendingContinuations` and `ended` of `settleContinuation` in `compaction-continuation.ts`; `storeCanceled` in `prompt.ts`; "a person's ESC between a summary and its request to go on ..." and "... before the first step after a killed engine ..." in `prompt.test.ts` |
| The follow-up to `362432aeb6` | 2026-12-31 | A shell command's record does not count as a model step that read a continuation. ESC can still end it, and a later compaction can still replace it. | `lastContinuationReader` in `compaction-continuation.ts`, using `MessageV2.isRecord` |

## Verification

- `935e788443` to `30d820be62`, on the desktop (2026-12-30): each part taken out by itself makes its own cases in `pause.test.ts` fail, and only those. On `80f69b6db5` 13 of 14 files around prompts, pauses, compaction, undo and the session HTTP API pass whole (`pause.test.ts` 278, `prompt.test.ts` 649, `parked-child-resubmission.test.ts` 255); the 14th, `prompt-admission.test.ts`, found what `30d820be62` fixes and passes with it.
- In a real terminal, from source in a scratch home, with Haiku through Meridian (2026-12-30): ESC 50 and 100 ms after a /compact and as soon as it shows as busy cancels it, and the next prompt is answered; before the busy status, an ESC within about 0.1 s of the /compact was lost. A `!` command stopped at once leaves no file. A /compact and a `!` command left alone work. Not tried there: ESC right after an unpause with subagents.
- `c055da4fd0`, on the desktop (2026-12-30): the 7 new cases fail without the change in `prompt.ts` and pass in 3 rounds with it; `pause.test.ts` 302, `parked-child-resubmission.test.ts` 255, `prompt.test.ts` 652, `httpapi-session.test.ts` 91 and `httpapi-exact-abort.test.ts` 7 pass whole.
- The same in a real terminal, from source against a scripted model server: two background subagents, /pause, the process killed and started again, /unpause. With the parent at work, two ESC end its turn and both subagents within 0.5 s, and it hears nothing of them; without the change both ran on for 40 s and reported to it. With the parent idle, `POST /session/{id}/abort?endsTurn=true` ends both, and ESC does nothing, as for background subagents without a restart.
- `endsTurn` on the error: `packages/opencode/test/server/session-abort.test.ts`, action "stop", passes on nas (2026-12-30). The SDK files were edited by hand in the generator's form.
- On m4max, on `ecb22fd9d4`: `prompt.test.ts` 249 pass; compaction and message-v2 127; pause and approved-action 99; pause-refusal and async-snapshot 14; processor-effect and live-events-processor 23; run-state and exact-owner-fence 47; ACP service-session and event 59; `run` queue and transport 46; httpapi-session and httpapi-exact-abort 84. `bun typecheck` clean in `packages/opencode`.
- Seven rules of `b55280164c`, and seven changes of the two fixes after it, were taken out one at a time; each made a test for it fail. No test covers the `dispose` guard or that `opencode run` and ACP send `endsTurn`.
- Older readers, run: the installed `1.19.6-vt-1066` opened a database with both fields, listed the messages, kept the session paused, held a prompt and answered it after the unpause. Vibeterm's `_lib/session-pause/record.ts` reads such a pause as paused.
- Manual surface: not yet tried in a real tab.
- On mini, nine test files around prompts, compaction, pause and the session HTTP API: `2dd2b0ff32` 633 pass, 2 skipped, 1 fail; `c3263191c2` 638 pass, 2 skipped. The failure is "model PATCH rejects an invalid model" (404 instead of 400), which passed in the later run; its cause is not known. Eight cases for `2dd2b0ff32` and two for `c3263191c2` fail with the source before them. The case with another mark behind "end" passes there too.
- After `1b9a01046c`, on m4max: `prompt`, `compaction` and `pause` 496 pass, 2 skipped; `httpapi-session` 78 pass at the package's 30 s limit. Three of its cases need over 5 s, on `87e4caa472` too. The new cases failed before the fix, and each rule that was taken out alone made one fail.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - built, one review; on 2026-12-29 `endsTurn` on the error, asked for by the Portal coordinator (`ses_d899fd6f5ffesJHXGcHPvgrW4G`).
- 2026-12-23 [`ses_d63614081ffe82fwaUbRl4Y8KI`](../sessions/2026-12-23-ended-compactions.md) - ESC around an automatic compaction; on 2026-12-30 [merged onto the Stop series](../sessions/2026-12-30-esc-compaction-merge.md).

## Current maintenance notes

- Portal's stop button and `vibeterm_abort_turn` send `endsTurn=true` when a person asked. An abort without it stays unmarked, and an automatic compaction it cancels brings the work back.
- After a cancel without `endsTurn`, a compaction that follows before any step has read the request to go on puts its own in that one's place (`c851e6adda`). One that a step has read can still be in the kept tail beside the new one.
- An OpenCode from before the ESC merge reads the `end` mark of a canceled compaction like the older marks and brings the work back. It matters only for a session that goes on on such a version after the ESC.
- Everything that starts a run stands in `starting` from the moment it is asked for until the run is over: prompts, unpauses, `!` commands, a /compact, a send-now, an approved action's outcome and resumed subagents. A new way to start one goes through `announced` or `announce`, or a Stop that comes early is lost. Two moments are left: before a prompt or an outcome is admitted, when a Stop has nothing to end yet, and while the route checks a /compact at a chosen message (`checkCut` reads the history), when only a Stop over the API can come, as the session shows as idle.
- A refused /compact publishes no status: plugins take the idle status behind a busy one for the end of a turn, and OMO's todo continuation would count down to go on. Only a request that fails later, while it is stored, still shows busy and then idle.
- A subagent that an earlier engine started has no job or call of its parent in the engine that resumes it. Its entry in `starting`, with `resumed`, stands for both: `stopResumed` ends it with the parent. It isn't in the list of background jobs, so `background_cancel` and the like don't find it. An exact abort of the parent leaves it running, as it leaves the parent's background jobs.
- ESC in the terminal sends a Stop only while the parent has a turn of its own running. With an idle parent it leaves background subagents alone, resumed or not. A Stop over the API ends them in both cases.
- Whoever releases subagents asks `stopReleased` before it lets them run: a Stop finds only those that are released by then.
- A Stop in the moment between the last look at `withParent` and the stored report still lets the report through. By reading, a background job has the same moment.
- Two gaps were looked at on 2026-12-31 and left: a /compact that waits behind a run a person stops by name is dropped with it and has to be typed again; and an ESC that comes after a program's abort has ended the last run finds nothing to end, also while that abort still stores its marks. While the run still saves its snapshots the ESC does count (tried).
- Known gaps: a process killed between a finished summary and its continuation still hides queued prompts. An approved action's outcome that arrives after a rejection still needs a continuation, as nothing else would have it answered; since 2026-12-26 (branch `answer-after-stop`, `answersOnly`) that one says not to take the ended work up again, unless canceled work is owed. If an engine is killed before it reads that text and the conversation is full again, the next one says "Continue if you have next steps" once more. Rejecting one tool while a pause deferred another in the same step leaves the deferred one to run with the next prompt.
