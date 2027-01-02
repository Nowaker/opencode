# An automatic switch carries failed and interrupted tool calls over

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `auto-switch-interrupted-calls` (on `455b13ef07`)
- First local commit: `dfe00b6576`
- Current local commit(s): `dfe00b6576`, `2f78d8567c`, `e7328355d4`
- Upstream base when introduced: fork only, the automatic switch is ours

## Original request

Review of [the retry in a new step](./2026-12-23-retry-after-tool-ran.md): a stream that breaks on a switched route usually leaves an interrupted call, and that left a session no new prompt could continue. The forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` made it a P1.

## Release note

- After an automatic switch to the other provider, a tool call that failed or was interrupted no longer stops the session. Neither does an answer that failed or that you interrupted.

## Rationale and constraints

- `project` checks the whole history at every step, so one blocked call blocks every later prompt on that route. Compaction is blocked there too.
- An ordinary failed call was blocked by the same condition as an interrupted one. Both now go over as a call with its error text. An interrupted call that has output keeps the output instead, as in `toModelMessagesEffect`.
- Reasoning is never sent on a switched route, so one without an end time, which a retry cut off, does not block.
- The pause ends with "Send a new prompt to try again, or choose another model." Vibeterm's doctor matches only the beginning of that text (opencode-tools `1ad81e9`).
- Pending and running calls still block: they have no outcome yet. So do cleared or truncated results, attachments and hosted tools.
- A step that ended with an error goes over by the rule of the ordinary history, `replayable`: with its text and calls when a tool may have run or when it was aborted, without its last reasoning, and left out otherwise. A step a killed engine left unfinished still blocks.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `dfe00b6576` | 2026-12-23 | Failed and interrupted calls are projected | `toolOutput`, `project` in `packages/opencode/src/session/auto-switch-transcript.ts` |
| `2f78d8567c` | 2026-12-23 | A step that ended with an error is projected | `replayable` in `message-v2.ts`, used by `project` |
| `e7328355d4` | 2026-12-23 | Reasoning without an end time, the note behind partial output (branch `retry-followups`) | `project`, `toolOutput` |

## Verification

- `auto-switch-transcript.test.ts`: failed, interrupted, interrupted with output, and lost input, for both providers. `auto-switch-v1-matrix.test.ts`: a `read` fails, GPT is refused, and Claude goes on with the failed call. A failed step with a tool, without one, and an aborted one. All failed before, except that a running call in a failed step still blocks.
- `f11305894a`, test only: a call that failed several steps back does not block a later prompt of a switched session.
- On m4max: these two suites 58 pass, `auto-switch-budget` and `recovery-pointer-auto-switch` 14, `pause` and `message-v2` 159; `bun typecheck` clean. Not tried against a real provider.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.
