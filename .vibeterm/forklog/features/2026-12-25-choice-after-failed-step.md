# A failed step passes the model chosen in an unpause on to the prompt behind it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/model-choice-after-failed-step`
- First local commit: `4853b704c3`
- Current local commit(s): `4853b704c3`
- Upstream base when introduced: `3220680687` (fork)
- Last checked against upstream: TBD

## Original request

Found while building this request of 2026-12-25, in `ses_d53094934ffelXtLzkvjBJnk5j`:

> errors from anthropic about cybersecurity should auto-switch a model to the relevant anthropic-cybsersec/ and repeat the request.

## Goals

- An unpause names an agent and model while a step is still running. If that step then fails, the prompts that waited behind it run on the chosen agent and model.
- A newer unpause replaces an older choice, also when it comes just as the next run begins.
- The choice ends with the run that looks at it, a newer choice, a Stop, or the session coming to rest. No later prompt gets it.

## Non-goals

- A step that Meridian's routing refuses. It takes the park way out and pauses the session, and hands no choice on.
- A prompt sent after the unpause on another model, before the step fails: it is read together with the waiting prompt, is the last of the two, and the choice is dropped. The same happens when the step succeeds. Known gap.

## Rationale and constraints

- The failed run ends before it reads what waits behind it, and the choice was kept on that run. In `ses_e6c8afc49ffeZ3O4KoL4mFrYFE` the prompt behind a refused step ran on its old model on 2026-12-25. The refusals there are errors stored on the reply, not routing refusals.
- A second pause does not list a prompt that an earlier pause held. An unpause with a choice then found nothing to apply it to and dropped it without a word, although a run had just begun. That run now decides.
- Pausing again and lifting that pause without a choice, before the step fails, leaves the first choice in force. An unpause that names nothing takes nothing back.
- A Stop while the choice is being written does not undo that write, as with the handoff to a running step.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `4853b704c3` | 2026-12-29 | The failed run leaves the choice for the run that follows | `LeftSelection` in `src/session/left-selection.ts`; `leaveSelection` and `takeSelection` in `src/session/prompt.ts`; `LeftSelection.rest` in `src/session/run-state.ts` |
| `4853b704c3` | 2026-12-29 | A run that has just begun takes over a choice whose pause names no work | `needsResume` in `clearPause` and `releaseGuarded`, `src/session/prompt.ts` |

## Verification

- The 15 new tests in `test/session/pause.test.ts` and `test/session/prompt.test.ts` - green. Without the fix 6 of them fail; with an earlier version of it, the 2 about the newer unpause.
- Both files in full, before a type-only change to a test helper - 511 pass, 1 skip, 1 fail. The failure ("a prompt held while a finished turn still saves its snapshots is answered after an unpause") ran out of its 10 seconds before its unpause on a loaded machine and passed 3 of 3 alone.
- `bun turbo typecheck` in the pre-push hook - 30 of 30 packages.
- Outside review by `ses_d3f17933affe6G8dyOmqH8wS3T` - clear.
- Manual surface: none yet.

## Timeline

- 2026-12-25 `ses_d53094934ffelXtLzkvjBJnk5j` - first version as a patch, never run.
- 2026-12-29 `ses_d53094934ffelXtLzkvjBJnk5j` - first test run. The step in the tests had not failed at all; with one that does, the second gap showed. Evidence: `4853b704c3`.

## Current maintenance notes

No text conflict shows these when other branches are merged:

- `b606370913` (prompt during a compaction): a moved prompt can stand under another ID than the one in the choice's list. Compare by the surviving prompt.
- `4af24d9e0d` (moving sessions): take the choice before the preferred route is worked out, and set `failed` on its extra ways out of a step too, but not for "unavailable" or "full".
- `63f9a687df` (background calls): it reads `run.nextInput` where this change pins a local `nextInput`. Keep one of the two.
