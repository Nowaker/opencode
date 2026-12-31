# A change made right after a frame is drawn too

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `redraw-right-after-a-frame`, cut from `9d5eb6ba8c`
- First local commit: this file's introducing commit
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: OpenTUI's `main` on 2026-12-31 schedules its frames in another way, without `updateScheduled`
- Upstream: none. The defect is in OpenTUI 0.4.5 and gone since `v0.6.0`.

## Release note

- The screen no longer stays behind until the next key or event when something changes just as a frame was drawn.

## Original request

TBD - no user prompt. Found by `ses_d6dd076b5ffeeAyAwaXUKx2Iwk` behind one failed run of `copy-modes.test.tsx`, "a drag upwards goes on through what scrolls by while output arrives", which waited 15 s for lines that had arrived.

## Rationale and constraints

- `activateFrame` of `CliRenderer` awaited `loop()` and cleared `updateScheduled` after it. When `loop()` ends, `rendering` is false already, but `updateScheduled` is still set until the `await` goes on. A redraw asked for in between was neither taken by the frame nor scheduled: it was dropped.
- What waits for a frame runs in exactly that gap. With nothing else to draw, the change stayed invisible until the next redraw; an animation, a key or an event hid it.
- `updateScheduled` is cleared before the frame now. The frame takes the requests made while it is drawn, as before, and one made after it schedules the next.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| this file's introducing commit | 2026-12-31 | a redraw asked for right after a frame is not dropped | `activateFrame` of `CliRenderer` in both chunks of `patches/@opentui%2Fcore@0.4.5.patch` |

## Verification

- `test/ui/redraw-after-frame.test.ts` fails without the patch. Without it, 20 of 20 changes made right after a frame stayed invisible.
- In the test that had failed, the redraw is asked for in that gap: `rendering` false, `updateScheduled` true, no animation running. The failure itself was seen once and could not be provoked in 53 repeats.

## Timeline

- 2026-12-31 [`ses_d6dd076b5ffeeAyAwaXUKx2Iwk`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6dd076b5ffeeAyAwaXUKx2Iwk) - introduced.

## Current maintenance notes

- OpenTUI `v0.6.0` is the first release without the fault, `v0.5.17` still has it (read by `ses_d63d4bd4cffe1wuhnRs1HsBQAu`'s reviewer). A bump to an older one than `v0.6.0` must keep this change; `test/ui/redraw-after-frame.test.ts` fails otherwise.
