# Shortcuts are drawn with signs, alt as ⌥

## Identity

- Workday: 2026-12-31
- Session: `ses_d6dd076b5ffeeAyAwaXUKx2Iwk`
- Agent/platform: `Sisyphus - ultraworker` / `darwin`
- Repository: `vibeterm/opencode`
- Integration branch: `dev-nowaker`
- Development branch: `shortcuts-drawn-with-signs`, on top of `leader-key-while-loading`
- Upstream base: `v1.19.6`
- Source result commit: `b5737557cc`
- Forklog commit: this file's introducing commit

## User requests

Relayed by the coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu`, quoting the user:

> is there a glyph for macos option symbol? if yes, let's show [glyph]1, for example. because linux never invented a symbol for alt. [...] other places in tui where we have alt in a shortcut, visualize as such also

## Goals

- Wherever the TUI shows a key, alt is `⌥`, ctrl `^` and shift `⇧`, on every system, the same spelling Vibeterm draws: `^x m`, `⌥p`, `⌥⇧K`.
- The loading screen and the loaded prompt show the same text.

## Constraints and non-goals

- `tui.json`, the descriptions of its settings, and the raw key a plugin reads from a binding keep the words.
- A key without a modifier keeps its word: `tab agents`, `esc`. After a sign, enter, tab and the arrows are signs too.
- `super` keeps its word: it is the Windows key on one keyboard and cmd on another.

## Changes

- `drawShortcut` in `packages/tui/src/util/shortcut-signs.ts` holds the signs. `formatKeySequence` and `formatKeyBindings` in `packages/tui/src/keymap.tsx` pass everything through it, and so does the loading screen in `packages/tui/src/instant/session.ts`, whose cache can still hold words from the last run.
- `opencode run` uses the same functions; two hints written out there follow.
- `keybinds.mdx` explains the signs.

## Verification

- Desktop: `shortcut-signs`, `home-layout`, `next-turn`, `model-list`, `keymap`, `visibility-keymap`, `prompt-options` and `test/instant/` 279 passed, 0 failed; `packages/opencode` `footer.view` and `plugin-loader` 38 passed, 0 failed; types of `tui` clean.
- `284c34448e`, desktop: types of `plugin`, `tui` and `opencode` clean; the whole of `packages/tui` 2540 passed, 1 skipped, 1 failed: "a move that fails says so below the last row" in `tool-box.test.tsx`. Under load it fails without this branch too (9 of 30 on `9d5eb6ba8c`), and so does "a click on Send to background only sends it there ..." (7 of 30, measured here only): both clicked before the box was drawn whole, and the button moved away. `0007635ba2` lets them wait; both 30 of 30 under the same load, the whole file 47 passed.
- In a real OpenCode run from source with `command_list` on `alt+p`: `⌥p commands` on the loading screen and in the loaded prompt, `^x m` and the others flush right in the command list, and alt+p opened it.

## Commit provenance

- Required trailer: `AI-Session-ID: ses_d6dd076b5ffeeAyAwaXUKx2Iwk`
