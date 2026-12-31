# A task interrupted from inside its own step runs its whole cleanup

## Identity

- Status: active until OpenCode uses effect 4.0.0 or newer
- Integration branch: `dev-nowaker`
- Development branch: `effect-interrupt`, cut from `after-build-eight` at `0e35059fd7`
- Upstream: fixed in `effect` 4.0.0; nothing to file in OpenCode

## Release note

- When one part of OpenCode stops another at the very moment that one wakes it up, the stopped part now finishes all it has to store. Before, one step of that could be skipped, and what it was storing was lost.

## Original request

None from a person. Found by `ses_d63614081ffe82fwaUbRl4Y8KI` on 2026-12-31 while testing an ESC between a summary and its request to go on: the write failed with `UNIQUE constraint failed: event.aggregate_id, event.seq`, because the read of the last number had given nothing without ever being sent.

## Rationale and constraints

- `effect` 4.0.0-beta.83 runs the cleanup of an interrupted fiber at once, also when the interrupt comes from inside a step of that fiber: the step completes a Deferred, whoever waited goes on in the same moment and interrupts it. When the cleanup then waits for anything, control returns to that old step, which takes the next entry off the stack. It belongs to the cleanup, whose `yield*` gives `undefined` without having run.
- An ESC or a Stop over HTTP comes in a turn of the event loop of its own and is not affected. No loss outside of tests is known.
- The change is the part of effect 4.0.0 for this (`_running`, `_deferredInterrupt`, `deferredInterruptCont`), fitted to beta.83: such an interrupt waits until the step is over. A version bump would bring far more than this.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| the commit that adds this file | 2026-12-31 | see the release note | `patches/effect@4.0.0-beta.83.patch`, `dist/internal/effect.js` and `src/internal/effect.ts`; `packages/core/test/effect/interrupt-own-step.test.ts` |

## Verification

- The six cases fail without the patch and pass with it. `packages/core/test/effect` passes whole, 81.

## Current maintenance notes

- `bun install --frozen-lockfile` has to run before a test or a build. Check: `grep -c _deferredInterrupt packages/core/node_modules/effect/dist/internal/effect.js` must not say 0.
- Drop this part of the patch with the move to effect 4.0.0 or newer; the test stays.
