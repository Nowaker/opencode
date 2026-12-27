# A running turn can be asked to finish

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/wind-down-word`
- First local commit: `517de4e35b`
- Current local commit(s): `517de4e35b`, `1498a6239e`, `3ac7239a6e`, `b5ad98948d`, `675af89b6d`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not applicable, [the session pause](./2026-11-14-session-pause.md) is local

## Original request

From the user, as relayed by coordinator [`ses_d6467fdc0ffeY32nimoecUgT9m`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d6467fdc0ffeY32nimoecUgT9m) on 2026-12-22, on sessions that give their slot to more important work:

> if nothing in 3m, next step is a mid-turn injection of a message to the model saying that this session is asked to finish its chunk of work and end the turn [...] if it doesn't finish within the timeout, it's paused mid-turn as-is.

## Release note

- `POST /session/:id/wind-down` asks the running turn to finish. The model reads the request once, and is told to carry on when a person cancels it.

## Goals

- The model in a running turn learns, at its next request, that it should finish.
- A person who sends a prompt or unpauses the session cancels that, and the model learns that too.
- A caller's late pause can't stop a session whose wind down was canceled, nor a later turn.
- A caller can take back what it asked without touching a pause that somebody else set.
- A session whose turn ended as asked can be paused at rest, but not one that somebody let go or that has gone on since.

## Non-goals

- The deadline, the reason and holding back other sessions' prompts. Those are the caller's, here Vibeterm's. If the caller dies, nobody pauses the session and it works on.
- Surviving a restart. The state is in memory only.

## Rationale and constraints

- The model is told in a `<system-reminder>` behind everything else in one request, after the plugins, the conversion and the route projection. Meridian leaves reminders out when it compares a request with the conversation it knows (`stripSystemReminders` in its `lineage.ts`). A plain message missing from the next request made it send the whole conversation again.
- The wording is the engine's. Callers send only a source and a reason.
- One function decides whether a wind down still counts: `live` in `wind-down.ts`. It must be the one of the turn that runs here now, and that turn must not have ended. Unknown, ended, canceled and replaced all mean no. The reminder, the pause that names it and the cancel all ask it. The pause and the cancel ask under the database's write lock, so one of them comes first.
- A turn has ended from the moment that is decided, before anything waits: when the loop finds it finished (`run.ending`), when a Stop comes (`cancel` marks the run and takes the wind down away), and when an exact abort or a disposal marks the run (`SessionAbort.State`). The pause asks last, after everything else that it looks up. Such a turn takes no new wind down either.
- A cancel counts at once. If its transaction is rolled back, exactly that wind down counts again (`DatabaseTransaction.onRollback`), unless its turn ended or another one was started since, also one that is gone again. The status follows only the commit.
- What the model is told is decided when an attempt goes out: in `transformParams`, the last look at a request before the provider makes its body, also for a retry inside the SDK. So a cancel during the preparation or a retry's wait still counts. A request to Meridian that waits for its fence, and one that is already out, may still say it. The next request then takes it back.
- It is told again only while no attempt with it brought any output, also when the refused step moves to the other provider.
- What lifts a pause cancels the wind down: a prompt or command with `unpause: true`, and an unpause, also one that finds no pause. So does another engine that ends the pause a subagent waits in here. Other prompts cancel nothing.
- A model that has read that it should finish is told once to carry on, because Meridian's session still remembers it. That is kept apart from the wind down (`remembered.told`), so a second one that comes and goes doesn't lose it. A turn that ends by itself drops it, and one that a pause cut keeps it.
- A pause can name the wind down it is for (`windDown: <at>`). It gets the source and reason of that one, and is refused with `WindDownRefusedError` if that one no longer counts. `reason: "over"` means that there is nothing left to pause for. `reason: "unknown"` means that this engine doesn't know it, which says nothing about the turn: the caller has to look whether the same turn still runs before it sets an ordinary pause.
- The route takes what an exact abort takes (`SessionRunState.whileExact`): the exact turn, and the fence that proves who owns the session. Vibeterm reaches it through its own authenticated owner control. The engine's API is as open here as for an exact abort, and as for the plain `abort`, which ends a turn with no proof at all: its only guard is the server password, if one is set.
- An engine without this route answers it with the web UI or forwards it, so `/global/health` says `windDown`.
- Of a wind down that is over, the engine remembers its number and whether the model still has to be told to carry on, for the last 1,000 sessions. One whose model is still owed the correction is never forgotten.
- `POST /session/:id/wind-down/cancel` takes back the wind down of `at` only, under the write lock. An unpause did that too, but it also lifted a pause that somebody had set in between. It has the guards of any other write: the session's home, a sealed owner, a protected history.
- A pause at rest names the wind down and the last message its caller saw (`windDown` with `atRestAfter`). The message alone would not tell that somebody had let the session go by `/unpause`, since that stores nothing but a notice. `atRestAfter` alone is therefore a `400`.
- For that the engine keeps for a session's last wind down whether its turn ended by itself (`remembered.canceled`). An unpause, a taken-back ask, a Stop, an exact abort and a pause that cut the turn all count against it, also after the turn's end. A cancel that is rolled back does not. So does any later turn or shell command, from the moment it begins (`followed`): the pause was decided on the turn before it, and message IDs cannot tell that, since the caller may name the later turn's last message.
- "At rest" is asked under the write lock (`restsAfter`), so whatever is stored later finds the pause: no turn runs or is about to, no pause is still stored whose end somebody asked for, no undo is pending, and nothing but notices came after the named message, which must still be there. An assistant's message counts as well: a turn started by "send now" stores no new prompt.
- A turn is about to run from before its prompt is stored until a run has read it (`coming`), and a command or a shell command from before it is prepared. An unpause needs no such mark, since it lets the session go. Its own message can be the one that is named, so the messages alone don't tell. It is taken off as the run reads it, not when its sender hears the answer: otherwise a pause sent as the session turns idle would be refused for nothing. A run that only waits for its snapshots has ended.
- `/global/health` says `windDown: 2` for all of it. No released engine ever said `1`.
- The native LLM runtime (`experimentalNativeLlm`) is left out: it builds a request some time before it goes out. The route answers `unsupported` there.

## Known limits

- "Asked to finish" is not "the slot is free". A long tool call, an open question or a compaction can keep the turn going. A caller has to wait for its pause, or for the turn's end.
- An unpause through another engine doesn't cancel it here while no pause is stored.
- A pause can still come right before a turn ends by itself. It then holds a session it has cut nothing from.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `517de4e35b` | 2026-12-26 | The route, the word in the request, the named pause, the status field | `WindDown` in `packages/opencode/src/session/wind-down.ts`; `cancel`, `pauseFor`, `clearPause`, `endPause`, `createUserMessage`, `waitForUnpause`, `tracked`, `run.ending` and the `reminder` of `handle.process` in `prompt.ts`; `whileExact` in `run-state.ts`; `onRollback` in `packages/core/src/database/transaction.ts`; `StreamInput.reminder` in `llm.ts`; `markEffect` in `processor.ts`; `windDown` in `handlers/session.ts` and `isExactLocalWorkspaceRoute`; `setWindDown` in `status.ts`; `WindDown` in `packages/schema/src/session-status-event.ts` |
| `1498a6239e` | 2026-12-26 | Taking one back by its number, the pause at rest, `windDown: 2` | `cancel`, `ended`, `refuse`, `remembered` in `wind-down.ts`; `cancelWindDown`, `coming`, `turnGoesOn`, `isNewest`, `restsAfter`, `decidedOn` in `prompt.ts`; `SessionPause.lifted`; `windDownCancel` in `handlers/session.ts` |
| `3ac7239a6e` | 2026-12-26 | Test for an approved action on its way to a turn | `wind-down.test.ts` |
| `b5ad98948d` | 2026-12-26 | A later turn or shell command ends the right to pause at rest; "send now" counts from its first check | `followed` in `wind-down.ts`; `sendNow`, `tracked`, `shell` in `prompt.ts` |
| `675af89b6d` | 2026-12-27 | The generated client for all of it | `packages/sdk` |
| `6edce2f176` | 2026-12-27 | Test that a session which has moved away is not paused at rest | `wind-down.test.ts` |

## Verification

On m4max on 2026-12-26, on top of [the unpause that survives a crash](./2026-12-26-unpause-survives-crash.md):

- `test/session/wind-down.test.ts`: 28 pass, with each moment a deadline can come: before and after an unpause's look for a pause, at a Stop, at an exact abort, when the loop finds the turn finished, and while the run waits for its snapshots. Of 27 deliberate changes to the code, 24 each fail at least one test. The other three only repeat a decision that is made earlier in every tested case, or keep an ended wind down in memory longer. `packages/core/test/database-transaction.test.ts`: 19 pass. `test/session/llm.test.ts`: 33 pass. `test/server/httpapi-sdk.test.ts`: 18 pass. `test/server/httpapi-exact-abort.test.ts`: 6 pass. `test/server/httpapi-session.test.ts`: the wind-down route passes.
- 38 cases of prompts and commands around an ordinary pause, under both queue rules: the branch's output is identical to that of the installed 1.19.6-vt-1398.
- `vt-prompt-session` against a paused session with Vibeterm's plugins, under both queue rules: the delivery is held and answered after the unpause.
- The branch run from source against a scratch Meridian (`5e3b6332`) with its real session resume and a fake provider: every request resumed the session, with the reminder, after it was gone, and with the one that takes it back after a pause and an unpause.
- Real Claude (`claude-opus-5-6`, high) through the normal Meridian, on `41d7ec34e0` run from source, 33 requests in 3 minutes. Asked in the middle of the second of four small parts, the model finished that part and ended its turn in its second request, three times of three, 6 to 14 s after the reminder. Its last text said what is done, what is not and how to go on. Each request with the reminder and the one after it read at least as many cached tokens as the one before, and none diverged. Against the same two steps without the reminder that took 52 to 158 more output tokens, between 48 fewer and 128 more tokens written to the cache, and 2 more uncached ones. Paused in the middle and unpaused, the model did the remaining parts, with the cache intact.
- Taking one back and the pause at rest (`1498a6239e`), m4max: `wind-down.test.ts` 51 pass. A turn that is admitted but not stored, one that waits for its first row, one that is resumed after a crash, a command and a shell command in preparation, and a turn for a stored message are each held at that moment. Each of 20 rules was taken out by itself, and a test failed every time. `httpapi-session` 79, `pause` 173 and `httpapi-sdk` 18 pass.
- `b5ad98948d`, m4max: `wind-down.test.ts` 57 pass, four of them new and failing on `3ac7239a6e`. Three of its five new rules were taken out by themselves, and a test failed every time. Not run there: `pause`, `httpapi-session`, type check.
- 2026-12-27, GitHub runners (Linux), [`d24de196e5`](https://github.com/Nowaker/opencode/actions/runs/52047655547): `wind-down.test.ts` 57 pass. The other two rules (a refused "send now" leaves the session at rest, a Stop is noted) were taken out by themselves, and one test failed each time.
- 2026-12-27, GitHub runners (Linux), the whole branch as [`c3ab2c1a5b`](https://github.com/Nowaker/opencode/actions/runs/52053903895): 10,549 pass, the 52 failures are those of the baseline, types and generated client clean. [Taken out by itself](https://github.com/Nowaker/opencode/actions/runs/52053366852), asking for the session's home makes a test fail like the two rules above; `wind-down.test.ts` has 58 tests and all pass.
- These runs name older SHAs of the same code, from before one commit below got its signature: `dafb114d17` is `d24de196e5`, `d35fb4a436` is `6edce2f176`, `0a428173b2` is `c3ab2c1a5b`.
- Not run: a long session, open todos with OMO's continuation, several tools at once and GPT, all with a real model.

## Timeline

- 2026-12-26 built by `ses_d61397930ffeCRDTK1d1Eim3W8` for coordinator `ses_d6467fdc0ffeY32nimoecUgT9m`. It replaces the unlanded `feat/session-wind-down`, which stored stages and held prompts in the engine.
- 2026-12-26 [`ses_d4c0733a9ffeX8w47sxaISMSgF`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d4c0733a9ffeX8w47sxaISMSgF) - taking one back by its number, and the pause at rest.
