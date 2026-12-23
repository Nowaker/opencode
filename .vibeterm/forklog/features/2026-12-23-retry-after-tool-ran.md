# A retry after a tool ran goes on in a new step

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `retry-after-tool-ran` (on `45e11b4dfa`), `refusal-after-tool-ran`
- First local commit: `e5fb461f0f`
- Current local commit(s): `e5fb461f0f`, `fc9603ecf4`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked. The old behavior comes from upstream.

## Original request

Found while fixing [the history of errored steps](./2026-12-23-errored-step-tool-history.md). The forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` made it a P1: an automatic retry must not run a finished tool a second time.

## Release note

- When the connection to the AI breaks after a tool has run, the automatic retry no longer runs that tool again. The same goes for a session that pauses because no account is left.

## Rationale and constraints

- The retried request used to be the one of the broken step, without the calls that had finished meanwhile. In a probe one `bash` command ran twice, and its first result reached no request.
- The rule applies once a tool's `execute` was called in the step. A step with only text, reasoning or half a call repeats its request as before, and so does one with only tools the provider runs.
- The broken step is stored with `finish: "tool-calls"`, no `error` and a `retry` part (attempt, error). No error event is published. An error would end the turn for held prompts, pauses, waiting parents and other programs.
- Calls that still run are aborted with the stream and settled first; the next step sees them as interrupted.
- The wait is in the loop, behind the stored step. An interrupt there finds the turn between two steps (`ended: "cancel"`). A pause stops the turn after the wait, and a prompt sent meanwhile is read by the next step. A killed engine leaves a step whose results the next run sends.
- Retries count across steps, up to `RETRY_MAX_RETRIES` in a row. Then the last step gets the error, as before. A step that did not break starts the count anew.
- Broken steps do not count against the agent's `steps`.
- A rejected permission or question ends the turn without a retry. A captured structured answer ends it too.
- A step Meridian refuses for lack of an account after a tool was called is stored the same way instead of being deleted. The session pauses as before, with `cutTurn`, and unpause goes on from the results. So does a newer prompt on another route.
- Attempts of the automatic switch and return that may be sent only once are never retried, as before.
- A broken step has no token count. The two compaction checks use the last finished step with a count, or a summary.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `e5fb461f0f` | 2026-12-23 | Retry in a new step | `toolCalled`, `halt` in `packages/opencode/src/session/processor.ts`; `next`, `stored`, `policy` in `retry.ts`; `brokeOff`, `isRetried`, `replayable` in `message-v2.ts`; `waitForRetry`, `failures`, `brokenSteps`, `lastCountedStep` in `prompt.ts` |
| `fc9603ecf4` | 2026-12-23 | A refused step whose tool was called stays | `halt`; `park`, `dropRefused` in `prompt.ts` |

## Verification

- `prompt.test.ts`: over HTTP, a command that ran before a `server_error` runs once and its result is in the next request. Also the limit and its reset, an unfinished call, text after the tool, interrupt, pause and prompt during the wait, the step limit, both compaction checks, a rejected permission and a structured answer. `message-v2.test.ts`: reasoning after the tool.
- `pause.test.ts`: a refusal after a command ran, followed by unpause, a newer prompt on another model, or another model chosen on unpause. The command runs once and its result is in the next request.
- Taking out a rule makes a test for it fail.
- "cancel preserves the exact foreground result" asserted a second attempt within the same step. Its retry cases now expect each call in its own step.
- On m4max: `prompt` and `message-v2` 336 pass, `compaction` and `pause` 162, `retry` and `processor-effect` 80, ten more suites that touch the processor; `bun typecheck` clean. Not tried against a real provider.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.

## Current maintenance notes

- Vibeterm calls a session stuck when three minutes pass between a finished tool step and the next one. The wait stays under that: without a `Retry-After` header it is at most 30 seconds, and a stream that breaks midway carries none.
- While an automatic switch to another provider is active, a history with an interrupted call cannot be converted, as with any failed call. A broken step that leaves one then pauses the session.
- A tool is no longer called in two attempts of one step, so the bookkeeping for a reused call ID across attempts (`streamAttempt`, `foregroundAttempt` in `updateToolCall`) looks unnecessary. It is left in place.
