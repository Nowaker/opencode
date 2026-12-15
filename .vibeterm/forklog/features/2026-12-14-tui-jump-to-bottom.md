# A go to bottom line while the transcript is scrolled up

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/tui-ui-batch`
- First local commit: `654995e2d3`
- Current local commit(s): `654995e2d3`
- Upstream base when introduced: `dev-nowaker` at `0976097edf`, upstream `v1` merge-base `006d837c50` (v1.19.5)
- Last checked against upstream: `006d837c50`

## Original request

> tui: when i'm scrolled up, there is no indication there is new content below. i think we need some indicator like [>> pointing down] go to bottom [>> pointing down] button, maybe showing in the very bottom left of the chat log, floating over content; or in that empty divider line between prompt field and chat log.

## Goals

- While the transcript is scrolled up, a clickable `⇊ go to bottom ⇊` line with the `messages_last` key shows on the empty row between the transcript and the prompt.
- Once the session writes anything after the reader left the bottom, it reads `⇊ new output below · go to bottom ⇊` in the accent color.
- A click or `messages_last` goes to the bottom (remembering the place for `messages_first`, as the key always did); the line disappears there.
- `tui.json` `transcript.jump_to_bottom` (default `true`) turns it off.

## Non-goals

- No change to sticky scrolling, the scroll anchor or `keep_scroll_on_submit`.

## Rationale and constraints

- The divider row was chosen over a floating bottom-left badge: it is always empty, so the line never covers a transcript row, and it sits where the eye already goes before typing.
- The scroll position is read in a renderer frame callback, once per drawn frame, so wheel, keys, drags and streamed output all update it without listeners on each; `message.part.delta` / `message.part.updated` for the shown session mark new output.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `654995e2d3` | 2026-12-14 | Line, new-output mark, `jumpToLast` shared with `session.last`, knob, docs, test | `routes/session/index.tsx` `JumpToBottom`, `readScroll`; `config/index.tsx` `Transcript.jump_to_bottom` |

## Verification

- `bun test test/routes/session/jump-to-bottom.test.tsx` (packages/tui) - 3 pass: shown when scrolled up and gone after `session.last`; marked after a `message.part.updated`; hidden with the knob off.
- `bun typecheck` (packages/tui) - exit 0.
- Manual surface: source TUI in scratch XDG on a throwaway tmux socket, fake provider streaming 150 lines; PageUp twice while streaming showed `⇊ new output below · go to bottom ⇊  ctrl+alt+g` on the row above the prompt; a mouse click there and `ctrl+alt+end` each returned to the bottom and hid it; scrolled up after the turn ended it read `⇊ go to bottom ⇊`.

## Timeline

- 2026-12-14 [`ses_d883f096effe4iXcrVTCtGFo2k`](../sessions/2026-12-14-tui-ui-batch.md) - initial build. Evidence: `654995e2d3`.

## Current maintenance notes

- Seams: `JumpToBottom` absolute at `bottom={-1}` inside the box wrapping the session `scrollbox`; `renderer.setFrameCallback(readScroll)`.
