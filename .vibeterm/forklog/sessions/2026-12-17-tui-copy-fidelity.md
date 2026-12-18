# TUI copy fidelity: blank lines, sidebar labels, drag from any cell

## Identity

- Workday: 2026-12-17
- Session: [`ses_d791365deffeT35uCSpY321Hcb`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d791365deffeT35uCSpY321Hcb) on hania-arch, spawned by coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv) (m4max)
- Agent/platform: Sisyphus on `anthropic/claude-opus-5-5` / linux
- Repository: `~/projects/webapps/opencode`; OpenTUI fork `~/projects/forks/opentui`
- Integration branch: `dev-nowaker`
- Development branch(es): `copy-fidelity`; OpenTUI `copy-blank-rows`
- Upstream base: `006d837c50` (`v1.19.5`)
- Source result commit(s): `d5fc6a33ff`, `0fdb726376`
- Forklog commit: this file's introducing commit

## User requests

Quoted verbatim in the [feature record](../features/2026-12-17-tui-copy-fidelity.md#original-request).

## Goals

- Copies from the transcript and sidebar match what the screen shows.
- A drag starts a selection from any cell, dialogs included, without breaking clicks.

## Constraints and non-goals

- No build or install on any host; the coordinator lands and rolls out.
- The stalled mini worker `ses_d8364b653ffeU6MN25LS7fs6oS` was read only, never resumed. Its uncommitted OpenTUI diff was the starting point for the drag change.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `opencode` | `copy-fidelity` | `036b63e059` (`dev-nowaker`) | `0fdb726376` | two commits, pushed for review |
| `opencode` | `copy-fidelity-forklog` | `0fdb726376` | this record | forklog commit stacked for landing onto `dev-nowaker` |
| `opentui` | `copy-blank-rows` | `e8d1c39a` (`main-nowaker`) | `67110629` | nine commits, pushed to `origin` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Copied TUI text matches the screen, and a drag selects from any cell](../features/2026-12-17-tui-copy-fidelity.md) | new | tests and the isolated TUI run below |
| [Sidebar section order](../features/2026-10-04-sidebar-section-order.md) | changed: headings copy; the header drag is claimed by `preventDefault` instead of `selectable={false}` | `sidebar-sections.test.tsx` reorder and copy tests |

## Other delivered work

- OpenTUI fork `copy-blank-rows`: `f1f3f3e7` blank rows and column gaps, `8aa1d3d4` `selectionStartsAnywhere`, `777747af` gaps from layout, `541326f6` anchor under the press. `bun test src/tests/renderer.selection.test.ts`: 20 pass; `bun run typecheck` and `oxlint` clean. The full core suite's 27 failures (Kitty file transport, native ABI, node assets, timing benchmarks) also fail with the change stashed, except two that pass on isolated reruns with and without it (`captured stdout of one 460 KiB write`, `Textarea undo/redo random edits`).
- Review rework (coordinator's Oracle rejected the first `copy-fidelity` head `f6abd30432`): OpenTUI `c7f03e6d` gesture `pointerMoved`, selection refresh on release and wheel, multi-container climb, lines by screen row, trailing empty line kept; `3eed1396` margin anchor on the text beside the press. `bun test src/tests/renderer.selection.test.ts`: 30 pass; Text, EmbeddedTerminal and Textarea scroll suites pass; each new test fails with the change stashed. Full core suite: 6064 pass / 28 fail; of the failures not in the earlier list, the Textarea horizontal-wheel one was caused by the first rework draft and fixed (editor one-column selections stay), the audio one passes alone, and the word-wrap complexity timings also fail without the change.
- Second review rework (Oracle rejected `0956cb38a0` / `3eed1396`): OpenTUI `63fc6d43` `pointerDragged` verdict judged at release too, reset on any press and focus loss, ctrl-extend counted, `endsSelection` releases go to `onMouseDragEnd`; the 0.4.5 port gained the left-button checks on the release branches. `renderer.selection.test.ts`: 35 pass, 7 of them fail with the change stashed; full core suite 6074 pass / 25 fail, the only name not in the earlier list (`captured stdout of one 460 KiB write`) is a timing test seen flaky before.
- Third review rework (Oracle rejected `5d08e5270b` / `63fc6d43`): OpenTUI `26a8b4ff` cancels the gesture on terminal focus loss (marks it aborted, drops a pending start, clears a dragging selection without finishing it) and replaces `pointerDragged` with the positive `pointerClick`, true only for a left release that ends a gesture pressed here, stayed put, extended nothing and was not aborted; a release with no press before it is no click. `renderer.selection.test.ts`: 36 pass, the two new tests fail with the change stashed; full core suite 6074 pass / 26 fail, the names not in the earlier list are the audio reconnect test and the word-wrap O(n) timing, both seen flaky or failing without the change before.
- Fourth review rework (Oracle rejected `14016c9135` / `26a8b4ff`): OpenTUI `67110629` marks a gesture whose selection, or pending selection, focus loss cancelled, and its left release carries `endsSelection` so it reaches `onMouseDragEnd` only; a control that claimed its press keeps its `onMouseUp`. `renderer.selection.test.ts`: 38 pass, the routing test fails with the change stashed; full core suite 6077 pass / 25 fail, no failure name outside the earlier list. opencode: 38 more `onMouseUp` actions across 21 files ask `isClick` (dialog esc, ok and option buttons, links, update, retry, workspace, provider, status, debug and session dialogs, permission and autocomplete rows, subagent footer, diff file tree, prompt resend and retry notes) and the reverted banner asks it before Redo.
- zig 0.16.0 installed at `~/.local/share/zig-0.16.0` on hania-arch for the fork's native build (Arch ships 0.17.1, which the fork's `build.zig` rejects).

## Verification

- `packages/tui` `bun typecheck`: clean.
- `test/routes/session/copy-selection.test.tsx`, 17 tests through the real app on a test renderer, reading what the release actually copied through a recording clipboard (`run({ clipboard })`): a whole answer copies as `+ Thought` / blank / prose on one line / blank / `$ command` / blank / two output lines / blank / footer; a drag from the blank row above the prose; a click on a blank row copies nothing; a dialog: a drag across blank backdrop cells keeps it open, a drag from its padding copies the message, a click outside closes it; the palette: a drag across rows copies them and runs nothing, a drag inside a row's padding does not run it, a one-column slip over the title runs it; a drag across the thought header copies it without folding it; a drag from the margin keeps the newline between lines; a wheel turn during a drag, from the text and from the margin, copies every line including the one scrolled under the pointer; with the real Todo section loaded, the line after a soft-wrapped one is copied beside the todo item drawn on its row. With the first version's patch, 5 of the 10 fail. The second review added four: a drag from the palette header's padding onto `esc` copies and keeps it open (a click on `esc` closes it); a release in another cell with no motion event copies and runs no row, and right and middle clicks after it run nothing; a drag ending on the model dialog's footer action runs nothing; a ctrl click extending a selection over a user message copies it and opens no Message Actions while a plain click does. All four fail with the `0956cb38a0` patch. The third review added two: losing focus mid-drag in the palette (focus-out and focus-in with the button held, release on `New session`) copies nothing and runs no row, and a release with no press runs nothing; right clicks on an alert's `esc` and `ok` and a confirmation's `esc`, `Cancel` and `Confirm` run nothing while a left click confirms. Both fail with the `5d08e5270b` source and patch. The fourth review added one: a drag across the reverted banner cancelled by focus-out and focus-in, released on the banner, copies nothing and opens no Confirm Redo, while a left click still asks. With `test/ui/release-actions.test.ts` (every `onMouseUp` action gated by `isClick`), both fail with the `14016c9135` source and patch.
- `test/feature-plugins/sidebar-sections.test.tsx`: a selection dragged up the Todo section copies `▼ Todo 1+1/3` and the three items and leaves the order unchanged; the existing heading-drag reorder test passes with `selectionStartsAnywhere` on in the fixture.
- Full `packages/tui` suite (`bun test`) on the final tree (after the fourth review): 1186 pass, 0 fail; `bun typecheck` clean. A first run had the new reverted-banner test hang in the full suite: its focus helper awaited a frame that an unfocused idle renderer never drew; it now waits for the renderer's blur and focus events.
- Manual surface: the worktree's TUI from source in a throwaway tmux server (`-L copyqa`, `set-clipboard on`), scratch XDG dirs, an imported session shaped like Damian's example, and a fake `xclip` writing to a file. SGR mouse sequences drove real press/drag/release. The tmux buffer and the `xclip` file both held the expected answer text; a drag from the blank row copied `I'm checking`; a click on a blank row copied nothing and a click on the thought expanded it; the sidebar copy was `Copy QA` / session id / blank / `LSPs are disabled` / blank / `▼ Context` / `0 tokens` / `0% used` / `$0.00 spent`; a press on the Context heading dragged onto the LSP heading reordered the sections and copied nothing; in the palette a drag from the padding copied both rows and left it open, and a click on `New session` opened the home screen.
- Manual surface after the review rework, same setup with a 60-line listing added: a drag from Line 2 to Line 6 with one wheel turn down copied Line 2 through Line 9, the lines then under the pointer; the same from the margin (column 1) copied Line 5 through Line 11 with every newline; in the palette a drag across blank backdrop cells and one inside a row's padding copied nothing and left it open, a drag across two rows copied both, and a one-cell slip on `New session` ran it; a drag across `+ Thought: 21ms` copied it and left it folded; a drag over the wrapped prose and the sidebar put `$0.00 spent` beside the prose's first row and `LSPs are disabled` after its second.
- Manual surface after the second review rework, same setup: a drag from the palette header's padding onto `esc` copied `Commands … e` and left the palette open; a press on `Switch session`'s padding released on `New session` with no motion report copied both rows and left it open; right and middle clicks on `New session` ran nothing, a left click on `esc` closed it. With `OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT=1`, a drag over `check` in a user message and a ctrl+left click further on extended the selection to `check the inbo` (ctrl+c copied it) without opening Message Actions; a plain click on the message opened them.
- Manual surface after the third review rework, same setup: in the palette, a press in padding dragged onto `New session`, then focus-out and focus-in with the button held, then the release: nothing copied (tmux buffer and `xclip` file empty) and the palette stayed open; a second release with no press did nothing; a plain left click on `New session` opened the home screen.
- Manual surface after the fourth review rework, a session imported reverted at its second prompt: a drag across `message reverted`, focus-out and focus-in with the button held, release on the banner: nothing copied, no Confirm Redo; the same drag without focus loss copied `1 message re` and opened nothing; a right click on the banner opened nothing; a left click opened Confirm Redo.

## Build and install

- Build command: not run (the mini builds; the coordinator rolls out).
- Installed artifact: not installed.
- Running services: none restarted.

## Commit provenance

- `d5fc6a33ff` - copy fidelity and sidebar headings.
- `0fdb726376` - drag selection from any cell.
- Required trailer: `AI-Session-ID: ses_d791365deffeT35uCSpY321Hcb`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-17-tui-copy-fidelity.md
```

## Unknowns and blocked verification

- No real terminal emulator's mouse was used; the drags were SGR sequences sent through tmux. The renderer sees the same bytes a terminal sends.
- The OpenTUI changes are not filed upstream.
