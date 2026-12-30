# A command's output reaches the model whole

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `shell-output-tail`
- First local commit: `c333ed1a3b`
- Current local commit(s): `c333ed1a3b`, `07993323db`, `d77ebd857d`, `d8fb833fa1`, `f6b8cc95e7`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Release note

- The model sees the last 50 KB of a large output, also when a short line follows a large piece. Before, it could be that line alone.
- A command's output no longer stops arriving by chance, which made the call hang until its time limit.

- The end of a line longer than 50 KB is shown, with a sentence that it is cut. Before, the model read "(no output)".

## Original request

A user's report on our upstream pull request [#73622](https://github.com/anomalyco/opencode/pull/73622#issuecomment-8012034795); the forks coordinator asked on 2026-12-30 to reproduce it on the fork and to fix what is real.

## What was real

| Suspect | On the fork | Evidence |
|---|---|---|
| Whole pieces are dropped from the end that is shown | Yes | Eight commands, 3,840 runs: up to 365 of 400 runs of one showed too little, the least 5 bytes of 219 KB. After the fixes 0 of 7,200 |
| A taker of Effect's queue misses a message | Yes, but never seen at the normal budget | With 4 to 160 operations before a yield, 7 of 628 calls hung until their limit. After the fix 0 of 1,884 |
| An offer to Effect's queue misses a taker (found in the review) | Yes, but never seen at the normal budget | With 3 to 160 operations before a yield, 6 of 948 merges still hung with the takers alone fixed, and none after both |
| A line longer than what is shown disappears (found in the review) | Yes, always | `head -c 150000 /dev/zero \| tr '\0' a; echo` gave "(no output)" |
| The reader falls behind on hundreds of small pieces | No | The saved file was complete in all 3,840 runs before the fixes, also with updates that take 5 ms each: here they don't hold up the reader |

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `c333ed1a3b` | 2026-12-30 | A piece goes only while the rest still fills what is shown | `onChunk` in `packages/opencode/src/tool/shell.ts` |
| `07993323db` | 2026-12-30 | A taker looks again when it registers | `awaitTake` in `patches/effect@4.0.0-beta.83.patch` |
| `d77ebd857d` | 2026-12-30 | It goes only while the rest is more than what is shown, so the first line is never the rest of one | the same |
| `d8fb833fa1` | 2026-12-30 | A line that doesn't fit fills the room with its end when more than half would stay empty | `packages/opencode/src/tool/tail.ts` |
| `f6b8cc95e7` | 2026-12-30 | An offer looks again when it registers | `offerAll` and `offerRemainingSingle` in the patch |

## Verification

- `shell.test.ts`, "shows the same end of a large output when it arrives as ...": two of four cases red before.
- `packages/core/test/effect/queue-wakeup.test.ts`: five of six red without the patch; the sixth holds that a taker still waits for as many messages as it asked for.

- The same file, "a queue's offer": four of four red without the second part of the patch.
- `shell.test.ts`, "two pieces, the second exactly what is shown" and "shows the end of a line that is longer than all that is shown": four red before.

## Timeline

- 2026-12-30 [`ses_d5e1871a6ffeFMW9nm2j0ecrSn`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d5e1871a6ffeFMW9nm2j0ecrSn) reproduced and fixed it.

- 2026-12-30 [`ses_d3a0adb81ffeHTKcNzq6lvIRc6`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d3a0adb81ffeHTKcNzq6lvIRc6) reviewed it and found the offering side, the cut first line and the long line.

## Current maintenance notes

- effect 4.0.0-rc.118 is the first version with both queue fixes: [#8472](https://github.com/Effect-TS/effect/pull/8472) for takers and [#8412](https://github.com/Effect-TS/effect/pull/8412) for offers. The patch has nothing of our own for the queue. After a bump, drop that part of the patch and keep the test.
