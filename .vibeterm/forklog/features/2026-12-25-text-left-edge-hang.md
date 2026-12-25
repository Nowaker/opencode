# Text that starts left of the screen no longer hangs the TUI

## Identity

- Status: active until OpenTUI 0.5.3 or later
- Integration branch: `dev-nowaker`
- Development branch(es): `text-left-edge-hang`
- First local commit: the commit that added this file
- Current local commit(s): the same
- Upstream base when introduced: `e351c93275` (`dev-nowaker`, vt-1398)
- Last checked against upstream: `e351c93275`
- Upstream: fixed natively in anomalyco/opentui#1361 (`2530d19a`, 2026-08-13), first released in v0.5.3.

## Original request

None from Damian. Found while testing the prompt's line in narrow terminals; the forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` asked for the fix as a P2.

## Goals

- A text or an input that starts at a negative column is drawn from the screen's edge on, and never hangs the TUI.

## Rationale and constraints

- OpenTUI 0.4.5's native `drawTextBuffer` skips a glyph only when it lies more than its own width left of the screen (`currentX < -width`), so one in column -1 goes on to an unchecked index. On the first row that faults and the signal handler returns to the same instruction for good, at full CPU. On a lower row the glyph lands at the end of the row above.
- The installed vt-1354 hangs on the home screen at 17 and 18 columns with a long project path, where the layout puts a text there.
- Only buffered text takes this path: `TextRenderable`, inputs, tables and code, also when truncated, centred, clipped or selected. `drawText`, `setCell`, `drawChar`, `fillRect`, boxes with titles and frame buffers were drawn at negative columns too and are not affected.
- `bun patch` cannot change the prebuilt library, so the two JavaScript methods every such draw goes through clip it to the buffer first. The native code checks the clip before the index.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| the commit that added this file | 2026-12-25 | clip buffered text drawn at a negative column | `patches/@opentui%2Fcore@0.4.5.patch` (`OptimizedBuffer.drawTextBuffer`, `drawEditorView`, `clipLeftEdge`) |

## Verification

- `packages/tui/test/ui/text-left-edge.test.ts`: every width from 1 to 40 in each wrap mode, text and inputs, and a wide screen. It hangs until killed without the patch and passes with it.
- Real terminal, home screen in a tmux pane: at 17 and 18 columns the installed vt-1354 takes no typing and a full core; this tree run from source takes typing and idles.

## Timeline

- 2026-12-25 `ses_d8364b730ffe2xuuSleKn2rg0g` - found, traced and patched.

## Current maintenance notes

- On an `@opentui/core` bump to 0.5.3 or later drop `clipLeftEdge` from the patch and keep the test.
