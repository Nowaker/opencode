# A command's output reaches the model whole

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `shell-output-tail`
- First local commit: `c333ed1a3b`
- Current local commit(s): `c333ed1a3b`, `07993323db`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Release note

- The model sees the last 50 KB of a large output, also when a short line follows a large piece. Before, it could be that line alone.
- A command's output no longer stops arriving by chance, which made the call hang until its time limit.

## Original request

A user's report on our upstream pull request [#73622](https://github.com/anomalyco/opencode/pull/73622#issuecomment-8012034795); the forks coordinator asked on 2026-12-30 to reproduce it on the fork and to fix what is real.

## What was real

| Suspect | On the fork | Evidence |
|---|---|---|
| Whole pieces are dropped from the end that is shown | Yes | Eight commands, 3,840 runs: up to 365 of 400 runs of one showed too little, the least 5 bytes of 219 KB. After the fixes 0 of 7,200 |
| A taker of Effect's queue misses a message | Yes, rare at the normal budget | With 4 to 160 operations before a yield, 7 of 628 calls hung until their limit. After the fix 0 of 1,884 |
| The reader falls behind on hundreds of small pieces | No | The saved file was complete in all 3,840 runs before the fixes, also with updates that take 5 ms each: here they don't hold up the reader |

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `c333ed1a3b` | 2026-12-30 | A piece goes only while the rest still fills what is shown | `onChunk` in `packages/opencode/src/tool/shell.ts` |
| `07993323db` | 2026-12-30 | A taker looks again when it registers | `awaitTake` in `patches/effect@4.0.0-beta.83.patch` |

## Verification

- `shell.test.ts`, "shows the same end of a large output when it arrives as ...": two of four cases red before.
- `packages/core/test/effect/queue-wakeup.test.ts`: five of six red without the patch; the sixth holds that a taker still waits for as many messages as it asked for.

## Timeline

- 2026-12-30 [`ses_d5e1871a6ffeFMW9nm2j0ecrSn`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d5e1871a6ffeFMW9nm2j0ecrSn) reproduced and fixed it.

## Current maintenance notes

- effect 4.0.0-rc.118 is the first version with the queue fix. After a bump, drop that part of the patch and keep the test.
