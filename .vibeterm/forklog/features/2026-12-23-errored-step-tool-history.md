# The model keeps the tool calls of a step that ended with an error

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `errored-step-tool-history` (on `9a2637208f`)
- First local commit: `39c5b990ef`
- Current local commit(s): `39c5b990ef`, `bec8a068e7`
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
- A tool that may write notes `metadata.engine.phase: "running"` in its part when it starts. That counts as having run, also when the stream broke before its call event was handled. The model then sees the call with empty input. The tools that do not change the worktree leave no such note: `question`, `read`, `glob`, `grep`, `webfetch`, `todowrite`, `websearch`, `skill`, `lsp`, `plan_exit`, `invalid` and `StructuredOutput`, and neither do tools the provider runs. So after a lost call event a person can be asked the same question twice, or a todo list can be written again.
- Reasoning after the last call or text is dropped, also in aborted steps and in steps a killed engine left without an error.
- When the last step failed or was cut off and the request would end on an assistant message, only what follows its last tool results is dropped. The same goes for several such steps in a row and for notices behind them.
- Failed compaction summaries stay out. Compaction already summarized errored steps; its token estimate uses the same conversion and now counts them too.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `39c5b990ef` | 2026-12-23 | Keep errored steps whose tools may have run | `replayable`, `mayHaveRun` in `packages/opencode/src/session/message-v2.ts`; `cutOff`, `convert` in `runLoop` in `packages/opencode/src/session/prompt.ts` |
| `bec8a068e7` | 2026-12-23 | A lost call event, text after the tool in the last step, reasoning of a killed step | the same |
| `0d6dfda54e` | 2026-12-23 | Several cut-off steps in a row, or a notice behind one (branch `retry-after-tool-ran`) | `settled` in `runLoop` |

## Verification

- `message-v2.test.ts`: kept calls in every state, calls that never started, a failed compaction, trailing reasoning of Claude and OpenAI. `prompt.test.ts`: a tool completes, the stream then fails, and the next prompt, the same turn run again and the run after a killed engine all send the call and its result once.
- Taking out a rule makes a test for it fail: calls that never started, trailing reasoning, a lost call event, reasoning of a killed step, text after the tool in the last step.
- On m4max: `prompt` and `message-v2` 319 pass, `compaction` and `processor-effect` 93; `bun typecheck` clean in `packages/opencode`. Not tried against a real provider.
- Sessions it changes, m4max only: of 286 root sessions used in the last three days, 6 had such a step within seven days, and 4 have no finished compaction since. Each of them loses its prompt cache once.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.

## Current maintenance notes

- A stream that breaks after a tool ran is not such an error while it can be retried: see [the retry in a new step](./2026-12-23-retry-after-tool-ran.md).
- The projection for an automatic switch to another provider still refuses a history with an errored step, as before.
