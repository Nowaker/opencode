# Long sessions can switch to the other provider and come back

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `switch-budget-tokens`, then `switch-own-steps` (after `claude-full-history`)
- First local commit: `111c93db05`
- Current local commit(s): `111c93db05`, `aefb1d39d5`, `8aa53cf520`
- Upstream base when introduced: fork only, the automatic switch is ours

## Original request

The size check before a switch counted every byte as a token, so a session with more than about 250 KB of history stayed parked. The forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` made it a P1. What happens when a history is too large away or on the way home belongs to it, since long sessions meet both.

## Release note

- Long sessions can switch to the other provider when no account is left.
- A session that gets too large while switched says so, goes home with your next prompt and is compacted there.

## Rationale and constraints

- The byte count came with the first version (`fbb6d30367`, 2026-11-20) as caution. No failure is recorded behind it.
- Measured on 2026-12-23 in whole sessions on one model without compaction: Claude counts one token for 1.7 bytes or more in 95% of 220 Opus 5.5 sessions (1.9 in 78 of Opus 5.6), GPT for 3.4 or more in 653 of Sol. The check uses 1.5 and 3, which leaves both some margin.
- The last count of the old provider is not used. In sessions that changed provider, the same history was up to 1.8 times as many tokens for Claude as for GPT, and about 0.8 times for GPT as for Claude. It would also need care after a compaction.
- An estimate too low costs one refused request, one too high keeps the session parked.
- Images count by `inlineImageTokenReserve`. Their data was counted as text too.
- A finished step that filled the context away goes on to the next one, whose size check pauses the session with a reason if needed. Only a refusal needs a pause of its own. No compaction request is stored away from home.
- A pause by the switch lets the next prompt return, like a turn that ended normally (`noteCleanEnd`). Before, such a prompt ran away from home again and paused again.
- If the very first request away is refused for its size, nothing was done there. The attempt is removed, the switch is marked as returned, and the session parks at home with the original refusal, so it resumes when an account is free.
- `returnCooldown` holds back the next return after one that failed. It ends with the next turn, also when a switch pause ends that turn. Before, only a finished turn ended it.
- `BackgroundTask.outcome` reports a last step that finished with `tool-calls` or `unknown` as an error, unless it holds a structured answer. A switch pause or a plain API abort leaves no other mark on it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `111c93db05` | 2026-12-23 | Size check in tokens of the destination | `bytesPerToken` and `checkBudget` in `packages/opencode/src/session/auto-switch-transcript.ts` |
| `aefb1d39d5` | 2026-12-23 | Too large away, or on the way home | `returnFirst`, `result === "compact"` in `runAttempt` and `noteCleanEnd` in `runLoop` in `packages/opencode/src/session/prompt.ts` |
| `8aa53cf520` | 2026-12-25 | Review follow-ups: park at home, return delay, subagent result, margin, pause text | the `ContextOverflowError` branch behind `runAttempt` and `answering` in `runLoop`; `settle` in `auto-switch.ts`; `outcome` in `background-task.ts`; `switchParkReason` in `pause.ts` |

## Verification

- `auto-switch-budget.test.ts`: the limit for each provider, images.
- `auto-switch-v1-matrix.test.ts`: 300 KB of history switched each way; too large on the way home; too large away after a tool call, then the next prompt; the first request away too large; a return that failed, then a turn that paused.
- `a960969d44` (2026-12-25), test only: that file follows `8aa53cf520`. A session parked at home answers the prompt it was parked with first, so the test gives two replies, and the history went from 330 to 300 KB, because 330 no longer fits at 1.5 bytes per token.
- Taking out a rule makes a test for it fail.
- On m4max on 2026-12-23, first two commits only: `auto-switch-v1-matrix` and `pause` 163 pass, `prompt` and `compaction` 367, `message-v2` and `processor-effect` 88, `processor-meridian` and `auto-switch-transcript` 82, `auto-switch-inheritance` and `llm` 41; `bun typecheck` clean. Fake providers only.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.

## Current maintenance notes

- A new model with another tokenizer needs its bytes per token measured again.
