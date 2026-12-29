# A long prompt keeps the chat visible

## Identity

- Workday: 2026-12-28
- Session: `ses_d447e4b30ffeFTfT1bGTN6ZwN7`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/prompt-keeps-chat-visible`; `fix/drag-from-chat-keeps-caret` on top of it
- Upstream base: `f5019b302d`
- Source result commit(s): `cd4432e8a8`, `b8a8939518`, `9c9d0e1649`, `235f0d8816`
- Forklog commit: this file's introducing commit

## User requests

Damian, 2026-12-14 (`msg_276e08614001cr1cxKAa6w37ud`), relayed verbatim by the forks coordinator, [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> this prompt i am typing now just got so large i don't see ANY chat log. there is no max-height for prompt field size here. heck, when reaching the size of the whole opencode window, typing the prompt conitnues in a glitchy way. i no longer see my text showing as i type, but it moves the block cursor in the last line left to right. it probably gets deliverd, just not showing correctly.and there is no scroll up/down to see the prompt.

## Findings

- The fork's default was already a third of the terminal and at least 6 rows. The chat vanished because `tui.json` had `prompt.max_height: 999`; since 2026-12-28 it is `"50%"` on all machines.
- `1.19.6-vt-1420-f5019b302d` with `"50%"` keeps the last answer visible at 120x40, 120x24, 60x24 and 80x14. With `999` it hides it at all four, and with the default at 80x14.
- The wheel did nothing over one long wrapped paragraph. Over many lines it took the caret along, so the next letter landed in the middle of the text.
- Text that stops showing as it is typed reproduces only with Oh My OpenAgent loaded. Its prompt replaces the session's own through `api.ui.Prompt`, which was not told its room, so at `max_height: 999` it ran past the bottom of the screen. Neither the session of 2026-12-14 nor the first checks here had it loaded; [`ses_d43c188a8ffenV6GHXnJLYDvMh`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d43c188a8ffenV6GHXnJLYDvMh) noticed the missing room in the code.

## Taken from `fix/composer-max-height`

- `6b8445ba1c` parks the caret while the wheel holds the view. `cd4432e8a8` keeps that and scrolls by wrapped rows.
- Left out: its compact layout for terminals of about 9 rows, and its cap at half the column, which also overrode a larger `max_height`.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Prompt start height, percentage sizes and home screen layout](../features/2026-10-12-home-screen-layout.md) | changed: `cd4432e8a8`, `b8a8939518`, `9c9d0e1649` | `layout.test.ts`, `home-layout.test.tsx`, `prompt-wheel.test.tsx`, real tab |

## Review

The outside review of `520e7043a2` found three points, fixed in `b8a8939518`:

- A right or middle click after the wheel dropped the parked caret, and the next letter landed in the middle of the text.
- With text selected, the wheel could leave the cursor drawn outside the box.
- "At least 4 rows, whatever the setting says" is not true in a terminal of about 10 rows. One row to type in comes first.

Asked by the coordinator after the clearance: a drag from the chat into the prompt. It took the caret along, with or without the wheel. The chat has the focus then, so the next letter typed nothing, but the first one after the prompt had the focus again, for example after closing find, landed in the middle of the text. Fixed in `235f0d8816` on `fix/drag-from-chat-keeps-caret`.

## Verification

- `235f0d8816`: `bun typecheck` clean; the whole suite 1770 pass, 1 skip, 0 fail; the new test failed before it. Real tab from source at 120x40 with Oh My OpenAgent's TUI plugin and a 500-word draft, the drag with and without the wheel before it. After find was opened and closed, a letter lands in the middle of the text on `88346201ad` and at the old caret with the fix.
- `9c9d0e1649`: `bun typecheck` clean; the whole suite 1769 pass, 1 skip, 0 fail; the new test failed before it. Real tab from source with Oh My OpenAgent's TUI plugin loaded and a draft longer than the screen, at 120x24, 120x50, 60x24 and 60x50: a branch without the fix shows neither the chat, the end of the draft nor the status line at `999`, and no chat at 60x24 with `"50%"`. With the fix all three are visible at every size, with `999` and `"50%"`.
- `packages/tui`: `bun typecheck` clean; the whole suite 1765 pass, 1 skip, 0 fail. The new tests failed before the change.
- `b8a8939518`: `bun typecheck` clean; the whole suite 1768 pass, 1 skip, 0 fail. The tests of the first two points failed before it. In a real tab at 120x24, a letter typed after the wheel and a right click lands at the old caret, and the cursor is hidden while selected text is wheeled out of view.
- Real tab on a throwaway tmux socket with scratch directories, the TUI run from this branch's source: with `"50%"`, the default and `999`, the last answer and the end of the draft are visible at 120x40, 120x24, 60x24 and 80x14.
- The same tab with an 800-word paragraph at 120x40, 60x40, 120x24, 60x24, 170x40 with the side bar and 80x14, and on the home screen at 120x40 and 60x24: typed letters show as they are typed, the wheel scrolls the paragraph, a letter typed after the wheel lands at the old caret, and a raw paste of 200 lines shows its end. The 80x14 wheel was checked with a pasted 300-word paragraph.

## Build and install

- Not built: the check ran from source.
- Installed artifact: not installed
