# An automatic switch carries failed and interrupted tool calls over

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `auto-switch-interrupted-calls` (on `455b13ef07`)
- First local commit: `dfe00b6576`
- Current local commit(s): `dfe00b6576`
- Upstream base when introduced: fork only, the automatic switch is ours

## Original request

Review of [the retry in a new step](./2026-12-23-retry-after-tool-ran.md): a stream that breaks on a switched route usually leaves an interrupted call, and that left a session no new prompt could continue. The forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` made it a P1.

## Release note

- After an automatic switch to the other provider, a tool call that failed or was interrupted no longer stops the session.

## Rationale and constraints

- `project` checks the whole history at every step, so one blocked call blocks every later prompt on that route. Compaction is blocked there too.
- An ordinary failed call was blocked by the same condition as an interrupted one. Both now go over as a call with its error text. An interrupted call that has output keeps the output instead, as in `toModelMessagesEffect`.
- Pending and running calls still block: they have no outcome yet. So do cleared or truncated results, attachments, hosted tools and a step that ended with an error.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `dfe00b6576` | 2026-12-23 | Failed and interrupted calls are projected | `toolOutput`, `project` in `packages/opencode/src/session/auto-switch-transcript.ts` |

## Verification

- `auto-switch-transcript.test.ts`: failed, interrupted, interrupted with output, and lost input, for both providers. `auto-switch-v1-matrix.test.ts`: a `read` fails, GPT is refused, and Claude goes on with the failed call. All failed before.
- On m4max: these two suites 53 pass, `auto-switch-budget` and `pause` 105, `recovery-pointer-auto-switch` and `auto-switch-authorize` 8; `bun typecheck` clean. Not tried against a real provider.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.
