# Copied TUI text matches the screen, and a drag selects from any cell

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `copy-fidelity` (worktree off `dev-nowaker`); OpenTUI fork branch `copy-blank-rows` (off `main-nowaker`)
- First local commit: `178e17c706`
- Current local commit(s): `178e17c706`, `45f50a011c`, `85860c9191`, `a9a631b1b6`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`
- Upstream: none yet. The OpenTUI side lives on github.com/Nowaker/opentui `copy-blank-rows` (`f1f3f3e7`, `8aa1d3d4`, `777747af`, `541326f6`, `c7f03e6d`, `3eed1396`, `63fc6d43`, `26a8b4ff`, `67110629`); opencode consumes it through the `@opentui/core@0.4.5` bun patch until a release carries it.

## Original request

Damian, relayed verbatim by coordinator `ses_ef8235798ffejGr4sa22eXmVNv`:

> also, notice how this copy pasta looks different from how it shows itself rendered in the tui. as a rule, we should be preserving \n that are well meant there (not \n for line wrapping, those are because screens are limited in width)

On the blank row around a bash call's border: "dubious if needs to be preserved, i wouldn't". On the sidebar copy: "missing 'Todo' and the arrow thibgie".

Scope addition, same day:

> tui: selecting text to copy: currently, yuo have to start your dragging from actual text for drag-copy to work. you can't start dragging in an empty line because why knows nobody.

And from an earlier ask: "Drag starts anywhere incl. clickable text and modals without breaking clicks".

## Goals

- A copy keeps one blank line wherever the screen shows blocks separated by empty rows (thought header, prose, tool call, output, footer).
- Soft-wrapped rows join without a newline; real newlines in content are kept.
- Texts side by side on one row are separated by the columns between them, as spaces.
- Every visible sidebar label and glyph copies, section names and their arrows included.
- A left drag starts a selection from any cell: blank rows, margins, padding, dialogs and the command palette.
- A press released without moving stays a click.

## Non-goals

- Border-only rows do not add extra blank lines: any run of empty rows is one blank line.
- No setting: the new behavior is the fix.

## Rationale and constraints

- OpenTUI's `Selection.getSelectedText` joined only the rows that held selected text and glued same-row segments together, so the margins, padding and borders between blocks vanished from the copy.
- The sidebar section names and arrows were `selectable={false}` so that a press on them drags the section (`dc68262b8a`), which also dropped them from every copy. They are selectable now and only refuse to start a selection (`headingText` in `feature-plugins/sidebar/click.ts`), and the section wrapper calls `preventDefault` on a header press so the renderer does not turn the reorder drag into a selection.
- `selectionStartsAnywhere` remembers a press that started no selection and whose handler did not call `preventDefault`; its first drag starts the selection. Handlers that own their drag claim it with `preventDefault`: OpenTUI's scrollbar and slider already do, the sidebar header and the instant startup prompt now do.
- The command palette redraws its rows on press, which detaches the pressed box; opencode's dialogs hang under a 1x1 host box that a root walk skips. So the first drag anchors on the pressed renderable only while it is still in the tree, and otherwise on what is under the press cell.
- A drag from a margin outside the scrolled content is anchored on the first text along the press row in the drag's direction, at that text's left edge, so the selection follows that line through a wheel turn and starts at the line pressed beside.
- Click or drag is decided by movement, never by whether the selection holds text (review of the first version). The renderer tracks the left gesture and exposes `pointerMoved`: a drag once the pointer reaches another row or moves more than one column. A release that did not move drops the cell selection it started and reaches handlers as a plain click (except in an editor, where a one-column selection is ordinary editing). Every release handler that told click from drag by `getSelectedText()` (dialog backdrop and panel, palette rows, thought header, `transcriptClick`, question rows, hidden-history and retry links, `onClick`) asks `pointerMoved` instead, so a release also serializes the selection once, in the copy handler.
- Second review: the verdict is `pointerDragged`, one per left gesture, judged from the press cell against every motion event and the release itself (a release elsewhere with no motion is a drag), and also true for a ctrl press that extends a selection. Any press starts a new verdict (none for other buttons) and terminal focus loss drops it. The release that ends such a gesture carries `endsSelection` and reaches `onMouseDragEnd` listeners instead of `onMouseUp` ones, so no click handler anywhere runs for it (a drag onto a dialog's `esc` or a footer action, a ctrl-extend over a user message); copy-on-select listens to the drag end too. Click actions check `isClick` (`ui/click.ts`): left button and no drag verdict.
- Third review: the verdict became the positive `pointerClick` (a left release ending a gesture pressed here that stayed put, extended nothing and was not cancelled). Losing terminal focus cancels the gesture in progress, so a release after focus-out and focus-in runs no click and copies nothing; a release with no press before it is no click. `isClick` requires `pointerClick`, and an alert's `esc` and `ok` and a confirmation's buttons check it too.
- Fourth review: the release of a selection that focus loss cancelled is routed like any selection's release, to `onMouseDragEnd`, so no click handler sees it (the reverted banner had opened Confirm Redo because its handler ran Redo whenever the transcript click plugins declined). A press a control claimed with `preventDefault` has no pending selection, so that control still gets its release. Every `onMouseUp` action in the TUI asks `isClick` first, directly or through an `onClick`-built handler; `test/ui/release-actions.test.ts` scans `src` and fails on one that does not.
- OpenTUI 0.4.5 has no word or line selection, so here a double or triple click stays ordinary clicks; the fork's multi-click selection comes with an OpenTUI upgrade, not this patch.
- The release updates the selection at the release point before handlers read it, a wheel turn during a drag refreshes it, and a fast drag climbs as many containers as one motion crossed.
- Copied lines go on the screen row their text is drawn on (`lineInfo.lineSources`), so the line after a soft wrap pairs with what is beside it; an empty line a block draws itself stays apart from the gap below it.
- Column gaps are measured from where the text on the left is drawn to end, not from its copied text, because converted times copy as written and are wider than drawn.
- Rejected: the earlier mini worker's `selectAnywhere` draft (`ses_d8364b653ffeU6MN25LS7fs6oS`, never committed) also selected `selectable={false}` text everywhere, which would copy the logo and break the sidebar drag handle.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `178e17c706` | 2026-12-17 | blank rows and column gaps in copies; sidebar headings copy but never start a selection | `Selection.getSelectedText` and `joinSelectionRow` in `patches/@opentui%2Fcore@0.4.5.patch` (bun and node chunks); `headingText` in `packages/tui/src/feature-plugins/sidebar/click.ts` and its use in `feature-plugins/sidebar/{context,files,lsp,mcp,todo}.tsx` |
| `45f50a011c` | 2026-12-17 | drag selects from any cell | `selectionStartsAnywhere`, `pendingSelection`, `beginSelection` in the patch's `CliRenderer` chunks and `renderer.d.ts`; `selectionStartsAnywhere: true` in `createCliRenderer` in `packages/tui/src/app.tsx`; `preventDefault` on the header press in the `wrap` box of `packages/tui/src/plugin/slots.tsx` and on `press` in `component/instant-screen.ts`; `pointerGesture`/`pointerMoved`, `pendingAnchor` and the release-time `updateSelection` in the patch's `CliRenderer`; `renderer.pointerMoved` guards in `ui/dialog.tsx`, `ui/dialog-select.tsx`, `ui/click.ts`, `ui/text-click.ts`, `ReasoningPart` and the message rows in `routes/session/index.tsx`, `question.tsx`, `hidden-divider.tsx`, `history-error.tsx`; `clipboard` in `TuiInput` (`app.tsx`) |
| `a9a631b1b6` | 2026-12-29 | a clipboard program that quits before it has read the text is a failed copy, not an unhandled `EPIPE` | the `error` listener on `child.stdin` in `command` in `packages/tui/src/clipboard.ts`; `test/clipboard.test.ts` |

## Verification

Reported by `ses_d791365deffeT35uCSpY321Hcb`; see its [session record](../sessions/2026-12-17-tui-copy-fidelity.md).

## Timeline

- 2026-12-27 [`ses_d463a755effeU7X1RHV7y8gnde`](../sessions/2026-12-27-copy-modes-tool-box.md) - `8f2c8726eb`: text cut off by its own size or a box around it is no longer copied, and [copy modes](./2026-12-27-tui-copy-modes.md) decide about collapsed parts.
- 2026-12-29 [`ses_d447e4b30ffeFTfT1bGTN6ZwN7`](../sessions/2026-12-29-clipboard-program-quits-early.md) - `xclip` without a display raised `EPIPE`. Evidence: `a9a631b1b6`.
- 2026-12-18 [Sidebar repeat-copy follow-up](../sessions/2026-12-18-sidebar-repeat-copy.md) - a one-column slip left pointer capture behind and swallowed the next press. On m2pro, installed vt-878 copied on releases 1 and 3; candidate source copied the heading and first item on all four. Header reorder and ordinary clicks still work. Source: OpenTUI `f7dfa0d02f` and bundled OpenCode `85860c9191`.
- 2026-12-17 [`ses_d791365deffeT35uCSpY321Hcb`](../sessions/2026-12-17-tui-copy-fidelity.md) - introduce, then rework after three rounds of the coordinator's Oracle review (movement decides click or drag, selection refreshed on release and wheel, lines placed by screen row, margin anchor, drag releases run no click handler, focus loss cancels a gesture): copy fidelity, sidebar headings, drag from any cell. Evidence: `178e17c706`, `45f50a011c`; `test/routes/session/copy-selection.test.tsx`.

## Current maintenance notes

- The OpenTUI changes are carried as hand-ported edits inside `patches/@opentui%2Fcore@0.4.5.patch`. Edit them with `bun patch @opentui/core@0.4.5`, change the bun and node chunks alike, then `bun patch --commit`. Drop them from the patch when opencode moves to an OpenTUI release that contains Nowaker/opentui `f1f3f3e7`, `8aa1d3d4`, `777747af`, `541326f6`, `c7f03e6d`, `3eed1396`, `63fc6d43`, `26a8b4ff` and `67110629` (or their upstream equivalents).
- Any new element that owns a left drag must call `preventDefault` on its press, or a drag from it becomes a text selection.
- Focused tests: `bun test test/routes/session/copy-selection.test.tsx test/feature-plugins/sidebar-sections.test.tsx test/routes/session/in-text-time-plain.test.tsx` in `packages/tui`; OpenTUI fork: `bun test src/tests/renderer.selection.test.ts` in `packages/core` (needs zig 0.16.0 for the native build).
