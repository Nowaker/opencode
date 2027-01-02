# A tool call and its output are one box

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `copy-modes`, `actions-drag`
- First local commit: `7fd44e7a1c`
- Current local commit(s): `7fd44e7a1c`, `032188c326`, `09d5980f39`, `b00d2c0645`, `3bc2b916a9`, `8967546a77`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: not checked
- Upstream: none

## Release note

- A tool call and its output are drawn as one box again, with the time and **[ actions ]** once at its end. **Send to background** stands at the end of the box while a command runs.

## Original request

Damian, 2026-12-27, relayed verbatim by coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> you can't see it via ^C^V but "not http's:" is in a seaprate box, not combined with its owned tool call.
> can't tell 100% if it belongs to the one above or elsewhere.

## Goals

- One bar, one background that lights up as a whole, one blank line between the parts. Error, time and actions stand once, at the end.
- Each part expands and collapses on its own. A click on the call opens both, as before.
- A part Chat visibility hides leaves its label in the box, so an output shown alone names its tool.
- The text a person reads does not move when a call ends.

- A file preview opened from a read or a search is in the box of its call too. That changed: before, it was a block of its own under the line.

## Non-goals

- Blocks without output look as before: subtask rows, todos, questions, read and grep while their preview is closed, glob and web lookups, skill, execute, bash that finished without output metadata, waits for permission or was refused (since 2026-12-29 one that runs or failed is in a box from the start), write without diagnostics, and plugin tools drawn as one line.

## Rationale and constraints

- `c046f1f9b4` split a call and its output into two blocks so the filter could hide either. They stay two entries of the transcript, because the scroll anchor, block navigation and Find address the output by its own row. `ToolBoxProvider` only makes them stack without a gap.
- The last row exists from the first output on. The time and **Send to background** under the command, as before, would leave that place when the call ends and move the output up.
- On a narrow row the message ID gives way first, then the time, then the stopwatch; the hint and the button stay whole.
- `useBashBackground` belongs to the call rather than the button, which changes place when the first output arrives. It exists only while the command runs: each one is a keymap layer and a question to the owner, and a chat has hundreds of finished commands.
- `InlineToolRow` stays the same renderable when the box comes around it. Drawing it anew ended a selection that had begun on the line.
- The label of **Send to background** can't be selected, like **[ actions ]**: it is a button. Its mouse-down prevents the default, or OpenTUI begins a selection there and a drag from it copies the output it passes.
- In a clipped box a row box is measured no higher than the limit, so a cut running command reported nothing hidden. Since 2026-12-29 the spinner is drawn over the "$" of the command, see [the wheel over a tool call](./2026-12-29-wheel-scrolls-chat.md).

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `7fd44e7a1c` | 2026-12-27 | one box per call; a cut running command offers **Click to expand** | `ToolBoxProvider`, `ToolBoxPiece`, `ToolBoxLines`, `ToolBoxEnd`, `BlockTool`, `InlineTool` in `routes/session/index.tsx`; `frame` of `TranscriptDisclosure` |
| `032188c326` | 2026-12-27 | a test's screen has room for four boxes | `in-text-time-tool.test.tsx` |
| `09d5980f39` | 2026-12-27 | **Send to background** in the last row | `useBashBackground`, `BashBackgroundButton` in `bash-background-action.tsx`; `ToolBoxControls` |
| `b00d2c0645` | 2026-12-28 | after review: a drag from a plugin tool's line survives its output, the button is no text and exists only for a running command | `frame` of `InlineToolRow`; `background` in `Shell`; `kept` in `ToolBoxProvider`; `toolFooterShows` |
| `8967546a77` | 2026-12-29 | a drag that begins on **[ actions ]** copies nothing, like one from **Send to background** | `ActionsButton` in `routes/session/index.tsx` |

## Verification

See the [session record](../sessions/2026-12-27-copy-modes-tool-box.md).

Later changes to `tool-box.test.tsx`, test only, each for a row that moves a frame late:

- `bed5660409` (2026-12-28): the test that the output does not move waits for the hint that the command is cut before it reads the screen.
- `b2ffb0d281` (2026-12-28): the **Send to background** test waits for that hint too. It pushes the button down two rows, and the test pressed where the button had been.
- `a1b0960d36` (2026-12-28): the file preview test clicks once the rows below the folded preview have settled; a press and its release could land on two rows.

## Timeline

- 2026-12-27 [`ses_d463a755effeU7X1RHV7y8gnde`](../sessions/2026-12-27-copy-modes-tool-box.md) - introduced. Evidence: the commits above; `test/routes/session/tool-box.test.tsx`.
- 2026-12-28 same session - corrected after an outside review. Evidence: `b00d2c0645`; after a second one: `3bc2b916a9`.
- 2026-12-29 [`ses_d463a755effeU7X1RHV7y8gnde`](../sessions/2026-12-29-actions-drag.md) - the same fix for the drag from **[ actions ]**. Evidence: `8967546a77`.

## Follow-ups

- **[ actions ]** of an edit takes back the message, not that one edit. Older than this box.

## Current maintenance notes

- A tool with a call and a block of output wraps both in `ToolBoxProvider` and tells it whether the output shows and whether that ends in a hint.
