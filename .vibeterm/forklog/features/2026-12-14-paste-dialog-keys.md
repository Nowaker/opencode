# Toggle paste dialog options with their own keys

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/tui-ui-batch`
- First local commit: `985a759a0f`
- Current local commit(s): `985a759a0f`
- Upstream base when introduced: `dev-nowaker` at `0976097edf`, upstream `v1` merge-base `006d837c50` (v1.19.5)
- Last checked against upstream: `006d837c50`

## Original request

````
[ ] insert inline - i
[x] wrap with ``` three times, single ` mode us undone
[ ] wrap with ` - press ` once,
[ ] quote with > - press . or >
[ ] trim whitespace - press space
[ ] normalize indents - press n
[ ] remove indents - press r
[ ] collapse blank lines - press b
[ ] join into one line - press o
[ ] strip ANSI escapes - press e
````

> and visualize those single letter shortcuts somehow. the ticks probably need a line of explanation somewhere.

## Goals

- One option per row with its tick box and its key, bold in the accent color at the row's end, under the line `a key toggles its [x]`.
- Keys: `i`, `` ` ``, three quick `` ` `` for ```` ``` ````, `>` or `.`, `space`, `n`, `r`, `b`, `o`, `e`. Every transform unchanged.
- `tui.json` `prompt.paste_shortcuts` (default `true`); `false` keeps the up/down selection with space to toggle.

## Rationale and constraints

- Backtick reading of "single `` ` `` mode is undone": backticks within 800 ms form a run; the 1st toggles inline code, the 2nd changes nothing, the 3rd turns the code block on (inline code off), a 4th goes back to inline code. A pause or any other option key starts a new run, so a later single backtick turns inline code off. Pure rule: `backtickOption`.
- `space` now toggles trim (Damian's layout), so the selection model moved behind the knob.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `985a759a0f` | 2026-12-14 | Keys, hints, explanation line, knob, docs, tests | `prompt/paste-options.ts` `PasteOptionList` `hint`/`keys`, `backtickOption`; `component/dialog-paste-options.tsx` |

## Verification

- `bun test test/component/prompt-paste-shortcuts.test.tsx test/prompt/paste-options.test.ts` - 38 pass.
- `bun test test/component/prompt-paste-dialog.test.tsx` (now `paste_shortcuts: false`) - 22 pass.
- `bun typecheck` (packages/tui) - exit 0.
- Manual surface: source TUI with `prompt.paste_mode: "dialog"`, a bracketed terminal paste of an indented two-line snippet (tmux `paste-buffer -p`, the same dialog ctrl+v opens; the real clipboard was left alone); `n`, space, three backticks and `i` ticked normalize indents, trim, wrap with ```` ``` ```` and insert inline; enter put the fenced, dedented, trimmed text in the prompt.

## Timeline

- 2026-12-14 [`ses_d883f096effe4iXcrVTCtGFo2k`](../sessions/2026-12-14-tui-ui-batch.md) - initial build. Evidence: `985a759a0f`.
