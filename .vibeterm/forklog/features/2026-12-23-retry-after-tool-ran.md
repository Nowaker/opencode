# A retry after a tool ran goes on in a new step

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `retry-after-tool-ran` (on `45e11b4dfa`), `refusal-after-tool-ran`, `retry-followups`, `fix/half-call-left-out`
- First local commit: `e5fb461f0f`
- Current local commit(s): `e5fb461f0f`, `fc9603ecf4`, `89c974674c`, `e7328355d4`, `258cd67444`, `efeb32041a`, `c7986ecc76`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked. The old behavior comes from upstream.

## Original request

Found while fixing [the history of errored steps](./2026-12-23-errored-step-tool-history.md). The forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` made it a P1: an automatic retry must not run a finished tool a second time.

## Release note

- When the connection to the AI breaks after a tool has run, the automatic retry no longer runs that tool again. The same goes for a session that pauses because no account is left.

## Rationale and constraints

- The retried request used to be the one of the broken step, without the calls that had finished meanwhile. In a probe one `bash` command ran twice, and its first result reached no request.
- The rule applies once a tool's `execute` was called in the step. A step with only text, reasoning or half a call repeats its request as before.
- A step in which only the provider ran calls neither repeats its request nor goes on by itself. Repeated, the provider could run the call again; in a new step, the request would end with the assistant's message, which newer Claude models refuse as a prefill. It stops with the error and keeps the result, which the next prompt sends along. Meridian's refusal for lack of an account does the same there, on purpose, and does not pause the session: such a session waits for a person instead of going on by itself once an account is free. That holds only for steps with nothing but such calls. This is rare: of 833 stored GPT steps with such a call (1,200 sessions on m4max, 2026-12-27) 3 had no call of our own, and none had been repeated after it.
- That decision also precedes automatic compaction and the failed-step hook. A typed context-overflow error after a hosted-only result is saved as the step's error, not used to start a summary and continue the same turn.
- The broken step is stored with `finish: "tool-calls"`, no `error` and a `retry` part (attempt, error). No error event is published. An error would end the turn for held prompts, pauses, waiting parents and other programs.
- Calls that still run are aborted with the stream and settled first; the next step sees them as interrupted.
- The wait is in the loop, behind the stored step. An interrupt there finds the turn between two steps (`ended: "cancel"`). A pause stops the turn after the wait, and a prompt sent meanwhile is read by the next step. A killed engine leaves a step whose results the next run sends.
- Retries count across steps, up to `RETRY_MAX_RETRIES` in a row. Then the last step gets the error, as before. A step that did not break starts the count anew.
- Broken steps do not count against the agent's `steps`.
- A rejected permission or question ends the turn without a retry. A captured structured answer ends it too, also when Meridian refuses the step after it.
- A step Meridian refuses for lack of an account after a tool was called is stored the same way instead of being deleted. The session pauses as before, with `cutTurn`, and unpause goes on from the results. So does a newer prompt on another route.
- A call stopped after it had started is stored as "Tool execution aborted. It may have run: check before repeating it." The start of the text stays, because Vibeterm's statistics look for it. The output an interrupted call had so far is followed by the same note (`interruptedOutput`). Calls stored earlier keep the old text and output, so no prompt cache changes. A `bash` command says that the connection broke when nobody canceled the run.
- A call whose input was still arriving when the stream broke, or had arrived without the `tool-call` that stores it, is left out of the model's history, with the reasoning that led only to it: its input is lost, and the model never made a call without one. It is marked `incomplete` when the step is closed. The same goes for a step that otherwise ended well: it counts as broken off (`brokeOff`), so a request does not end with its text. Calls stored before 2026-12-26 have no mark and are sent as before, so no prompt cache changes. The transcript still shows them.
- A subagent canceled between two steps (`ended: "cancel"`) is an error for its parent. An abort that does not say a person asked leaves no mark, so there the parent can still read the last text as the result.
- Attempts of the automatic switch and return that may be sent only once are never retried, as before.
- A broken step has no token count. The two compaction checks use the last finished step with a count, or a summary.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `e5fb461f0f` | 2026-12-23 | Retry in a new step | `toolCalled`, `halt` in `packages/opencode/src/session/processor.ts`; `next`, `stored`, `policy` in `retry.ts`; `brokeOff`, `isRetried`, `replayable` in `message-v2.ts`; `waitForRetry`, `failures`, `brokenSteps`, `lastCountedStep` in `prompt.ts` |
| `fc9603ecf4` | 2026-12-23 | A refused step whose tool was called stays | `halt`; `park`, `dropRefused` in `prompt.ts` |
| `89c974674c` | 2026-12-23 | Text of cut-off calls, a canceled subagent | `INTERRUPTED_CALL` in `processor.ts`; `packages/opencode/src/tool/shell.ts`; `outcome` in `background-task.ts` |
| `e7328355d4` | 2026-12-23 | Note behind the output of interrupted calls, structured answer before a refusal, log and pause texts | `interruptedOutput` in `message-v2.ts`; `switchParkReason` in `pause.ts` |
| `258cd67444` | 2026-12-26 | A half received call stays out of the model's history | `replayable` in `message-v2.ts`; `cleanup` in `processor.ts` |
| `efeb32041a` | 2026-12-27 | No second request once the provider ran a call | `hostedCalled`, `halt` in `processor.ts` |
| `c7986ecc76` | 2026-12-27 | A half received call also stays out when its step ended well | `isHalfReceived`, `brokeOff`, `replayable` in `message-v2.ts` |

## Verification

- `prompt.test.ts`: over HTTP, a command that ran before a `server_error` runs once and its result is in the next request. Also the limit and its reset, an unfinished call, text after the tool, interrupt, pause and prompt during the wait, the step limit, both compaction checks, a rejected permission and a structured answer. `message-v2.test.ts`: reasoning after the tool.
- `pause.test.ts`: a refusal after a command ran, followed by unpause, a newer prompt on another model, or another model chosen on unpause. The command runs once and its result is in the next request.
- The result of an old step's call that arrives while the next step runs changes neither step (`late result`).
- Taking out a rule makes a test for it fail.
- 2026-12-26, m4max: `message-v2` 97 pass, and the tests around a stalled stream read the next request without the half received call. Without the `incomplete` mark 10 of them fail.
- `efeb32041a` and `c7986ecc76` ran on GitHub, see [the time limit](./2026-10-11-tool-call-time-limit.md#verification). `processor-meridian.test.ts` had expected the park after a call the provider ran, and expects the error since `13bbdd10a3`. The automatic switch is not affected: it never followed a step with effects.
- "cancel preserves the exact foreground result" asserted a second attempt within the same step. Its retry cases now expect each call in its own step.
- On m4max: `prompt` and `message-v2` 336 pass, `compaction` and `pause` 162, `retry` and `processor-effect` 80, ten more suites that touch the processor; `bun typecheck` clean. Not tried against a real provider.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.
- 2026-12-26 [`ses_d61397930ffeCRDTK1d1Eim3W8`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d61397930ffeCRDTK1d1Eim3W8) - half received calls (`258cd67444`).
- 2026-12-27 [`ses_d4c0733a9ffeX8w47sxaISMSgF`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d4c0733a9ffeX8w47sxaISMSgF) - calls the provider ran (`efeb32041a`), half received calls in a step that ended well (`c7986ecc76`).

## Current maintenance notes

- Vibeterm calls a session stuck when three minutes pass between a finished tool step and the next one. The wait stays under that: without a `Retry-After` header it is at most 30 seconds, and a stream that breaks midway carries none.
- A tool is no longer called in two attempts of one step, so the bookkeeping for a reused call ID across attempts (`streamAttempt`, `foregroundAttempt` in `updateToolCall`) looks unnecessary. It is left in place.
