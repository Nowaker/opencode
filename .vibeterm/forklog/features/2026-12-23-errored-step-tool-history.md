# The model keeps the tool calls of a step that ended with an error

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `errored-step-tool-history` (on `9a2637208f`)
- First local commit: `39c5b990ef`
- Current local commit(s): `39c5b990ef`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked. The old rule comes from upstream.

## Original request

The Meridian coordinator `ses_fe8a27c6effe6KEx3TRNvOLgUo` reported that completed tool calls vanish from the model's history when their turn ends with an error. In `ses_db3847fb5ffejnoEK26vSvBe4c` the next turn nearly sent two prompts to other sessions again.

## Release note

- When an answer fails after its tools have run, the AI still knows what those tools did.

## Rationale and constraints

- An errored step stays in the request when a tool of it may have run: completed, failed, interrupted or still marked as running. Its text and all its calls go with it. A call that never finished gets an error result, as in an aborted step.
- A step without such a tool stays out, so that a request the provider refused cannot fail every later one.
- A call whose input never arrived in full is stored like an interrupted one, but with the same start and end time. That is how it is told apart. If a tool that really ran was interrupted within the same millisecond, and no other tool of the step ran, the step stays out.
- Reasoning after the last call or text is dropped, in aborted steps too.
- A last step that failed or was cut off is dropped only when the converted request would end on an assistant message.
- Failed compaction summaries stay out. Compaction already summarized errored steps; its token estimate uses the same conversion and now counts them too.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `39c5b990ef` | 2026-12-23 | Keep errored steps whose tools may have run | `replayable`, `mayHaveRun` in `packages/opencode/src/session/message-v2.ts`; `cutOff`, `convert` in `runLoop` in `packages/opencode/src/session/prompt.ts` |

## Verification

- `message-v2.test.ts`: kept calls in every state, calls that never started, a failed compaction, trailing reasoning of Claude and OpenAI. `prompt.test.ts`: a tool completes, the stream then fails, and the next prompt, the same turn run again and the run after a killed engine all send the call and its result once.
- Taking out a rule makes a test for it fail: calls that never started, trailing reasoning, the last step.
- On m4max: `prompt` 252 pass, `message-v2` 60, `compaction` and `processor-effect` 93; `bun typecheck` clean in `packages/opencode`. Not tried against a real provider.
- Sessions it changes, m4max only: of 286 root sessions used in the last three days, 6 had such a step within seven days, and 4 have no finished compaction since. Each of them loses its prompt cache once.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.

## Current maintenance notes

- Known gap, older than this change: when the stream of a step fails with an error that is retried automatically, the step's request is sent again without the calls that already completed. The model can ask for the same tool again, and it runs twice. Seen in a probe on `9a2637208f` plus this change: one `bash` call ran twice. The first call's result reached no request.
- The projection for an automatic switch to another provider still refuses a history with an errored step, as before.
