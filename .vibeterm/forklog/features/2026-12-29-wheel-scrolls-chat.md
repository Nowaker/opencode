# The wheel over a tool call always scrolls the chat

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `running-call-wheel`
- First local commit: the commit that added this file
- Current local commit(s): the commit that added this file
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: not checked
- Upstream: none

## Release note

- The wheel over a running tool call scrolls the chat. Before, a long command could scroll its own text inside a box of a few rows.
- A running command looks like a finished one: the same rows, and where `tool_input.collapse` sets a limit, folded from the start with **Click to expand**. Its spinner stands in the place of the `$`.

## Original request

Damian, 2026-12-29, about a running `bash` call on m4max, relayed verbatim by coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> weirdest thing in session on m4max. it's not collapsible. rather it captured my toubar scroll to scroll its content down! scroll up doesn't work in there. only down. the box was 5 lines while it was running, just scroll worked (only down). it's no longer like that after it finished.

## Goals

- Up and down on the wheel scroll the chat wherever the pointer is, whatever the layout does to the text under it.
- A running command has the rows it keeps when it ends, also when it fails before its first output.
- A running command is folded before its first output too, where `tool_input.collapse` sets a limit. The default is no limit.

## Non-goals

- A command that waits for permission shows whole, as text without a box, also while another request of the session is answered first. The one being asked about is in the warning color. A refused command shows the same way.
- Sideways scrolling of a diff that does not wrap (`diff_wrap_mode`) stays with the diff.
- A text in no scroll box still scrolls itself.

## Rationale and constraints

- OpenTUI's `TextBufferRenderable` scrolls its own text whenever it has fewer rows than it needs. Until `7fd44e7a1c` the running command shared a row box with its spinner, which `ClippedRows` gave 5 rows for a script of 35. At 80 columns the box was measured in full, at 200 it was not. With the chat at its end, scrolling down moved only the script; scrolling up moved the chat along with it.
- `7fd44e7a1c` cured the one layout. The next squeezed text would have brought it back, so a text inside a scroll box now leaves up and down to that box.
- The spinner covers the "$" instead of standing beside the command. Beside it, every line was indented by two columns and wrapped anew when the call ended.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| the commit that added this row | 2026-12-29 | a text in a scroll box never takes the vertical wheel | `handleScroll` of `TextBufferRenderable` in both chunks of `patches/@opentui%2Fcore@0.4.5.patch`; it finds the box by `verticalScrollBar` |
| the commit that added this row | 2026-12-29 | one text for a running and a finished command; folded before the first output | `Shell`, `ShellCommand` in `routes/session/index.tsx` |
| the commit that added this row | 2026-12-29 | after an outside review: a command whose request waits behind another no longer looks as if it runs; a call that fails before its first output keeps its box | `boxed` in `Shell`, `useAsksPermission`, `refusedCall` in `routes/session/index.tsx` |

## Verification

- In a real terminal, a tmux client on a PTY with wheel reports sent through it, over a running `bash` call with a script of 33 lines, at 80 and 200 columns. The installed `1.19.6-vt-1420` at 200 columns scrolled the script inside its box and offered no **Click to expand**; at 80 columns it did not. This branch scrolled only the chat, up and down, at both widths: with no output, with growing output, and with Find open.
- `test/ui/text-wheel.test.tsx` and `test/routes/session/tool-box.test.tsx`: red without the fix, 42 pass with it.
- A scan of 29 kinds of parts (running, finished and failed calls, reasoning, Markdown) at both widths and three configurations found no text in the chat with fewer rows than it needs. The same scan found the old layout.

## Timeline

- 2026-12-29 [`ses_d8364b730ffe2xuuSleKn2rg0g`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d8364b730ffe2xuuSleKn2rg0g) - introduced, and corrected after an outside review.

## Follow-ups

None.

## Current maintenance notes

- An OpenTUI bump must keep `handleScroll` as patched; `test/ui/text-wheel.test.tsx` fails otherwise.
- Don't put a row box around a text in `ClippedRows`: it is measured no higher than the limit, so nothing seems hidden.
