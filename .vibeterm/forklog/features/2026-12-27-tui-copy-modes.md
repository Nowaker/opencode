# Two copy modes: as shown, or as if everything were expanded

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `copy-modes`
- First local commit: `8f2c8726eb`
- Current local commit(s): `8f2c8726eb`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: not checked
- Upstream: none

## Release note

- Copying in the TUI takes what the screen shows and no longer pulls in lines hidden behind **Click to expand**. **Switch copy mode** in the command palette, or `copy_mode` in tui.json, copies collapsed parts in full instead.

## Original request

Damian, 2026-12-27, relayed verbatim by coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> two smaller issues while at it: in ^C^V "CLick to expand" shows together with the content that i see as collapsed at the time of copy (formatting issue) - plus, it copies what's collapsed (this is questionable but it doesn't help reporting issues with what's in view when ^C ^V doesn't copy what's in view - make this configurable [...]

> or maybe make it two copy modes (+ runtime switch to change it for current tui instance):
> 1. copy how the user sees it, with visual clues like click to expand or collapse visible (among other visual-related quirks in other places)
> 2. copy as if everything is expanded for the user (i wouldn't call it 'as ai sees it' because there are UI elements only user sees)

## Goals

- `"shown"` (default) copies what the screen shows, each hint on its own line. Rows and columns cut off by the text's own size or by a box around it stay out, everywhere in the TUI.
- `"expanded"` copies collapsed parts in full, without the hints. A part the selection starts or ends in is copied as shown.
- The toast says how many hidden lines a copy left out.
- The palette command says which mode is on. Its choice lasts until the TUI exits.

## Non-goals

- Text scrolled out of a scroll box is not hidden: it still copies, as a wheel turn during a drag needs.
- Diff line numbers and signs are not text in either mode.
- An unopened file preview of a read or grep call is not collapsed content, so an expanded copy leaves it out.

## Rationale and constraints

- `ClippedRows` hides a command's further rows with `overflow="hidden"` while the text still holds them. The selection took all of its lines and placed them by screen row, so one landed on the hint's row. Collapsed output was the other way round, because its text itself is cut.
- `Selection.getSelectedText(edit)` in the OpenTUI patch clips every renderable to what is drawn, and hands `edit` what is shown, whether the selection covers it all, and how many lines are cut off. The mode itself lives in `ui/collapsed-copy.ts`, not in OpenTUI.
- A renderable whose text is a preview, or a hint that stands for a part of which nothing shows, says what it stands for with `markCollapsed`. That runs only when something is copied.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `8f2c8726eb` | 2026-12-27 | copy modes, setting, palette command, toast | `getSelectedText(edit)`, `shownBounds`, `shownSelection`, `cutSelectionLine` in `patches/@opentui%2Fcore@0.4.5.patch` (bun and node chunks, `lib/selection.d.ts`); `packages/tui/src/ui/collapsed-copy.ts`; `CopyMode` in `config/index.tsx`; `app.toggle.copy_mode` in `app.tsx`; `copyText` of `TranscriptDisclosure`; tui.mdx "Copying collapsed parts" |

## Verification

See the [session record](../sessions/2026-12-27-copy-modes-tool-box.md).

## Timeline

- 2026-12-27 [`ses_d463a755effeU7X1RHV7y8gnde`](../sessions/2026-12-27-copy-modes-tool-box.md) - introduced. Evidence: `8f2c8726eb`; `test/routes/session/copy-modes.test.tsx`, `test/ui/collapsed-copy.test.tsx`.

## Current maintenance notes

- Anything new that collapses or previews text must call `markCollapsed` on the text, and on the hint when nothing else of it shows. A new `TranscriptDisclosure` needs `copyText`.
- Every caller that copies a selection goes through `selectedText`, not `getSelectedText`.
- Vibeterm's row for `copy_mode` is opencode-tools `c26ae6287`, branch `tui-copy-mode-knob`; land it together with this.
