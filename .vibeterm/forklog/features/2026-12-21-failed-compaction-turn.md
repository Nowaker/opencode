# A turn goes on when its compaction fails

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `failed-compaction-turn`, `compaction-killed-summary`
- First local commit: `599ab6280a`
- Current local commit(s): `599ab6280a`, `26e1d0bf51`, `238e0bc7f0`, `aea4939763`, `eaeee8f91b`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none.

## Original request

Damian, to [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds):

> my session ses_d6467fdc0ffeY32nimoecUgT9m just got borked with context overflow. it kept going too long, and then failed to autocompact itself. why? why did context go above threshold, and it failed?
> opus 5.6 model is new. i jsut started using it. does it lack proper context compaction triggers or what?
> create an urgent P0 fix, implement, deploy everywhere asap, if the cause is known and easy.

This entry covers one part of that request: what happens to the turn, and to the prompts waiting behind it, once a compaction has failed.

## Goals

- A failed compaction never drops a prompt: the turn takes its next step, or the prompt gets an error saying it was not answered.
- Failed compactions do not repeat without a step in between.
- The same holds after a pause, a no-account park, or any other new run.

## Non-goals

- Making the compaction itself succeed.
- Trying a failed manual `/compact` again at rest when no prompt waits.

## Rationale and constraints

- A failed compaction ended the turn it cut into, and the prompts read by then were never picked up again. On 2026-12-21 a session over the threshold failed every compaction, and 11 prompts in 22 minutes got one or two steps, or none, and no answer.
- A failed compaction changes nothing in the conversation, so the loop leaves out the request and its failed summary and takes the next step. It compacts again halfway between where it failed and the model's limit. At or past the limit a step must run first, and only the provider refusing that step leads to another compaction.
- That threshold belongs to the model that failed. A switch to a model with a smaller context starts over, and so does a compaction that succeeds.
- Which attempts are over is read from stored history, not kept in the run: a first version kept it in the run, and an unpause then took the failed summary for the answer and dropped the prompt.
- A new run tries to compact once more before it goes on without it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `599ab6280a` | 2026-12-21 | the turn goes on after a failed compaction; a step the provider refused for its size gets an error on its prompt, and the prompts behind it run | `compactAgainAt` (`packages/opencode/src/session/overflow.ts`); `endWithError` and the compaction branch of `runLoop` (`prompt.ts`) |
| `26e1d0bf51` | 2026-12-22 | no repeat at or past the limit; a prompt behind a failed manual compaction is answered; a pending overflow compaction that fails says so; the threshold belongs to its model; the error is published as `Session.Event.Error` | `promptWaits`, `latestWork` (`prompt.ts`) |
| `238e0bc7f0` | 2026-12-22 | failed attempts are left out by stored history, so pause, park and unpause keep the prompt | `MessageV2.withoutSettledCompactions`, `MessageV2.isAfter` (`message-v2.ts`); its uses in `runLoop` and both unpause-with-selection checks |
| `aea4939763`, `eaeee8f91b` | 2026-12-22 | a process killed while writing a summary no longer ends the interrupted turn: a summary that failed or never finished does not count as the newest step, and a request is over when its newest attempt failed and none succeeded | `latestWork` (`prompt.ts`); `MessageV2.withoutSettledCompactions` |

## Verification

- Landing, on the cherry-picked tree: `bun test test/session/prompt.test.ts -t compaction` - 19 pass, 0 fail. The three patch-ids equal the reviewed commits, and nothing outside `packages/tui`, `packages/web` and the forklog differs from the reviewed tip `ab992aaf62`.
- Reported by `ses_d63b75b4fffe55RYk6tGVpL6ds` on `ab992aaf62`: prompt 149 pass and 1 fail ("a plugin tool that never finishes is ended at its declared limit", which also fails on `22ba1e664d`); compaction 71, pause 86, pause-refusal 8 and message-v2 54 pass; typecheck clean.
- Reviewed by oracle: [`ses_d6259e122ffeBgC84Soiysnr0T`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6259e122ffeBgC84Soiysnr0T), then twice more by [`ses_d62350075ffe6I2g3awaUp0u4p`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d62350075ffe6I2g3awaUp0u4p), which accepted it.
- `aea4939763`, `eaeee8f91b`: `bun test test/session/prompt.test.ts -t compact` - 28 pass, 0 fail on the cherry-picked tree; accepted by oracle [`ses_d62350075ffe6I2g3awaUp0u4p`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d62350075ffe6I2g3awaUp0u4p), which compared the filter with its earlier versions over 2,801 sequences of attempts and steps.
- Manual surface: not tried in a real tab before landing.

## Timeline

- 2026-12-21 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - initial build.
- 2026-12-22 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - reviewed and landed.

## Current maintenance notes

- `withoutSettledCompactions` must keep its `!info.error` guard: a summary without an error may still be running.
- Anything that needs to see a canceled compaction must account for this filter, which drops the canceled request once a newer step has finished.
- Known gap: no test covers how the note of a chosen-cut compaction counts the attempts that were left out.
