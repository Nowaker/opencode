# Input nobody typed leaves an open undo open

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch: `undo-stays-open`, cut from `after-build-eight` at `9d5eb6ba8c`
- Builds on: `91953a8644` (a message with `noReply` leaves an undo open)
- Upstream: none, needs the user's word

## Release note

- A background command, a subagent or another session that reports while an undo is open no longer destroys the undone messages. The report waits below the revert card. After `/redo` it starts its turn; otherwise the model reads it with your next prompt.

## Original request

Assigned by the forks coordinator (`ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2026-12-31 03:01Z), passed on by `ses_d3d971d77ffekk3cBD4hM9NFR2`, which owns Vibeterm's half:

> A BACKGROUND COMMAND THAT ENDS WHILE AN UNDO IS OPEN DESTROYS THE UNDO. Seen twice by ses_d922831f2ffe in a real tab, on the installed vt-1797 and on vt-2390: plain /undo leaves a running command alone, as documented; when it ends, the vibeterm_bash_exit notice starts a turn, the model gets the output, and the undone messages are deleted for good, so /redo is gone. The person didn't ask for that turn. WANTED: while a session has an open revert, a notice nobody typed (command end, monitor line, subagent report, watch, held-target and the like) starts no turn; it waits in the inbox and goes along with the person's next prompt, or is delivered after /redo has closed the revert. A person's own prompt goes through as today.

## Rationale and constraints

- Stored, not refused. The request asked for a refusal that the inbox answers by keeping the message. Results of the `task` tool and OMO's prompts have no inbox and would be lost, and between the inbox's check and the admission an undo can still open. A message stored beside the undo is safe in all of them, and no sender has to change.
- Such a message has `noReply: false` and stands in `session.revert.kept`. That pair is the durable mark: a turn was asked for and has not begun. A redo gives it the turn, a person's prompt takes it along, "Apply revert" starts none, as documented.
- A mark has to prove that nobody typed the input (`nobodyTyped`). An unmarked prompt is a person's: `opencode run`, an editor over ACP and the web app send no `unpause`. A person's answers and Portal's prompts are marked too, as `human` in the list of deliveries, and end the undo. It differs from `senderOf`, which keeps a person's words out of a summary: a finish notice of a detached run names no session and is unknown there, and here it came without anybody at the keyboard.
- Not in a session with a parent. Whoever continues a subagent waits for its answer, and one that is only stored would leave the parent waiting.
- A paused session does not hold such a message at once: an unpause would run it and end the undo. The redo hands it to the pause.
- Until the files are back the session has no undo, so input that comes then asks for a run like any other. The run waits for the undo, which has noted the input in `kept` by the time it is stored. If nothing but such input asks for a turn, the run ends there (`keptOnly`). A lifted pause, a send-now and a subagent's session end the undo as before.
- An automatic compaction (`auto: true`, as OMO sends it) settles the undo like `/compact`, so it is refused with 409 and `resource: "session.revert"`. Without `auto` it counts as a person's.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `ec3149d90b` | 2026-12-31 | see the release note | `nobodyTyped` in `packages/opencode/src/session/sender.ts`; `waits` in `createUserMessage`, `admit` and `retryMoved`, and `answerKept`, in `prompt.ts`; `closed` of `unrevert` and `keep` in `revert.ts`; `unrevert` and `summarize` in `handlers/session.ts`; "input nobody typed while an undo is open" in `prompt.test.ts` |
| `179a40550a` | 2026-12-31 | after the review: input that arrives while the undo is still putting files back leaves it open too; `vibeterm carry-on` counts as a machine | `keptOnly` and the start of `runLoop` in `prompt.ts`; `packages/tui/src/util/content-class/deliveries.ts`, again the byte copy; "... while the undo is still at work ..." in `prompt.test.ts` |
| `de8c800ac8` | 2026-12-31 | an undo that takes back what a run was asked for, before that run begins, no longer deletes the undone turn; found by `ses_d3a0adb81ffeHTKcNzq6lvIRc6` | `keptOnly` in `prompt.ts`; "an undo that ... loses no message" and "an undo in a paused session ..." in `prompt.test.ts` |
| `802aa162e5` | 2026-12-31 | the revert card says how many messages below it the model has not read yet, asked for by the forks coordinator (2026-12-31 03:19Z); notices such as that of /pause are not counted | `keptLabel` in `packages/tui/src/routes/session/index.tsx`; "the card says how many messages below it ..." in `apply-revert.test.tsx` |
| `d00d26de5d` | 2026-12-31 | four limits closed: a machine's message with a file attached leaves the undo open; a redo starts the turn also when its caller goes away as the undo closes; the web app shows what is stored beside the undo and leaves it out of undo's count and of redo; the revert card doesn't count a removed message | `nobodyTyped`; `closed` of `unrevert`, now an effect that runs with the write; `selectRevertedUserMessages` and `revertTo` in `packages/app/src/pages/session/timeline/model.ts`; `SessionInfoWithKept` in `packages/app/src/utils/session.ts`; `keptLabel` |
| `b1dbf91242` | 2026-12-31 | an unpause with nothing to go on with but a turn that was undone leaves the undo open; asked for by the forks coordinator (2026-12-31 07:26Z) | `keptOnly` in `prompt.ts`; "an unpause of a turn that is being undone ...", "an unpause with nothing but ..." and "an unpause still ..." in `pause.test.ts` |
| `ee1a37630b` | 2026-12-31 | after the review: a cut turn goes on when only a `!` command behind it was undone, whose record had counted as the turn's last step; and a second pause and unpause leave the undo open too, though the calls the first pause had deferred start a run | `keptOnly` in `prompt.ts`; `isRecord` in `message-v2.ts`; "... only a ! command behind it ..." and the second pause in "an unpause with nothing but ..." in `pause.test.ts` |

## Verification

- `prompt.test.ts`, the cases of this change and of `91953a8644`: 35 pass, three times. With the rule switched off 10 of them fail, and both new cases in `httpapi-session.test.ts`. The case of a note that starts no turn after a redo fails when notes are not left out.
- In a real tab on the desktop, from source against a scripted model server (2026-12-31). While the undo was open, a delivered `vibeterm_bash_exit` notice and the result of the engine's own background subagent came in:
  - `/undo`, then `/redo`: no turn before the redo; the undone messages came back, and one turn read them and both reports.
  - `/undo`, then a typed prompt: one turn read both reports and the prompt, not the undone messages.
  - `/undo`, `/pause`, both reports, `/unpause`: no turn and the undo still open; `/redo` then started the turn.
  - `/undo-files`, then `/redo`: the file the undone turn wrote was back as well.
  - On `9d5eb6ba8c`, without the change, the notice started a turn at once, the undone messages were gone, and `/redo` did nothing.
- Complete GitHub run on `ec3149d90b`, nothing red beyond the 31 known files: https://github.com/Nowaker/opencode/actions/runs/52892583266
- The cases for an undo still at work and for carry-on fail on `ec3149d90b` and pass three times with the repair; a person's prompt in the same moment ends the undo with and without it.
- `revert-compact.test.ts` 81, `task.test.ts` 24 and `test/background` 43 pass whole.
- An undo right behind a redo, in two ways: on `179a40550a` and `0e35059fd7` the undo reported success, and then the session was empty. The five new cases fail there and pass three times with the repair.
- The four limits: each engine rule switched off alone fails exactly its own case. `prompt.test.ts` 697, `revert-compact.test.ts` 81, `httpapi-session.test.ts` 93, the app's tests 794 and `packages/tui/test/routes/session` 773 pass whole.
- The web app in headless Chromium against a server from source with a scripted model (2026-12-31): undo of two prompts, then a delivered `vibeterm_bash_exit` notice. With the change the dock says 2 and the notice is visible; two restores, by the button and by typing `/redo`, bring both prompts back, and one turn reads them and the notice. The app of `0e35059fd7` hid the notice, counted it as rolled back, and the second restore took the notice back instead of closing the undo.
- A turn that a pause really cut, undone, then an unpause: on `de8c800ac8` the undone turn is deleted and the model is not asked. With the change the undo stays open, and after a redo the next prompt takes the turn up again, with the calls the pause had deferred. The case "an unpause during an undo" had pinned the loss and now expects the undo to stay. Each of the three conditions for going on, switched off alone, fails its own case.

## Current maintenance notes

- Between the moment a run is asked for and its start the session is not busy, so an undo goes through. The same holds in a paused session for all that the pause holds. The run then found an open undo and ended it, which deleted the undone turn with the input in it. Now it leaves the undo open and starts no turn; after the next redo that input waits for the next prompt.
- By reading, the other places that ask whether a session is busy need nothing: a second redo, "Apply revert", the removal of a message, `/cut` and Stop delete nothing that a run right behind a redo still needs. A subagent's session still ends its undo there, since its parent waits for an answer.
- A new way to store input goes through `createUserMessage`, or it has to ask `nobodyTyped` itself.
- Known limits: a person who quotes OMO's marker in `opencode run`, an editor or the web app counts as a machine and gets no answer until the next prompt.
- The web app takes its client types from a packed upstream release without `kept`. `SessionInfoWithKept` adds the field; drop it once the package has it.
- An unpause ends an open undo when it has work left that the undo did not take back: a cut turn before the undone message, a prompt the pause had stopped or held, or a refused one to send again. If OpenCode is killed between the end of a redo and the turn it starts, the message stays stored and is read with the next prompt.
