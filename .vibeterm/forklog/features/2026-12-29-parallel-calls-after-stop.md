# Parallel calls that end after a stop no longer throw

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/parallel-calls-after-stop`; first written as `f004c9c41a` on `feat/background-calls`
- First local commit: `037ec7c9f1`
- Current local commit(s): `037ec7c9f1`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Release note

- Stopping a turn while two or more tool calls run no longer raises an uncaught `Invalid state: Controller is already closed`.

## Original request

No user prompt. Found while testing the background calls; the forks coordinator asked for it as a fix of its own on 2026-12-29.

## Goals

- A tool call that ends after its turn was stopped causes no unhandled rejection, however many run in parallel.

## Non-goals

- Changing the `ai` package. Its `streamText` still writes late results into a closed stream when it gets them.

## Rationale and constraints

- `streamText` of `ai` 6.0.168 pipes tool results through a stream of its own. After an abort the first late result closes it, and the second one throws in the `catch` of the same promise chain, where nothing can catch it.
- It never uses a result that comes after the abort, whether the call resolves or rejects, so nothing is lost when such a call never settles for it.
- What the session stores of a stopped call comes from the processor and from the tool itself, not from this stream.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `037ec7c9f1` | 2026-12-29 | Tools handed to `streamText` settle only until the stream is stopped | `untilStopped` in `packages/opencode/src/session/llm.ts` |

## Verification

- A script that calls `streamText` alone, with two tools that end 50 ms after the abort, printed the unhandled error; with the wrapper it didn't. Closing the stream before, after or together with the abort returned at once in both cases.
- [Run 52497246542](https://github.com/Nowaker/opencode/actions/runs/52497246542) stopped a turn with two running calls through the whole engine, in 12 orders of the stop and the two ends. Without the fix all 12 failed, in two runs; with it all 12 passed.
- [Run 52500272261](https://github.com/Nowaker/opencode/actions/runs/52500272261), the committed regression test: red in 5 of 5 runs without the fix, with the error above, and green in 5 of 5 with it; type check of `packages/opencode` clean.
- [Run 52490929521](https://github.com/Nowaker/opencode/actions/runs/52490929521), with the fix: type check of `packages/opencode`, `session/llm`, `session/llm-request`, `session/processor-effect` and `session/prompt` green.
- A test directly on `LLM.stream` does not show the error, with or without the fix, so the regression test goes through `SessionPrompt`.

## Timeline

- 2026-12-29 [`ses_d4db291bdffehWu2pACjNqDGuk`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d4db291bdffehWu2pACjNqDGuk) found it, fixed it and put it on a branch of its own.

## Current maintenance notes

- After a bump of `ai`, check whether `streamText` still throws when two calls end after an abort. If it doesn't, `untilStopped` can go.
