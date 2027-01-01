---
ai_authors:
  - session: ses_d32f1eb2dffe8Li16Cu7cvAvKE
    model: openai/gpt-6.2-sol
    variant: medium
    agent: Hephaestus - Deep Agent
    machine: desktop
    tool: opencode (Vibeterm)
    role: linked undo verification and text
    date: 2026-12-31
---

# A parked child's input is resubmitted on another route, in the same session

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `linked-resubmission`
- First local commit: `f592c83d07`
- Current local commit(s): `f592c83d07` through the branch tip; the stable seams are in Changes below
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

As relayed to the engine worker by the coordinator `ses_d696b412cffeV0bHMa497ubl9G`:

> allow to resubmit existing session using a different provider/model choice. resubmit doesn't cause a fork.

## Goals

- A child parked on a refused route can have its exact input sent again on another agent, model or variant, in the same session, to the same waiting parent call. No fork, no second child.
- The resubmitted message is linked to its original (`resubmittedFrom`), and the linked turn keeps its chosen route through compactions and through the machine input it reads once its handoff is closed.
- The input is sent at most once. When the engine cannot prove a step never ran, the child stops in a recovery pause and the parent is told to relaunch instead of being sent the input again.
- Prompts that arrive during a linked turn are neither lost nor answered twice. While its handoff is open the turn reads only its own input, and everything else waits for it to end. Once a compaction, or a later step that was parked and unpaused, has closed the handoff, it also reads plain deliveries, while a person's prompt or a delivery that chose another profile still gets its own turn afterwards.

## Non-goals

- New automatic routing policy: the parent or person chooses the route.
- A resubmission of a session that is not a waiting child.

## Rationale and constraints

- The claim of a resubmission and its dispatch are separate durable steps (a receipt in `session.metadata`), fenced by the session's exact owner, so a crash, a takeover or a lost wake can be recovered without a duplicate send.
- The receipt binds a digest of the source text at park time. An edited source makes the input unsendable as admitted; the child then ends for a relaunch.
- OMO matches some error texts exactly to tell a user's stop from a failure (its `prompt-message-state.ts`); the places are marked in the source.
- Optional message fields are left out when unset, never written as `undefined`: the store refuses that and the turn dies.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `f592c83d07`, `d67aaf0da5`, `c38a29a66f` | 2026-12-21 | A resubmitted user message links to its original, kept through forks | `resubmittedFrom` in `packages/schema/src/v1/session.ts` |
| `e9ca9a5708`, `3f82379865` | 2026-12-21 | The parked child is resubmitted through its waiter; owner-only exact-resubmit route | `resubmitParkedChild` in `packages/opencode/src/session/prompt.ts` |
| `eba522e805` to `fd8fa4d957` | 2026-12-21 to 22 | Receipts, recovery pauses and their reconciliation after crashes, takeovers and refusals | `packages/opencode/src/session/parked-child-recovery.ts` |
| `603c34fcee` to `faf09f7a29` | 2026-12-22 | A linked turn keeps its route through compactions and the machine input it reads | `projectTurnHistory`, `choseProfile` in `prompt.ts` |
| `fea590b2b1` | 2026-12-22 | A final recovery pause answers every prompt it would strand | `answerStranded` in `prompt.ts` |
| `5502c974b0` | 2026-12-22 | A user message admitted with `noReply` is marked | `noReply` on `SessionV1.User` |
| `466a092921` | 2026-12-21 | The TUI shows a resubmission as a footer at its own place | `packages/tui` session route |
| `109c814b5c` | 2026-12-22 | A message whose sender chose another profile is marked at admission | `profileChosen` on `SessionV1.User`; `namesOtherProfile` in `prompt.ts` |
| `a50405fa9f` | 2026-12-23 | A linked input's replies and stranded prompts are found when its history is dated ahead of the clock | `admittedAt` on the receipt; `storedFrom`, `storedSince` in `parked-child-recovery.ts` |
| `885e4cb50f` | 2026-12-23 | A recovery answers stranded prompts from the history it already read | `AnswerStranded` in `parked-child-recovery.ts` |
| `1275f4946f` | 2026-12-23 | An approved action's result under a final recovery pause is kept and answered at once | `settleApprovedAction` in `prompt.ts` |
| `ee18567b01` | 2026-12-23 | An edited input that meets a busy refusal reconcile stops the child for a relaunch | `finalPause`, `NOT_RESENDABLE` in `parked-child-recovery.ts` |
| `23f6d4e994` | 2026-12-24 | A linked turn that ended stays ended behind a summary that kept no tail | `linkedTurn` in `prompt.ts` |
| `5ca04c1768` | 2026-12-24 | A child parked for an empty loaner tier can be resubmitted too | `isPark` in `packages/opencode/src/session/pause.ts` |
| `034f0c52ea` | 2026-12-25 | A caller whose input a linked turn's compaction moved gets the answer of the run that reads it | `onMoved` in `compaction-continuation.ts`, `wasRead` in `prompt.ts` |
| `ce42ecbb65` | 2026-12-25 | A resubmission behind a history dated ahead of this machine's clock is refused | `admit` in `parked-child-resubmission.ts` |
| `98473782b6` | 2026-12-25 | A step is always stored behind the history, also when the clock was set back, in ordinary turns too. Replaces `51ce85897c` and `53373f7811` | `timeAfter` in `message-v2.ts`, `nextTime` in `runLoop` |
| `94438a6ced` | 2026-12-25 | So is what a compaction stores: its request, summary, continuation and the prompts stored again | `nextTime` in `message-v2.ts` |
| `676771c348` | 2026-12-25 | So are the engine's notices (pause, unpause, dropped commands) | `createUserMessage`, `settleLost` in `prompt.ts` |
| `a787c36620` | 2026-12-25 | A prompt on another route lifts any pause that names the refused one, as before `8849346211`; a pause over a linked input still holds it | `liftedByRoute` in `prompt.ts` |
| `2c290da2ed` | 2026-12-25 | A Stop covers the rows its run had seen when it came, also with the clock set back | `canceledUntil` in `abort.ts` |
| `cefccca4c7` | 2026-12-25 | A command or /compact stored during a linked turn's last step runs once the parent has its answer | the end of `runLoop` in `prompt.ts` |
| `eb07e1eb85` | 2026-12-25 | `ps` runs when an owner is first named, not at every start | `ownStart` in `parked-child-recovery.ts` |
| `67cf70592f` | 2026-12-28 | Applying a revert looks for linked rows through the session's receipts, not in every message of the session | `cleanup` in `revert.ts` |
| `7ea720d5fa` | 2026-12-28 | A linked input's first step goes on in a new step when its stream breaks or stands still after a tool ran | `goesOnAfterTool` in `processor.ts` |
| `2c16dc3c61` | 2026-12-28 | A resubmission reads the child's history before it takes the write lock | `admit` in `parked-child-resubmission.ts` |
| branch `owner-alive-by-boot` | 2026-12-28 | Setting the clock on Linux does not make a living engine's receipt or pause look left behind | `ownerGone`, `localOwner` in `parked-child-recovery.ts`; `waiter.boot` in `packages/schema/src/session-pause-event.ts` |
| merge with `1f695e3f1f` and `da2ba34d49` | 2026-12-29 | A held prompt waits for an open receipt; moved prompts, the early switch and the runner of a pause follow the rules of a linked input | `awaitsReceipt`, `clearPromptPause`, `retryMoved`, `runnerJudge` in `prompt.ts`; `pauseEngineGone` in `parked-child-recovery.ts` |
| the commit that adds this row | 2026-12-30 | An engine without `VIBETERM_MACHINE_ID` asks the process of a pause's engine on the same host. It took one that lived there for one of another machine, and an unpause resumed its subagent's turn a second time | `pauseEngineGone`, `processGone` in `parked-child-recovery.ts` |
| `a1f95d4c2c`, taken over here | 2026-12-29 | A child can be resubmitted as soon as its pause is stored. The engine knew of the wait only 10 to 30 ms after everyone could read the pause, and answered `stale` until then | `waitForUnpause` in `prompt.ts` |
| the commit that adds this row | 2026-12-30 | An input accepted or released before the run had stopped for its pause is sent. The run looked for it only after a wait: an unpause in that gap ended it with "delivery is unconfirmed", and with the row above so did a resubmission while a new run took the pause over | `waitForUnpause` in `prompt.ts` |

## Verification

- The run of a child is held where it stops for its pause, before and after that is stored, while a resubmission, an unpause or a Stop comes in: the input goes out exactly once, after a Stop not at all (`holdAtPause` in `parked-child-resubmission.test.ts`, 2026-12-30). On hania-arch the older test of a refusal under a user's pause was red in 13 of 13 runs before `a1f95d4c2c` and green in 20 of 20 with it.
- A linked input ChatGPT's safety filter refuses (`cyber_policy`), as `error` and as `response.failed`, on its first request, on the one its tool ran in and on the one after it: the refused request goes out once, the receipt settles and the waiter gets the error (`parked-child-resubmission.test.ts`, 2026-12-30). Without the filter rule the four cases with a tool send it again; the first request is sent once whatever the error.
- At `ee18567b01` on mini (heavy-run `hrd_mxzobzmz279c60ce12`): typechecks of opencode, schema and sdk/js clean; `parked-child-resubmission` 107, `pause` 86, `prompt` 151, `compaction` 72, `approved-action` 10, `noreply-mark` 2, all passing. The new tests of each fix failed on the source before it.
- The three "cancelled" recovery cases passed in 25 of 25 repeated runs at `4f4a519752`.
- After the merge with the landing stack `55a4fbb9b1`: see that merge commit's report. Typechecks of the opencode and TUI packages on the pushed tip, on hania-arch: pending.
- Linked-row undo and redo in a real Linux TUI (2026-12-31): a scripted subagent resubmitted on another model and edited `tracked.txt`. Undo with files restored `original` at the linked row's cutoff; redo restored `changed` and the linked footer. Message-only undo and redo left `changed` on disk. The original prompt and the typed draft stayed visible in both trials.
- Follow-up in the same rig: after two file undos, the earlier build cleared an edited draft and left `tracked.txt` at `original` after two rapid redos. With the fixes, the draft stayed and the file returned to `changed`.
- After putting undo, redo and Apply Revert on one per-session queue, the rapid-redo trial again restored `changed` and the linked footer without dropping the edited draft.

## Timeline

- 2026-12-21 `ses_d696b412cffeV0bHMa497ubl9G` - coordinator; initial build and most review rounds. Evidence: the commits above.
- 2026-12-22 `ses_d695bbd88ffeBBmTT52yFUvglR` - engine worker for the later review rounds.
- 2026-12-22 `ses_d63b75b4fffe55RYk6tGVpL6ds` - one test typecheck fix, cherry-picked.

## Current maintenance notes

- Known limit: a profile applied only through the `chat.message` hook (a ticketed Vibeterm override) gets no `profileChosen` mark, so after a compaction its prompt can still be read as plain.
- The engine named in a receipt (`waiterOwner`) or in a pause (`waiter`) is gone when its process number is free, or when the number has gone to a process that started at another time. On Linux the start is `boot`: the boot's ID and the clock ticks since that boot, from `Engine.bootOf`. `ps` counts there from a boot time that moves when the clock is set, so after a step of more than ten seconds the recovery took over the receipt of a living engine. macOS stores the wall time of the start and `ps` subtracts it from the clock, so a step cancels out; checked in Apple's sources, not by setting a clock. `startedAt` is still written, for Vibeterm and older builds. That the recovery leaves the receipt of a living engine alone after a clock step is covered by "recovery leaves a receipt whose owner still runs on this machine alone" in `parked-child-resubmission.test.ts`: it stores a start ten minutes off, then asks the recovery at an engine start and `exact-recover`.
- Known limit: a prompt sent to a child in the 10 to 30 ms after an unpause of its recovery pause is stored gets the error "Parked child handoff delivery is unconfirmed". It is stored, and answered after the released input all the same.
- Known limit: on Linux an owner without `boot` whose number is in use may live, and nothing takes over its receipt until that process ends. Every start of a run in the child, every start of an engine and `exact-recover` ask again; until then a prompt to the child fails with "Parked child handoff delivery is unconfirmed". A Stop does not settle it, and an unpause only does when the pause proves that the input was never sent. The way out is to relaunch the subagent; nothing is sent twice. Only builds from `3f6d5ed283` up to this change write such a receipt, or an engine that cannot read `/proc`, and only once somebody can resubmit, which comes with the OMO half. So this change has to be installed before the OMO half goes out.
- A build without `boot` reads such a receipt or pause and ignores the field. When it rewrites a pause that names another engine (to hold a prompt, say) it drops the field, and that owner then may live. It still judges by `startedAt` itself.
- A pause names two engines with the same record: the one that waits in it (`waiter`) and the one that runs the step it waits for (`runner`). `pauseEngineGone` judges both, by the boot on Linux. It differs from `ownerGone`, which receipts go by, in two points: an engine that had this process's number is gone, and one of another machine is gone once this machine is the recorded home. Two machine IDs say which machine it is; when either side has none, the hostname does. A receipt with a machine ID is never judged by the hostname, so an engine without an ID takes none over. `runnerJudge` asks before the release, because a guarded release records this machine as the home itself.
- A prompt that a pause held in an idle subagent is started by the unpause (`finishRelease`), unless a receipt of that subagent is still open or a recovery pause came of it. A run would die on either.
- `noReply` is true for a note and false for a prompt that asked for a turn; a row from before the mark has neither. Code that looks for a note tests for true.
- A linked turn does not leave its route early (`mayLeaveEarly`), and a handoff takes part in no automatic switch, so a refused handoff is never sent again to have its refusal proven.
- Known limit: a delivery that names the model the session already has is read like a plain one. Vibeterm's control channel fills a plain delivery's agent and model from the session, so admission cannot tell the two apart.
- Rows stored before `profileChosen` existed use the older comparison with the newest input that wrote the session row.
- Known limit: a final recovery pause looks for prompts without a reply from an hour before the linked input's admission. If the clock jumped by more than an hour between an old prompt and its reply, the prompt can fall inside that window and its reply outside it, and the prompt then gets a wrong error reply.
- Known limit: when a final recovery pause replaces a pause the child inherited, the child's own subagents that inherited the same pause stay paused. Each can still be unpaused directly.
- A subagent that gets a recovery pause while its own subagents are being released does not hand it to them: they are released as asked (`releaseInherited`). It is about the input of its own session. Handed on, it lost its `recovery` and evidence, read as final, and every unpause of those subagents was refused.
- Known limit: a slash command that runs as a subtask, stored while a resubmitted child's turn is running, breaks that turn. Checked with a scratch test on the merge with stored-tasks-wait (`0624434b97`), where the subtask itself failed at the subagent depth limit because the child already is a subagent: the command runs once, its step stored under the command, "Summarize the task tool output above" is stored after it, no further step runs, and the parent's waiter gets the subtask's step as the child's answer. Only read, not checked: the parent's built-in task tool then gets "completed" with empty text, or the subtask's error if it failed, and OMO can return interim text from an earlier step as the answer. By reading, the cause is linkedTurn taking the subtask's step for the command's own answer. Fixing it is the first follow-up after this feature lands.
- Admission skips over an earlier input of the child whose turn is over (`MessageV2.endedInputs`): its newest reply is a finished step with nothing outstanding, a cancel or a final error, it is a subtask command whose own step settled (unless a model step stored under it since still asks for more), or a compaction request that a summary with a finish answered, a person cancelled or an automatic one served. A summary that failed without a finish leaves its request waiting. A parent whose task call is aborted cancels its child without endsTurn, so a cancelled earlier prompt is ordinary, not rare. An input whose newest reply a shutdown or a killed engine cut off, and one whose newest step asked for more, still compete.
- An earlier input with no reply of its own (a queued notice a later turn read, a note, a prompt read together with the refused one) does not compete when it was stored before the refused prompt: a turn's request leaves out only input stored after its newest prompt (`projectTurnHistory` keeps rows up to the exact input or before the cutoff, both after the turn's first input), so the refused request held it, and the linked step reads it again. The loop's own waiting work (a compaction request, a subtask command, a continuation) always competes, and so does input stored after the refused prompt. A prompt the park holds is refused through the pause's `held`.
- The receipt names the earlier inputs a final recovery pause must tell apart from those stored since (`earlierInputs`), since stored order would not do for a row dated by a clock that was set back, should a program write one straight into the database: those whose replies were all errors, and those with no reply. None of them is the run's result. Both lists hold plain message ids, which Vibeterm's message-id repair leaves alone. One no finished turn read (also in `unreadInputs`) gets the relaunch answer, since its sender may still wait; the others get none. A receipt names only what no earlier receipt of the journal names the same way. An older OpenCode that rewrites the journal drops the field.
- Known limit: a child resubmitted while its session tree is being moved to another machine can lose that work and need a relaunch; nothing is sent twice. Next follow-up after landing, OMO side included: refuse a resubmission while an ancestor of the child is paused, so a move cannot race it.
- Known limit: a child whose context is full when its next prompt arrives cannot be resubmitted if its provider refuses the first step. The child compacts first, that pass counts as the run's first step, and the park then carries no resubmission evidence, whether the summary was stored or refused. The resubmission is refused as `unsafe` and the child needs a relaunch; nothing is sent twice. A test whose name starts with "known limit" pins this. Follow-up next to the subtask one: count compaction passes apart, so that the first step is the first one that asked the model or ran a subtask, and let a continuation stored before the refused prompt compete only as any other earlier input does, since the refused request held it.
- Known limit: a continuation without a reply always competes, also when a later turn has read it. That fails on the safe side (a refusal), and none of the 1500 subagent sessions updated last on mini in the three days to 2026-12-23 had one, so the code leaves it.
- Known limit: a row that a program dates by a clock set back before `admittedAt`, after a linked retry's admission, counts as stored before it. During a park only a note could arrive that way, and the linked step reads it, so nothing is lost. What the engine stores comes behind the history (`arrivalTime`), and so do the prompts and notes Vibeterm writes straight into the database.
- Known limit: a /compact stored after a step read its history but before that step was created still ends the run after the step, as an ordinary turn's does.
- The first step of a linked input is sent once, under the handoff's claim. When its stream breaks or is given up after a tool ran, a new step sends the conversation with the tool's result, as after any other step, and the receipt stays claimed. It settles when the turn ends, or before that at a pause, a /compact or a refusal of a later step, which all prove that the first step ran. A Stop before either leaves the outcome-unknown recovery pause, also in the wait before the new step. A stream that breaks before any tool ran fails the step: nobody knows whether the model got the input.
- Applying a revert removes a linked input together with its original. The input is stored behind the original, so the reverted tail has it. Only a copy of the session could have it in front, and then a receipt names it. Nothing trims the receipts, and the engine's own fork, which gets none, refuses a session with such a row (`Cannot fork message`), so no row can be left behind without its original. Vibeterm's fork checks only that the original is there, not that it stands in front; that is a follow-up in opencode-tools. No case of one in front is known.
- Undoing the footer-only resubmission uses its own message ID as the cutoff, even though it has no parts. With files enabled, it uses the same snapshot and refusal rules as any other undo and takes back only changes at or after that cutoff; redo restores them. The original prompt stays visible, so undo and redo of the linked row do not replace the TUI's draft or attachments. Undo of an ordinary prompt still puts that prompt into the composer.
- Undo, redo, menu and timeline reverts, exact step reverts, and Apply Revert run in one queue per session. Each waits for the preceding request before it chooses a cut and uses the stored file snapshot. The TUI changes the composer only when it applies the server's answer or the same cut is already visible; a stale or wrong-session answer never changes the draft. Edits and attachments made while waiting stay. Redo removes only an unchanged prompt that this TUI recorded restoring, never matching text typed in a fresh tab. Redo waits for history to load, follows transcript order, and reports hidden history or a missing reverted message instead of restoring everything.
- A confirmed Apply Revert hands the composer text back to the person before queued Redo runs. The TUI waits up to two minutes per request, not per action. If a request does not answer in time, it immediately says the result is unknown, drops waiting steps for that session, and rereads the engine instead of cancelling the outstanding request. A press during that read says it is still reading; only a fresh press after recovery starts another operation. Late replies cannot change the draft or roll back the view. Queued Undo checks that the running turn still matches the one at the key press; the ordinary abort request does not carry a turn ID. Undo uses the same [hidden-history target rules as Saturday's build](./2026-10-06-tui-history-crop.md), including when there is no open cut.
- Leaving a view during Undo's own abort drops that Undo; a revert already sent can finish in its original session, and an Undo already waiting in that session's queue can still run there if its turn check passes, without touching another view's composer.
- A history dated ahead of this machine's clock refuses the resubmission as `unsafe`, until the clock has caught up. The turn itself would end: every row a run stores is dated by the clock or just after the newest row of the session, whichever is later, so a finished step never sorts before what it answered. So does input the engine admits meanwhile ([its own record](./2026-12-28-answers-ahead-of-clock.md)). Vibeterm puts the prompts and notes it writes straight into the database behind the newest row as well (in opencode-tools `_lib/session-message/insert-user.ts`, `_lib/session-inject/index.ts`, `_lib/worktree-lifecycle/prepare.ts`). Only markers with `ignored`, which nobody waits on, or rows of a program that does not follow the rule can still sort before the linked input. So the refusal is a precaution. It costs a relaunch or a wait, and nothing is sent.
- Follow-up: loosen that refusal. Test it with a prompt from Vibeterm's `insertUserMessage` that arrives during the linked turn of a child whose history is ahead of the clock.
- That rule is for all turns. Without it an ordinary turn whose clock was set back between two steps sent and paid for its prompt again after every answer until the clock had caught up, and one that had to compact stored one request after the other. A stored row's time never changes: session sync tells a copy that follows from one that diverged by it, and would refuse a transfer. A Stop goes by the clock and by the newest row its run had seen, or this engine had stored, when it came ([its own record](./2026-12-28-answers-ahead-of-clock.md)).
- A command or /compact stored during a linked turn's last step runs in a run of its own as soon as the parent has the linked answer, and a command's caller gets that run's answer. After a Stop nothing goes on: a Stop during the step leaves the outcome-unknown recovery pause, so the child is relaunched and its commands never run. After a rejected tool they wait for the next run, unless a caller waits for one, as in an ordinary turn.
- Known limit: a compaction the linked turn's last step asked for itself waits for the session's next run. Nobody asked for it, and it would run on the session's own route, which may be the one that refused. A /compact stored directly before it is served by it and waits as well.
- Untested: when a person's prompt brings a linked turn back and the person presses ESC exactly between two of its steps, the stopped step carries only `ended: "cancel"` and no error; the prompt then stops too instead of starting its own run. No test can place the ESC there deterministically, so this check has no failing test of its own.
- Input that arrives while the clock is set back is stored behind the history since the merge with `answers-ahead-of-clock` (`ef2c508be2`), in linked turns too: a person's prompt waits for the linked turn and gets its own answer. The replies a final recovery pause stores, for stranded prompts and an approved action's result, are dated behind the history as well.
- Both park codes count: `no_routable_account` and `loaner_tier_unavailable` (`SessionPause.isPark`). Either refusal proves the step was never sent. A loaner tier cannot be the chosen route of a resubmission. `routeURLs` in `packages/opencode/src/provider/meridian-endpoints.ts` gives a tier no `availability` URL, `supportedAgent` in `resubmitParkedChild` (`prompt.ts`) asks for one and returns no agent, and `admit` in `parked-child-resubmission.ts` then refuses with `unsupported-route`. Only read, no test covers it.
- A person's pause takes over one a program set, but never a recovery pause: that one alone says whether the linked input may be sent. A park a person took over holds every route, so a resubmission is refused until that pause ends.
- The compaction block against `stopped`, checked by reading: when a person ended the turn, `linkedTurn` finds none for the request, so the summary runs on the session's own route and has no linked continuation. It can only be otherwise when a command ran inside the linked turn, which is the known limit above.
- The history the model reads keeps the newest compaction's request and summary first and everything else in time order. `linkedTurn` therefore finds the step before a request by time, and reads it from the session when no tail kept it.
- Known limit: the tail a compaction keeps is measured on stored messages, and a resubmitted one is stored without text. When the original does not fit the tail but the resubmitted message does, the model still gets the whole text after the summary, on top of the tail's budget. Nothing is lost; a very large input makes the linked turn compact more often.
- `packages/opencode/src/session/sender.ts` (from `dev-nowaker`) has no test file of its own.
- Who hears which answer when a linked run ends goes by what it read. Input stored behind a boundary (a summary, or a cancelled compaction a prompt brings back) gets a new ID, and its caller only knows the old one, so the run follows the moves (`onMoved`) to the newest copy. The old ID stays claimed until the run is over, or an unqueue could take it for waiting.
- Checked by reading: no compaction moves a resubmitted message. It is answered, or its handoff is still open, by the time one runs. Even if one did, `MachineProvenance.copy` would name the row's own earlier ID in `originalObjectId`, not the original prompt, which is what session sync relies on.
