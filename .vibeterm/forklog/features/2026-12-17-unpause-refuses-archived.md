# Guarded unpause refuses an archived session

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch: `fix/unpause-refuses-archived`
- First and current local commit: `3d9fac879f`
- Upstream base: `006d837c50` (`v1.19.5`); development starts at `a493f103a5`
- Last checked against upstream: `006d837c50` (`v1.19.5`)

## Original request

> In the opencode fork (`/Volumes/nwkr-m2pro-projects/forks/opencode`, integration branch `dev-nowaker`, tip d7c6684563 or newer), make a guarded unpause refuse a session that is archived, checked inside the same write transaction as the pause CAS, so an archive committed through the fork's `PATCH /session` handler can never lose a race to a queue release.

## Contract

- `POST /session/:sessionID/unpause` with `expectedPauseAt`, `expectedPauseSource`, or both checks archive and pause identity, records execution, and clears the pause in one write transaction. A selection rewrite joins that transaction unless a step is still streaming. In that case the existing `run.resume` handoff becomes usable after commit and rewrites only a continuation, not an answered prompt or its session model. An archive that commits first, a changed pause, or stale prepared history returns HTTP 409 `PauseChangedError` without clearing the pause, rewriting the held prompt or model, or starting the turn. No pause is restored later.
- `PATCH /session/:sessionID` writes the archive timestamp under the same SQLite writer lock as turn admission. Archive does not revoke an already admitted turn. `time.archived: 0` clears the timestamp to SQL NULL without clearing the pause or starting a turn.
- A parked child polls its own durable pause: on guarded release it cannot see the clear until its execution claim commits. Inherited child releases follow the root commit in separate bounded transactions; an archived child stays paused.
- Send Now refuses an archived session with `409 SendNowRefusedError` and `reason: "archived"`; the check is repeated in the admission write after loading the queued messages.
- Plain unpause and other guarded pause operations, including discard, retain their existing behavior.
- `GET /global/health` reports `"session.unpause.archived-guard.v2": true` when the archive check is enforced in the write that admits the turn, not just when clearing the pause. Vibeterm requires this key to release a queued session and otherwise leaves it held.

## Stable seams

- `SessionPrompt.releaseGuarded` prepares selection, eligible input IDs, and deferred-work history before the lock, then rechecks the pause and the session's durable event sequence inside `SessionPause.mutate`. `Session.recordExecution` and the clear join that transaction. A still-streaming run takes the selection through `run.resume`, whose gate opens after commit. `releaseInherited` and `waitForUnpause` keep the child's clear ordered after its claim without putting the whole tree under one lock. Keep the existing [write-lock bound](./2026-12-17-pause-write-lock-bound.md).
- `SessionHttpApi.update` uses `Session.setArchived` for `time.archived`. `SessionHttpApi.unpause` maps `SessionPause.ChangedError` to the existing 409 response.

## Verification

- From `packages/opencode`: `bun run test test/server/httpapi-session.test.ts -t 'unpause after a racing PATCH archive'`. On parent `a493f103a5`, all three guarded requests returned 200 rather than 409; plain unpause passed. With the fix, all four pass.
- The regression holds the unpause request open while PATCH commits. The guarded cases preserve the held first prompt and make zero model calls. The plain control clears the pause and reaches the test model with the archive timestamp still set.
- The HTTP tests inject PATCH from the committed pause-clear event while the release request is still running. On `5d838a7851` a parked child made a second model call even though unpause returned 409, a guarded selection leaked into the held prompt, and the stale release resurrected a pause over a newer clear. With one commit point, the event sees the new admission stamp and selection already committed, and the later archive cannot undo them. Separate archive-first cases verify 409 without a child retry or selection rewrite.
- `bun run test test/server/prompt-admission.test.ts -t 'owner health advertises'` checks the health key.
- `bun run test test/server/httpapi-session.test.ts -t 'guarded unpause commits admission with the pause clear|unpause after a racing PATCH archive' --timeout 60000` passes all 10 archive cases. The long-history lock-bound test also exercises guarded selection against 3,000 messages and 20 descendants.
- The clean-finish selection regression passes for plain unpause but fails with both pause expectations on `77bf126318`: the answered prompt is rewritten to the new agent and model. Both forms now preserve a cleanly answered prompt and its session selection, and still apply the new selection when the step needs a continuation.

## Timeline

- 2026-12-17: [`ses_d776ee17cffe6XL5C6Gjpe95j2`](https://portal.vibeterm.m2pro.ts.nowaker.net/session/ses_d776ee17cffe6XL5C6Gjpe95j2) implements and verifies the guard in a fork worktree. No binary built or installed.
- 2026-12-21: [`ses_d890e5061ffexOLcrUo9Q5ZafO`](https://portal.vibeterm.m2pro.ts.nowaker.net/session/ses_d890e5061ffexOLcrUo9Q5ZafO) - `16e3e18afe`, test only: the guarded-unpause cases in `httpapi-session.test.ts` get 15 s instead of Bun's default 5 s, because one of them waits up to 15 s for a parked child.
