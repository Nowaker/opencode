# A click on a row that was just rebuilt is no longer lost

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `click-rebuilt-row`
- First local commit: the commit that added this file
- Current local commit(s): the commit that added this file
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: not checked
- Upstream: none

## Release note

- A click or a turn of the wheel right after something on the screen was updated is no longer lost.

## Original request

None from a person. [`ses_d4e08dfe0ffeahK1BX096edaFy`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d4e08dfe0ffeahK1BX096edaFy) reported on 2026-12-29 that the first click in Vibeterm's `id-click-runtime.test.ts` sometimes does nothing. That turned out to be the test: it clicked while OpenCode was still loading, and the chat then moved by a row. This defect was found on the way.

## Goals

- A mouse event that hits a row removed since the last frame goes to what the next frame shows there.
- Mouse events keep their order.

## Non-goals

- A click on something that really moved or went away is not sent after it.
- An element that acts on a press and a release of its own (`onClick`) and is rebuilt between the two still does nothing: the new one never saw the press.

## Rationale and constraints

- An update that rebuilds a row removes the old one at once. The screen and OpenTUI's hit grid keep it until the next frame. A mouse event in between went to the removed row, which has no parent any more, or to nothing, so no handler of the app saw it.
- `18a2ee3543` had only taught a test helper to wait for that frame. The helper clicks at once again.
- The event waits for one frame, as do the mouse events after it. The first one always goes out with the next frame, so a row rebuilt on every frame cannot hold them for good. Keys do not wait.
- Losing the focus drops what waits, as it cancels a press in progress. A handler that throws is reported and ends neither the frame nor the events behind it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| the commit that added this row | 2026-12-30 | a mouse event on a removed renderable waits for the next frame | `holdMouseEvent`, `hitsRemovedRenderable` and `releaseHeldMouseEvents` of `CliRenderer` in both chunks of `patches/@opentui%2Fcore@0.4.5.patch`, called from `handleStdinEvent` and at the end of `loop` |

## Verification

- `test/ui/click-rebuilt-row.test.tsx`: a click, a release and a wheel turn on a row rebuilt since the last frame, focus lost while a press waits, and a handler that throws. All five fail without the change they are for.
- All of `packages/tui`: 2,214 pass, 0 fail.

## Timeline

- 2026-12-30 [`ses_d8364b730ffe2xuuSleKn2rg0g`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d8364b730ffe2xuuSleKn2rg0g) - introduced. Two follow-ups from an outside review: lost focus and throwing handlers.

## Follow-ups

None.

## Current maintenance notes

- An OpenTUI bump must keep the three functions; `test/ui/click-rebuilt-row.test.tsx` fails otherwise.
