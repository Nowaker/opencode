# A running turn reads queued prompts on its own model

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `queued-prompt-match` (on `dev-nowaker` `f8770e4435`)
- First local commit: `62c4e2b7df`
- Current local commit(s): `62c4e2b7df`, `7fa9f3949d`, `f1bd98893f`, `94c963b16d`, `0cf38a5882`, `55f6ca9bcc`, `e5392ba305`, `082ea6fc72`, `2f68903fbc`, `cadcda5fbc`, `638f425cdd`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

User, in [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds):

> what is matching the exact model (agent is ignored, variant is ignored) - gets read mid turn. what is NOT matching, waits for turn to end [...] UNLESS another MATCHING prompt gets queued AFTER model-switch prompt - then the different model gets overwritten to current model, and both that, and the message that came after that caused the switch, they both get read mid-turn.

> the color of the left border should be effective agent color. in the bottom footer, both are printed, the loser is crossed out.

> this should be vt setting configurable

## Release note

- By default a prompt on the running turn's model is read mid-turn whatever its agent or variant, and the turn goes on with that agent and variant, Plan to Build included.
- A prompt on another model waits for the turn to end, unless you then send one on the turn's model: both are read on the turn's model. The same holds when a compaction comes in between.
- A lone prompt on another model sent during a compaction takes the interrupted work over at once, after the summary.
- Unmarked API and plugin prompts count as typed, so they can do this too. `queued_prompts_match: "profile"` keeps the old rule.
- A session whose history holds a prompt that waited gets one changed prefix, and so one cache rewrite, after the upgrade.
- A prompt queued before a compaction is no longer lost in the summary when it waited through a step, or when a pause, a park for want of an account or a restart came in between.

## Goals

- `queued_prompts_match: "model" | "profile"`, default `"model"`, sets which prompts a turn reads with `queued_prompts: "next_step"`.
- The transcript shows the agent and model a prompt ran on, with the ones it asked for crossed out when they lost.
- A queued prompt is always answered, never only summarized.

## Non-goals

- `queued_prompts: "turn_end"` keeps its behavior; the match setting does not apply to it.

## Rationale and constraints

- One rule decides whose prompt interrupted work goes on with: the newest waiting one on the model the work ran on, else the oldest. The summary's continuation, the one owed after a cancel, the restamp of a stored one and the turn's history share it, as any two that disagree separate a prompt from the work it continues.
- The model the work ran on is not that of the last step: a summary can run on another model.
- Whether queued input stays out of the summary in a new run comes from the pause (`stoppedAt`, held prompts), not from the last step: a rejected permission and a cancel between two steps leave the same step behind, and a note waiting there must start no turn. The mark an unpause sets is for its own run, and goes with it when that run ends or never starts.
- A prompt goes after the steps that ran without it for the model only. A compaction cuts the history as it is stored.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `62c4e2b7df` | 2026-12-22 | Setting and match rule; docs and SDK | `queued_prompts_match` in `packages/core/src/v1/config/config.ts`; `projectTurnHistory` in `packages/opencode/src/session/prompt.ts` |
| `7fa9f3949d` | 2026-12-22 | TUI shows what a prompt ran on beside what it asked for | `packages/tui/src/routes/session/prompt-delivery.ts` |
| `f1bd98893f`, `94c963b16d` | 2026-12-22 | A prompt goes after the steps that ran without it | `placeWhereRead` in `prompt.ts` |
| `0cf38a5882`, `e5392ba305` | 2026-12-22 | A prompt that waited through a step or a pause stays out of the summary | `queuedPrompts` in `packages/opencode/src/session/compaction.ts` |
| `2f68903fbc`, `cadcda5fbc` | 2026-12-22 | A run after an unpause keeps what the pause held or left waiting out of the summary | `takingUp`, `endPause`, `dropTakingUp` in `prompt.ts` |
| `55f6ca9bcc`, `082ea6fc72` | 2026-12-22 | The match rule after a compaction | `takerOf`, `readsMidTurn` in `packages/opencode/src/session/prompt-profile.ts`; `settleContinuation` in `compaction-continuation.ts` |
| `638f425cdd` | 2026-12-30 | A prompt moved to the same model of another provider names both providers; both sides read the same before | `packages/tui/src/routes/session/index.tsx` |

## Verification

- On `cadcda5fbc`, on hania-arch with `--timeout 60000`: `bun test test/session/prompt.test.ts` 216 pass, 2 fail; compaction and message-v2 127 pass; pause and approved-action 96 pass; pause-refusal and async-snapshot 14 pass; pause-contention and pause-list-bound 2 pass. The two failures have limits of their own and came at load 49: "a plugin tool that never finishes..." (30 s), and "cancel with queued callers...", which waits 5 s for a first response, fails the same way on `2f68903fbc` there and passes 10 of 10 on m4max. `bun typecheck` clean in `packages/opencode`.
- On `2f68903fbc`: `prompt-delivery.test.ts` and `queued-prompt-order.test.tsx` in `packages/tui` 33 pass.
- Each fix after the first review was taken out again to see its test fail.
- `cadcda5fbc` in a real `opencode serve` from source, on a scratch home and a fake provider: a prompt queued behind a tool step, then an automatic compaction or `/compact`, a pause, `kill -9`, a restart and an unpause. The prompt was answered in both. The interrupted work went on after the automatic compaction, not after `/compact`. On `eed6bb5421` the prompt was only summarized in both.
- Manual surface: not yet tried in a real tab.

## Timeline

- 2026-12-22 `ses_d63b75b4fffe55RYk6tGVpL6ds` - initial build, four reviews. Evidence: the commits above.
- 2026-12-26 `ses_d63b75b4fffe55RYk6tGVpL6ds` (branch `prompt-after-rejection`) - a prompt sent after a rejected permission was marked "read mid-turn", because the step before had finished on tool calls. A step with `ended` closes the turn, so the prompt started one (`promptReads`). Seen on vt-1398 in a real tab, gone in one from source. In the same tabs on vt-1398: model matching, order, takeover, failed compaction, rejection, find by message ID, `/editor`, retry and Unqueue over an image behave as recorded.
- 2026-12-30 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2026-12-30-first-prompt-picks-and-records.md) - branch `notice-agent-ran`.

## Current maintenance notes

- `queued_prompts_match` needs an entry in opencode-tools' `_lib/opencode-v2-config/derive.ts` (`droppedServer`), then `_lib/opencode-config-knobs/regenerate.ts`.

Later: `9be0e49c02` keeps the footer from naming a change when only an unset variant differs (the server sends it as null). `8d6b89b7a8` makes that footer follow `agent_display.notices`, with full names when both sides would otherwise read the same.
