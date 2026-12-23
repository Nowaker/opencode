# A rejected permission ends the turn in a nearly full conversation

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `canceled-work-followups`
- First local commit: `4ffbcfd59e`
- Current local commit(s): `4ffbcfd59e`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none. `v1` has the same order of checks.

## Goals

- Rejecting a permission, or dismissing a question, ends the turn also when that step needs a compaction.

## Rationale and constraints

- The step asked for a compaction before it looked at the rejection. The conversation was compacted, its continuation told the model to go on, and the rejected work went on.
- The next prompt gets the compaction the conversation still needs.
- Unchanged: a rejection with feedback, `experimental.continue_loop_on_deny` and a denial by a rule go on as before.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `4ffbcfd59e` | 2026-12-23 | `ctx.blocked` is checked before `ctx.needsCompaction` | the end of a step in `packages/opencode/src/session/processor.ts` |

## Verification

- The new test in `packages/opencode/test/session/prompt.test.ts` failed before the change (reported by the author's session).
- Reviewed by oracle, accepted: [`ses_d619b0849ffex62vV5gEnQz8zk`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d619b0849ffex62vV5gEnQz8zk).
- Manual surface: not tried in a real tab before landing.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - found and fixed.
- 2026-12-23 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - reviewed and stacked for landing.

## Current maintenance notes

- Known gap: a later machine wake that itself needs a compaction can still bring the rejected work back, because nothing stored says that a person ended the turn.
