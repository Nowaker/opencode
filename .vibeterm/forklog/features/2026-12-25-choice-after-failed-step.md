# A failed step passes the model chosen in an unpause on to the prompt behind it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/model-choice-after-failed-step`, `fix/moved-prompt-keeps-choice`, `fix/waiting-prompt-choice-follow-up`
- First local commit: `4853b704c3`
- Current local commit(s): `4853b704c3`
- Upstream base when introduced: `3220680687` (fork)
- Last checked against upstream: TBD

## Original request

Found while building this request of 2026-12-25, in `ses_d53094934ffelXtLzkvjBJnk5j`:

> errors from anthropic about cybersecurity should auto-switch a model to the relevant anthropic-cybsersec/ and repeat the request.

## Goals

- An unpause names an agent and model while a step is still running. If that step then fails, the prompts that waited behind it run on the chosen agent and model.
- The same holds when the step ends the turn without an error, as after a rejected permission.
- A prompt sent on the old model after the unpause takes nothing from the one that waited: that one is answered first, as chosen, and the later one on its own model.
- A newer unpause replaces an older choice, also when it comes just as the next run begins.
- The choice ends with the run that looks at it, a newer choice, a Stop, or the session coming to rest. No later prompt gets it.

## Non-goals

- A step that Meridian's routing refuses. It takes the park way out and pauses the session, and hands no choice on.

## Rationale and constraints

- The failed run ends before it reads what waits behind it, and the choice was kept on that run. In `ses_e6c8afc49ffeZ3O4KoL4mFrYFE` the prompt behind a refused step ran on its old model on 2026-12-25. The refusals there are errors stored on the reply, not routing refusals.
- A second pause does not list a prompt that an earlier pause held. An unpause with a choice then found nothing to apply it to and dropped it without a word, although a run had just begun. That run now decides.
- Pausing again and lifting that pause without a choice, before the step fails, leaves the first choice in force. An unpause that names nothing takes nothing back.
- A compaction, and canceled work taken up again, store the prompts behind them under new IDs. The choice is compared with where a prompt is stored now, through the session's moved-prompt aliases.
- A Stop while the choice is being written does not undo that write, as with the handoff to a running step.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `4853b704c3` | 2026-12-29 | The failed run leaves the choice for the run that follows | `LeftSelection` in `src/session/left-selection.ts`; `leaveSelection` and `takeSelection` in `src/session/prompt.ts`; `LeftSelection.rest` in `src/session/run-state.ts` |
| `4853b704c3` | 2026-12-29 | A run that has just begun takes over a choice whose pause names no work | `needsResume` in `clearPause` and `releaseGuarded`, `src/session/prompt.ts` |
| "keep the choice of a moved prompt", the commit that adds this row | 2026-12-29 | A prompt stored under a new ID keeps the choice made for it | `storedNow` in `src/session/prompt.ts` |
| "a waiting prompt keeps its choice", the commit that adds this row | 2026-12-29 | Every end of a run hands an unread choice on, and the choice goes to the newest unanswered prompt it was meant for | `leaveSelection` and `meantIn` in `src/session/prompt.ts` |
| "read a choice that blocked a request", the commit that adds this row | 2026-12-29 | A switched session whose next request was held back by an unpause with a choice goes on as chosen, instead of stopping in the middle of its turn | the `blocked` outcome in `src/session/prompt.ts` |

## Verification

- The 15 new tests in `test/session/pause.test.ts` and `test/session/prompt.test.ts` - green. Without the fix 6 of them fail; with an earlier version of it, the 2 about the newer unpause.
- Both files in full, before a type-only change to a test helper - 511 pass, 1 skip, 1 fail. The failure ("a prompt held while a finished turn still saves its snapshots is answered after an unpause") ran out of its 10 seconds before its unpause on a loaded machine and passed 3 of 3 alone.
- `bun turbo typecheck` in the pre-push hook - 30 of 30 packages.
- Outside review of `4853b704c3` by `ses_d3f17933affe6G8dyOmqH8wS3T` - clear.
- The two tests of a moved prompt - red on the merge `de0e95f096`, green with the change after it.
- The five tests of a later prompt and of a rejected permission - red on `d946b1799e`, green with the change after it.
- The two tests in `test/session/auto-switch-v1-matrix.test.ts` of a choice made while a request is put together - red without the change: the turn stopped after its tool calls, unanswered and not paused.
- Manual surface: none yet.

## Timeline

- 2026-12-25 `ses_d53094934ffelXtLzkvjBJnk5j` - first version as a patch, never run.
- 2026-12-29 `ses_d53094934ffelXtLzkvjBJnk5j` - first test run. The step in the tests had not failed at all; with one that does, the second gap showed. Evidence: `4853b704c3`.

## Current maintenance notes

- `63f9a687df` (background calls) reads `run.nextInput` where this change pins a local `nextInput`. Keep one of the two when it is merged; no text conflict shows it.
