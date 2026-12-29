# Two copy modes: as shown, or as if everything were expanded

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `copy-modes`
- First local commit: `8f2c8726eb`
- Current local commit(s): `8f2c8726eb`, `99305c25cb`, `3bc2b916a9`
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

- `"shown"` (default) copies what the screen shows, each hint on its own line. Rows and columns of the chat cut off by the text's own size or by a box around it stay out.
- `"expanded"` copies what a person sees after opening a part, never the stored original behind it, and without the hint. A part whose visible text is selected whole is copied in full, also when the drag began at its first character; a part of which only some is selected is copied as shown, hint included.
- The toast says how many hidden lines a copy left out.
- The palette command says which mode is on. Its choice lasts until the TUI exits.

## Non-goals

- Text scrolled out of a scroll box is not hidden: it still copies, as a wheel turn during a drag needs.
- Text outside the chat (dialogs, side bar, prompt) copies whole in either mode, as before.
- The icon and the time of a call drawn as one line are not in its expanded copy while Chat visibility keeps it to a label.
- A subagent task kept to one line copies without its count of tool calls and its duration until its messages are loaded, which opening it does.
- Diff line numbers and signs are not text in either mode.
- An unopened file preview of a read or grep call with nothing on screen for it is not collapsed content, so an expanded copy leaves it out. A closed **File preview** or **Tool output** label is collapsed content, and stands for the text.

## Rationale and constraints

- `ClippedRows` hides a command's further rows with `overflow="hidden"` while the text still holds them. The selection took all of its lines and placed them by screen row, so one landed on the hint's row. Collapsed output was the other way round, because its text itself is cut.
- `Selection.getSelectedText({ clips, edit })` in the OpenTUI patch clips the renderables `clips` names to what is drawn, and hands `edit` what is shown, whether the selection covers it all, and how many lines are cut off. `clips` names what is inside a box marked with `markTranscript`; every other renderable copies the way it did before. The mode itself lives in `ui/collapsed-copy.ts`, not in OpenTUI.
- A renderable whose text is a preview, or a hint that stands for a part of which nothing shows, says what it stands for with `markCollapsed`. That runs only when something is copied.
- A hint goes out of an expanded copy only when its own part was taken in full or is open. Its `around` box says which part that is, because one call has several hints.
- A part can have several texts: the two sides of a diff are marked with `markPart` and are taken in full together or not at all.
- A copy reads the selected text and rows only. Whether a part is selected whole (`whole`) reads all it shows, so it is asked for only where a closed part can use it; asking always made a one-word copy cost as much as the whole open output.
- Collapsed answers and thoughts copy their Markdown with its markers, which the drawn view hides. Drawing them only to copy them would cost a layout per copy.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `8f2c8726eb` | 2026-12-27 | copy modes, setting, palette command, toast | `getSelectedText(edit)`, `shownBounds`, `shownSelection`, `cutSelectionLine` in `patches/@opentui%2Fcore@0.4.5.patch` (bun and node chunks, `lib/selection.d.ts`); `packages/tui/src/ui/collapsed-copy.ts`; `CopyMode` in `config/index.tsx`; `app.toggle.copy_mode` in `app.tsx`; `copyText` of `TranscriptDisclosure`; tui.mdx "Copying collapsed parts" |
| `99305c25cb` | 2026-12-28 | after review: expanded copies what opening shows, a hint stays with a part copied as shown, cutting only in the chat | `getSelectedText({ clips, edit })`; `markTranscript`, `COLLAPSE_HINT`, `around` in `ui/collapsed-copy.ts`; `opened` in `ToolPart`, `toolErrorText`, `completedTask`, `shownOpenQuestions` in `routes/session/index.tsx`; `todoMark`; `diffText` |
| `3bc2b916a9` | 2026-12-28 | after a second review: a diff's two sides are decided together, a small copy reads only what it takes | `markPart`, `partSelected`; third argument of `edit`, lazy `whole`, `selectionRow` in the OpenTUI patch |

## Verification

See the [session record](../sessions/2026-12-27-copy-modes-tool-box.md).

## Timeline

- 2026-12-27 [`ses_d463a755effeU7X1RHV7y8gnde`](../sessions/2026-12-27-copy-modes-tool-box.md) - introduced. Evidence: `8f2c8726eb`; `test/routes/session/copy-modes.test.tsx`, `test/ui/collapsed-copy.test.tsx`.
- 2026-12-28 same session - corrected after an outside review. Evidence: `99305c25cb`; after a second one: `3bc2b916a9`.

## Follow-ups

- A mistyped `copy_mode` makes the whole tui.json invalid, like every setting with fixed choices. To be solved for all of them together.

## Current maintenance notes

- Anything new that collapses or previews text must call `markCollapsed` on the text, and on the hint when nothing else of it shows. A new `TranscriptDisclosure` needs `copyText`, which returns what opening it draws, its error included; a test that opens it and copies again shows whether the two agree.
- A part drawn by more than one text needs `markPart` on the box around them.
- A new scroll box with chat in it needs `markTranscript`.
- Every caller that copies a selection goes through `selectedText`, not `getSelectedText`.
- Vibeterm's row for `copy_mode` is opencode-tools `c26ae6287`, branch `tui-copy-mode-knob`; land it together with this.
