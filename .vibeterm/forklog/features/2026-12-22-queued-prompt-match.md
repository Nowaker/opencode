# A running turn reads queued prompts on its own model

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `queued-prompt-match` (on `compaction-prompt-takeover` `427bc611ba`)
- First local commit: `df3c108d5c`
- Current local commit(s): `df3c108d5c`, `e29e2df227`, `5490c509e5`, `458c013ae1`, `c529420b3a`, `f890611bb8`, `aba5fa52f2`, `3444e7438c`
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
- A prompt queued before a compaction is no longer lost in the summary when it waited through a step or a pause came in between.

## Goals

- `queued_prompts_match: "model" | "profile"`, default `"model"`, sets which prompts a turn reads with `queued_prompts: "next_step"`.
- The transcript shows the agent and model a prompt ran on, with the ones it asked for crossed out when they lost.
- A queued prompt is always answered, never only summarized.

## Non-goals

- `queued_prompts: "turn_end"` keeps its behavior; the match setting does not apply to it.

## Rationale and constraints

- One rule decides whose prompt interrupted work goes on with: the newest waiting one on the model the work ran on, else the oldest. The summary's continuation, the one owed after a cancel, the restamp of a stored one and the turn's history share it, as any two that disagree separate a prompt from the work it continues.
- The model the work ran on is not that of the last step: a summary can run on another model.
- A prompt goes after the steps that ran without it for the model only. A compaction cuts the history as it is stored.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `df3c108d5c` | 2026-12-22 | Setting and match rule; docs and SDK | `queued_prompts_match` in `packages/core/src/v1/config/config.ts`; `projectTurnHistory` in `packages/opencode/src/session/prompt.ts` |
| `e29e2df227` | 2026-12-22 | TUI shows what a prompt ran on beside what it asked for | `packages/tui/src/routes/session/prompt-delivery.ts` |
| `5490c509e5`, `458c013ae1` | 2026-12-22 | A prompt goes after the steps that ran without it | `placeWhereRead` in `prompt.ts` |
| `c529420b3a`, `aba5fa52f2` | 2026-12-22 | A prompt that waited through a step or a pause stays out of the summary | `queuedPrompts` in `packages/opencode/src/session/compaction.ts`; `stoppedAtTools` in `prompt.ts` |
| `f890611bb8`, `3444e7438c` | 2026-12-22 | The match rule after a compaction | `takerOf`, `readsMidTurn` in `packages/opencode/src/session/prompt-profile.ts`; `settleContinuation` in `compaction-continuation.ts` |

## Verification

- On `3444e7438c`, with the test server fix `e55756001f` applied: `bun test test/session/prompt.test.ts` 211 pass; compaction, message-v2, pause and approved-action tests 223 pass; `prompt-delivery.test.ts` and `queued-prompt-order.test.tsx` in `packages/tui` 33 pass; `bun typecheck` clean in both packages.
- Each fix after the first review was taken out again to see its test fail.
- Manual surface: not yet tried in a real tab.

## Timeline

- 2026-12-22 `ses_d63b75b4fffe55RYk6tGVpL6ds` - initial build, two reviews. Evidence: the commits above.

## Current maintenance notes

- `queued_prompts_match` needs an entry in opencode-tools' `_lib/opencode-v2-config/derive.ts` (`droppedServer`), then `_lib/opencode-config-knobs/regenerate.ts`.
