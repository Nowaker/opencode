# Markdown list editing in the prompt: backspace, tab and shift+tab

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/composer-lists-and-options`
- First local commit: `2147e4b273`
- Current local commit(s): `2147e4b273`, re-port commit `fix(tui): re-port the reviewed list-editing rules (opencode-tools 4ebf47b)`
- Upstream base when introduced: `006d837c50` (merge-base with `github/v1`)
- Last checked against upstream: `006d837c50`

## Original request

> in tui: when writing numbered list:
> 1. bla[enter]
> 2. [cursor here, '2. ' was automatic]ble[enter]
> 3. [cursor here, then backspace -> that single backspace click should remove the entire '3. ']
> same for bullet point lists.
> also, here:
> 1. one
> 2. [tab]two
> gets me
> 1. one
>   1. two
> this only works when there is no text yet in the line (except for '1. ').
> shift tab indents back (whether content or not)
> + when text is selected with shift+arrows, then tab / shift+tab indent/unindent the selected lines. 2 spaces. (configurable)
> let's think how to make tab / shift-tab do what i said without unbinding it from model next/prev.
> maybe - if prompt empty, tab is for model, otherwise a tab in prompt?
> or tab only has effect on prompt if it's in a context where it can do the shenanigans with lists and indents, but doesn't work as a generic indent key?

(Damian, relayed verbatim by fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv), which chose the second option; Damian was asked to confirm the tab rule.)

## Goals

- A newline continues a numbered or bulleted list (already in `bac5fbe3db`); one backspace right after the prompt's own marker takes the whole marker.
- Tab nests an empty list item, renumbering it for its new level; shift+tab unindents an indented line, with or without text; tab and shift+tab over a selection indent or unindent every selected line.
- Everywhere else tab and shift+tab keep cycling agents.
- `prompt.lists` (default true) and `prompt.indent_width` (default 2) in tui.json.

## Non-goals

- Tab is not a generic indent key: on a line with text and no selection it cycles agents.
- Shift+tab on a top-level (unindented) list item does nothing to the text; it cycles agents back.
- A marker typed by hand keeps the ordinary one-character backspace.

## Rationale and constraints

- The rules are one shared module, opencode-tools `_lib/markdown-continuation` (`aff24cabb`, reviewed and landed on master as `4ebf47b`, Portal worker [`ses_d849b067effeVFh1IgBHS2RmdW`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d849b067effeVFh1IgBHS2RmdW)), which Portal and Vibeterm's own prompts use; the fork's `util/markdown-continuation.ts` is a verbatim port. `markdownIndentApplies` is the tab rule, so switching to "tab edits whenever the prompt is not empty" is a change there.
- The fallthrough uses the keymap's command chain: the prompt-scoped `prompt.indent`/`prompt.outdent` commands return `false` outside a list context, and OpenTUI's keymap then runs the next binding for the key (`agent.cycle`).
- Edits are per-line prefix changes through `deleteChar`/`insertText`, never a whole-text replace, so prompt-part extmarks stay put. Marker removal deletes forward from the marker's start: OpenTUI 0.4.5 loses the caret when a backward delete empties the last line.
- `index.tsx` must keep the side-effect `import "./textarea"`: a type-only use of `PromptTextareaRenderable` lets Bun drop the import, `<prompt_textarea>` is never registered, and continuation silently stops.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `2147e4b273` | 2026-12-15 | port of `markdownBackspace`/`markdownIndent`/`markdownIndentApplies`; textarea fresh-marker backspace and `indentLines`; prompt-scoped tab/shift+tab with fallthrough; `prompt.lists`, `prompt.indent_width`; keybinds `prompt_indent`, `prompt_outdent`; docs | `packages/tui/src/util/markdown-continuation.ts`; `PromptTextareaRenderable.indentLines`, `.deleteCharBackward`, `.cellAt` in `component/prompt/textarea.ts`; the `prompt.lists` `useBindings` layer in `component/prompt/index.tsx`; `test/component/prompt-lists.test.tsx` |
| re-port (`fix(tui): re-port the reviewed list-editing rules`) | 2026-12-15 | verbatim port of the reviewed module: offset 0, `[ \t]`-only indent grammar, fence character and length, column levels, caret in a renumbered number, whitespace-only lines skipped in a selection, CRLF fences, no numbering across a code block | `packages/tui/src/util/markdown-continuation.ts`; `test/util/markdown-continuation.test.ts` (47) |

## Verification

- `bun test test/util/markdown-continuation.test.ts` (packages/tui) - 35 pass on `aff24cabb`, 44 pass on `270d9a32e`, 47 pass on master `4ebf47b`; `test/component/prompt-lists.test.tsx` 6 pass on the re-port.
- `bun test test/component/prompt-lists.test.tsx` - 6 pass: continuation and fresh-marker backspace, a typed marker's one-character backspace, nest and unindent with renumbering, selection indent and unindent, tab on an item with text leaves the text and changes the frame (agent), `prompt.lists: false`, `prompt.indent_width: 4`.
- `bun test` (packages/tui, whole package) - 1184 pass, 1 skip; the 9 auto-switch route failures it showed were fixed in `a5eeb2b953`. `bun typecheck` clean.
- Manual surface: TUI from source (scratch XDG, `OPENCODE_DISABLE_PROJECT_CONFIG=1`, throwaway tmux socket `tuiqa-composer`, 100×30), keys sent with alt+enter as the newline. Seen in `capture-pane`: `1. bla` → `2. `, `2. ble` → `3. `, one backspace leaves an empty line; `1. one`, newline, tab → `  1. `, `two`, shift+tab → `2. two`; `- alpha`/`- beta` continue, tab nests `  - `, backspace leaves the indent; tab and shift+tab on an empty prompt flip Build/Plan; tab on `hello` and on `1. item with text` cycle the agent and leave the text; a three-line shift+up selection indents by 2, again by 2, then unindents, and extra shift+tabs leave both text and agent alone.

## Timeline

- 2026-12-15 [`ses_d849b992bffe2FC072MkunShB3`](../sessions/2026-12-15-composer-lists-and-options.md) - initial build on `feat/composer-lists-and-options`, not merged or installed.
- 2026-12-19 [`ses_d704963e6ffeyPsW2cERRgHmTq`](../sessions/2026-12-19-next-turn-landing.md) - the re-ported `composer-lists-rebased` rebased onto `3d96a94cf1` and landed on `dev-nowaker` as `5431bf25e8`.

## Current maintenance notes

- Keep `util/markdown-continuation.ts` a verbatim port of opencode-tools `_lib/markdown-continuation/index.ts` (header comment aside) and its test a verbatim port with the fork's import; re-port when that module changes.
- On an upstream bump, check that OpenTUI's keymap still falls through to the next binding when a command returns `false`, and that `agent_cycle` still defaults to tab.
