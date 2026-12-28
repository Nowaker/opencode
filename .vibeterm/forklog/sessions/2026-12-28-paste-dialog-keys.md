# Every option of the paste dialog has a key of its own

## Identity

- Workday: 2026-12-28
- Session: `ses_d447e4b30ffeFTfT1bGTN6ZwN7`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/paste-dialog-keys`, on `6b432bee62`
- Upstream base: `f5019b302d`
- Source result commit(s): `0369f5aad2`, `0624e7e1d7`
- Forklog commit: this file's introducing commit

## User requests

Damian, 2026-12-15 (`msg_27763c90b001hC4gMcvxTmr5hj`), relayed by the forks coordinator, [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), shortened there:

> tui - shortcut when in ^V mode: [...] insert inline - i [...] wrap with ` - press ` once, [...] quote with > - press . or > [...] trim whitespace - press space [...] strip ANSI escapes - press e
>
> and visualize those single letter shorcuts somehow
> the ticks probably need a line of explanation somewhere.

## Findings

- `985a759a0f` of `feat/tui-ui-batch`, never merged, had the keys behind a setting, `prompt.paste_shortcuts`. This one has no setting: with a key on every row there is nothing left for a selected row to do, so up and down scroll.
- At 60 columns the hint row under the editor did not fit beside the options, already before this change. It is as wide as the dialog now.
- "The ticks" are read as the backticks; the line explains the keys too.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A paste dialog with cleanup and wrap options on every paste](../features/2026-10-16-paste-dialog-mode.md) | extended: `0369f5aad2`, `0624e7e1d7` | `prompt-paste-dialog.test.tsx`, `paste-options.test.ts`, real tab |

## Review

The outside review of `b4508a067b` found, fixed in `0624e7e1d7`:

- A run of backticks went on across a visit to the editor, and a held key counted as many presses. Where the terminal does not say that a key repeats, a held key still does.
- `>` did nothing where the terminal reports shift and the key it is on (Kitty's CSI u). The keys now match the character typed, so other keyboard layouts work too.
- At 40 columns the options left the editor no room. Where the editor's box would have fewer than 16 columns, only the one with the focus shows, and the bottom row stays on screen at 40x15.

Declined by the coordinator: `submit` or the leader key mapped to a bare letter; nobody can type a prompt with that.

## Verification

- `0624e7e1d7`: `packages/tui` 1764 pass, 1 skip, 0 fail; typecheck clean. The tests of the three points failed before it; the clock of the backtick tests is the test's own. Real tab at 40x15: the options, then the editor after tab, each with the bottom row, and `>` in Kitty's form with the character it types (`CSI 46:62;2u`) ticks the quote.
- `0369f5aad2`: `packages/tui` 1761 pass, 1 skip, 0 fail. After it only a comment and the order of three constants changed; the dialog's tests and the typecheck passed again.
- Real tab from source on a throwaway tmux socket with scratch directories and Oh My OpenAgent's TUI plugin, at 120x40 and 60x40: each key pressed there ticks its option, three backticks turn the code block on and three more turn it off, and the pasted text is what the preview showed.

## Build and install

- Not built: the check ran from source.
- Installed artifact: not installed
