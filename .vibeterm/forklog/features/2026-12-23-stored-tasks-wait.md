# A stored command or /compact waits until a step answers it

## Identity

- Status: active (reverted by `3efec95ac5` on 2026-12-24, brought back by `b4a2565322` with the fixes `f5e38ee502`, `d0f1d55cf2` and `0af06812b1`)
- Integration branch: `dev-nowaker`
- Development branch(es): `stored-tasks-wait` (on `87e4caa472`)
- First local commit: `367590b02d`
- Current local commit(s): `367590b02d`, `507c2e3285`, `6e5bb4de70` up to `4aea99ab4d` (the reviewed tip, merged as `6a99d6de60`), `c0556719df` (Stop tests)
- Upstream base when introduced: upstream drops the same command (the loop's task picking is upstream's)

## Original request

Found by the linked-resubmission worker `ses_d695bbd88ffeBBmTT52yFUvglR`: a test on `5b04f34737` showed that a slash command that runs as a subtask, stored during a step before a /compact, never runs. Its caller gets the turn's answer instead. The forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` made it a P1 of its own, on a branch from its stack's tip `87e4caa472`.

## Release note

- A slash command typed while a step runs, next to a /compact, is no longer lost: commands and /compacts run in the order they were typed, each once.

## Rule

- A stored task waits until a step answers its own message. A subtask command is answered by the step that ran it; `handleSubtask` stores that step under the command (`task.messageID`), no longer under the newest user message. A compaction is answered by a summary of it with a `finish`. A summary that failed for good gets its `finish` when the turn goes on without it. One a shutdown, a cancel or a killed engine cut off has none, so its request is taken up again, as is one that failed at rest.
- Only tasks stored after the newest finished step that answers no task count, so nothing from before the running turn starts. A summary or a subtask's step does not move that bound.
- Waiting tasks run oldest first (`tasks.shift()`), so a command typed before a /compact runs before it, and a summary never hides a command that still waits.
- A person's /compact stored directly before the automatic compaction a step asked for (no command, no step and no finished summary between them; a plain prompt, a cancelled request or a cut-off attempt do not part them) is served by the automatic one, which runs, since it carries the turn's continuation or a refused prompt. Once that summary finished, the served request is dropped from the history the loop and the model read, as a settled one is (`withoutSettledCompactions`), so it is never read as an unanswered "What did we do so far?". If the automatic one's summary fails for good, the person's request runs on its own. Every other pair runs both, oldest first: a summary too many in a rare case rather than a request lost.
- A compaction summarizes, and keeps a tail of, only what was stored before its request. A command stored behind the request, and what it did if it ran first, stays in the history as it is: the history is cut at the request. A tail that started behind the request made the reader pass it and bring the whole session back.
- A cancelled request serves nothing and parts nothing: a /compact typed after an ESC during a summary runs.
- A cancelled compaction keeps its stamp, and the stamp keeps it out.
- A subtask command's step is known by its parts: the loop stores it with the `task` call as its one tool part and no `step-start`, which a model step writes before any call. While the message it answers is in the history, that has to be a command. A model step can be stored under a command as well: after a park, unpause pins the run to the parked prompt, a command stored behind it runs first and is then the newest input the run sees. Taken for the command's own, that step left the parked prompt unread, and a summary had it asked twice. A step without parts under a command is the command's only if it is the first one there (killed before its tool part was stored). A summary that keeps no tail cuts the history at its /compact, so a command stored before it goes while its step, stored later, stays; known only by its command, that step became the bound and hid every command stored before it.
- `latestWork` is the turn's own newest step: it leaves out a step that answers a subtask command, as it leaves out a failed summary. The profile, format and system text after a summary, and the step a failed overflow compaction answers with its error, come from the turn's own newest step, not from the subtask's.
- `newestStep` counts a command's step too. Whether a person ended the turn, and whether the session stopped at a tool call, is read from it and stored on it, because the turn stops there while a command runs.
- A turn a person ended at one of its own steps stays ended when a command that waited runs before a later compaction. Its summary goes without a continuation, and the model answers the command's result behind it. That includes a turn an ESC cut off during a step, which has an aborted error in place of the mark.

## Tasks an older engine dropped

- Until this change the newest waiting task ran first, and its finished step or summary hid every task stored before it. Such a task can still look like one that waits. Decided by the forks coordinator on 2026-12-24: it must not suddenly run.
- A task is lost if a task stored after it has a final outcome while it has none (`MessageV2.lostTasks`). Final means finished or failed for good; a summary that will be tried again is not. This engine runs the oldest first, so it cannot create that state. The one exception, a person's /compact whose automatic one directly behind it failed for good, still runs. Only a task that would run now is looked at.
- A command with a sign that an older engine started it may have run and does not run again: a `task` step without a `step-start` that names the same prompt, description and agent, stored after it under a message that is no command. If that message is gone from the history, the step only counts for a command that is lost anyway, since a command a summary cut away leaves such a step too.
- Everything stored before such a step, while its message is still there, is lost with the command: once settled, the step is the newest finished one and hides what is older. `settleLost` therefore settles these steps last, after every pass has found its tasks. An engine killed in the same command more than once left several, and all are settled.
- `settleLost` stores the outcome under the task and dates it to the task: a failed `task` call that says "Never run" or "may have run" for a command, a summary that failed for good for a /compact. The history is read again under the write lock, so a second process or a second start finds nothing.
- The person gets one ignored notice (`metadata.lost_tasks`) that names each command. The model never sees it and it starts no turn. A lost /compact is named only when no later summary covers it, a lost automatic one never.
- Limit: only tasks in the visible history are found. One a summary has cut away stays unrun, as before.
- Limit: a command whose admission takes so long that a task sent later is stored and finished first counts as lost. The notice tells the person.

## Restart, ESC, revert and fork

- Restart: a subtask command whose step a killed engine left running may have done its work, so it never runs again. The next run settles its task call as interrupted (`MessageV2.INTERRUPTED_CALL`, "It may have run: check before repeating it.") and finishes its step with `tool-calls`. The model reads that in the turn that goes on, and that run's caller gets its answer.
- ESC: a command that had not started yet does what a prompt queued beside it does. Neither runs, both callers get the stopped run's result, and the next run runs the command once and reads the prompt.
- ESC while a command runs: its step gets `ended: "cancel"`, as the newest step. The next prompt is answered at once, also on another model or with `turn_end`, and a later compaction does not bring the stopped turn back.
- Revert removes a command together with its step.
- Fork: a copy that kept a command but not its step has it waiting only if it is newer than the copy's newest finished step, as before, and only a prompt starts that run.

## The order the model reads

- After a finished compaction: its request, the summary, the kept tail, then everything stored after the request, also what is older than the summary (`orderCompacted`). The summary of an older request stands right behind that request, and is left out when the request is not kept: the newest one covers it. Read last, it would take back what came since (`d0f1d55cf2`, found by the review of `f5e38ee502`).
- An older request that is kept, and its summary, are not sent to the model (`withoutReplacedCompactions`, `0af06812b1`): only the loop needs them, to know that nothing waits.
- Limit, only for histories an older engine stored: it could write a third summary from the first instead of the second when three kept tails overlap. The second summary is then the only place that holds what lies between the first two tails, and the model no longer gets it. The rows stay stored.
- The newest summary is told by its time (`MessageV2.newestSummary`), never by its position: the next compaction, a cancelled compaction's debts and the size since the last summary all use it.
- In a session that already has something stored between a request and its summary, the first request on this version is ordered anew, so its cached prefix is written once more.

## Why it was reverted

- When a command runs ahead of a waiting compaction, its result is stored between the compaction's request and its summary. `orderCompacted` in `packages/opencode/src/session/message-v2.ts` puts everything between those two before the summary and the kept tail after it, so a command kept in the tail stands behind its own result and looks undone. The model can run it a second time, and a new prompt can end up before the old command.
- Seen in the real-tab trial of `e1a8480d1c` on m4max (`1.19.6-vt-1387-f5019b302d`, installed there from 17:28Z to 17:44Z on 2026-12-24): the model started a finished `/one` again, and did not answer the prompt sent after an ESC.
- The tests checked what is stored and what runs, not the order in which the model gets to read it. The ones added with `f5e38ee502` read the requests sent after the summary: "the model reads a command before its result" (a /compact and an automatic compaction, each with the command summarized and kept) and "is what the model reads last" in `test/session/prompt.test.ts`, and "comes behind both" in `test/session/message-v2.test.ts`; all fail on `e1a8480d1c`. For two compactions waiting together: "a newer compaction next to an older one" there, "builds on the newest summary" in `compaction.test.ts`, "counts what came since the newest summary" in `summary-request.test.ts`, and "behind a waiting automatic compaction" in `prompt.test.ts`.

## Known limits

- A task stored after a step read its history but before that step was created is older than the step, so the bound drops it. Bounding by the message that step answered would let a task a killed run stored in that window start again, so it stays a limit. A command gets its time before the plugin hooks and the write, which widens the window, and nobody is told. The least that would help: when a run ends with a command it never read, say so with the notice a dropped task gets.
- A model step passes for a subtask's once the prompt it answers is cut away, or when it is stored under a command, if its one tool call is `task` and its `step-start` is gone: opencode-tools' session cleaner deletes step markers unless `keepStepMarkers` is set, and the part-delete HTTP route can. A command or /compact stored between the finished step before it and it would then run, and `latestWork` picks the step before it.
- A subtask's step killed before its tool part was stored has no parts to tell it by. The next run settles it with `tool-calls`; once a summary then cuts its command away it counts as a step of the turn, and hides a command stored before it.
- A message with several subtask parts runs only the first: one step answers the whole message. The base did the same, and a slash command stores one part. P3.
- Every caller of one run still gets that run's final answer, not its own command's step. That answer is newer than its own command's step.
- If a command waits behind a prompt refused as too large, that prompt's caller gets the command's answer, not the error: the error is stored under the prompt and published, and the run goes on to answer the command. For a subagent the parent then sees an answer although its task was refused; it takes a command typed in the child at that moment.

- A prompt for another model sent right after an ESC, while the subagent is still stopping, can meet a step without the mark and wait behind the stopped work. The base has the same gap. `settleInterrupted` writes back the copy of the step it read earlier, so it could also erase an `ended` mark stored in between: it should read the step again under the lock and skip a finished one.
- With two waiting tasks and a session model that no longer exists, the error is stored under the newer one, and the older is then settled as dropped by an older engine. It did not run and the person is told, but the reason is wrong.
- A dropped command that an ordinary finished step already hides stays unrun without a notice, on purpose: a command an older engine finished can look the same.
- When `esc-compaction` lands, combine the conditions as `(stopped || owed?.ended === true)`, keep `newestStep` in `storeCanceled`, and take that branch's `pendingCompactions(history, canceled)`. `linked-resubmission-next` changes the same compaction block and needs its own check against `stopped`.

- Older than this branch, not fixed here: a summary the provider ended without a finish reason is stored with `finish: "unknown"`, which the loop never takes for an ended turn. After a /compact at a chosen message that request stays the newest input, so the loop asks the model for one more step. The same happens on `b92c0e8e01` without this branch, also in plain turns. No real case seen: of 491 summaries of the 14 days to 2026-12-24 on mini that ended without an error (Anthropic and OpenAI providers), all have `finish: "stop"`. P3.

## Verification

- An independent review rejected `20446c07c9` with three blockers and accepted `4aea99ab4d`, its merge onto `c03214b76b` and the Stop tests, from reading alone.
- `test/session/pause.test.ts`: a Stop during a command that runs before the prompt a lifted park brings back, one before the run begins with the command finished, and one with a command waiting.
- "a /compact that cuts the history at the command after an ESC while a command ran starts no step" only guards: with a summary that ends properly it also passes on `20446c07c9`, so it proves nothing about the ESC fix. Its "fails" variant does. No other test of this branch depends on how its summary ends: all give the same result and the same failure text either way, on this source and on the old ones their fixes are proven against.
- For `git bisect`: `test/session/prompt.test.ts` does not parse from `20d26d4675` to `79a3f98584`, because a test helper took a name that was in use. `82e52edfc8` fixes it. The source parses in every commit, so skip those four.
- Tasks an older engine dropped, in `test/session/prompt.test.ts`: two commands where the newer one ran, one before and one behind a /compact whose summary finished or failed for good, one killed in the middle, a command or a /compact dropped before the one it was killed in, a dropped /compact, and a run that still sees the command waiting. `test/session/message-v2.test.ts` ("lost tasks") also covers what this engine is still going to run.
- Added after the review of `20446c07c9` in `test/session/prompt.test.ts`: a /compact and an automatic compaction with commands behind the request and a history larger than the kept tail, ESC while a command runs (another model, `turn_end`, then a compaction, a failing /compact and one with a chosen cut), and a prompt parked for want of an account with a command stored behind it. `test/session/message-v2.test.ts` covers which steps under a command are its own.
- `test/session/prompt.test.ts`: both orders of a command and a /compact, a failing summary, two commands, a command during a step that fills the context (order and profile after the summary), one refused as too large, a subtask a killed engine left running, ESC before a stored command started, a /compact whose summary a shutdown cut off, a /compact during a step that fills the context, with and without a command, a /compact typed after an ESC during an automatic or a manual summary, a /compact typed behind a waiting automatic compaction while a command runs, and a served /compact after a restart. `test/session/message-v2.test.ts` covers the grouping rule itself. "a prompt sent after a manual compaction failed is answered when compacting fails again" covers a /compact that failed at rest.
