# Two copy modes, and a tool call with its output in one box

## Identity

- Workday: 2026-12-27
- Session: [`ses_d463a755effeU7X1RHV7y8gnde`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d463a755effeU7X1RHV7y8gnde)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / linux (hania-arch, from 2026-12-28 nas)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `copy-modes`
- Upstream base: `f5019b302d`
- Source result commit(s): `8f2c8726eb`, `7fd44e7a1c`, `032188c326`, `09d5980f39`, `99305c25cb`, `b00d2c0645`, `3bc2b916a9`
- Forklog commit: this file's introducing commit

## User requests

Quoted in the two features. Coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) chose the two modes with "as shown" as the default and approved the drawing of the box and the place of **Send to background**.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` | `copy-modes` | `e351c93275` | `ff23705d5b` | four commits |
| `webapps/opencode` | `copy-modes` | `ff23705d5b` | `09d5980f39` | rebased unchanged onto `dev-nowaker` `6b432bee62` on 2026-12-28, not landed |
| `webapps/opencode` | `copy-modes` | `40e4fe68c8` | `b00d2c0645` | two commits after the outside review of `40e4fe68c8`, not landed |
| `webapps/opencode` | `copy-modes` | `ea8e116838` | `3bc2b916a9` | one commit after the review of the difference, not landed |
| `nowaker/opencode-tools` | `tui-copy-mode-knob` | `7e512f66a` | `c26ae6287` | settings row for `copy_mode`, not landed |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Copy modes](../features/2026-12-27-tui-copy-modes.md) | introduced | `8f2c8726eb`, `99305c25cb`, `3bc2b916a9` |
| [Tool call box](../features/2026-12-27-tool-call-box.md) | introduced | `7fd44e7a1c`, `09d5980f39`, `b00d2c0645`, `3bc2b916a9` |
| [Copy fidelity](../features/2026-12-17-tui-copy-fidelity.md) | changed: cut-off text stays out of a copy | `8f2c8726eb` |
| [Tool output collapse](../features/2026-10-08-tui-tool-output-collapse.md) | preserved; one footer per call | `tool-box.test.tsx` |
| [Chat visibility](../features/2026-12-19-chat-visibility.md) | preserved; labels stand inside the box | `chat-visibility-scroll.test.tsx` |

## Verification

- The checks below ran before the rebase, on the patch-identical `ff23705d5b`. GitHub run `copy-modes-3` on it: types pass, 207 of 207 tui test files pass (1,779 tests), and no file is red that is not red on the baseline as well. The copy modes alone (then `0ae758265c`) passed as `copy-modes-1`.
- After the rebase, GitHub run `copy-modes-4` on `09d5980f39`: types pass, 207 of 207 tui test files pass (1,790 tests), and no file is red that is not red on the baseline as well.
- The test that a finishing call moves nothing goes red when the button is put back in its old place.
- Manual surface: a source run in a throwaway tmux tab with a fake provider, 80 columns. Damian's command, with its first `cd` and its ssh target replaced, copied as shown and expanded; the expanded copy equals a copy made after really opening the call. Clicks on either part, `^F` into hidden output and a hidden command, the palette switch, and **Send to background** worked.
- Fourteen kinds of tool call drawn at 60 and 120 columns before and after: only bash, edit, patch and write with diagnostics differ.
- Cost of a bash output streaming at the end of a chat with 240 finished bash calls, 200 updates per run, three runs each in turn: 14.0 ms CPU per update before, 13.4 ms after. hania-arch was busy (load 20 to 26), so this shows it is no dearer, not that it got cheaper. Both sides ran on the new OpenTUI patch, which changes only the selection code.
- After the outside review, on 2026-12-28: the review's cases were written as tests first. On the reviewed code (GitHub `copy-modes-red-1`) 10 of 36 failed; the drag from a plugin tool's line passed on the base `e351c93275`, so that one was a regression of the box.
- An expanded copy of the closed Vibeterm section equals a copy made after opening it, extra fields included; a prompt kept to one line opens to the short section, and that is what it copies.
- In a throwaway tab on the NAS, 80 columns, new code: an expanded copy of Damian's command from its first character equals the copy after opening it; begun on its second line, it is copied as shown and keeps its hint. Read and grep previews drawn at 60 and 120 columns.
- GitHub run `copy-modes-5` on `b00d2c0645`: types pass, 207 of 207 tui test files pass (1,800 tests), and no file is red that is not red on the baseline as well.
- After the second review: a drag from the button, a half-selected split diff and a one-word copy out of a long text each went red first on `ea8e116838`. Copying one word from the end of a text of 50,000 lines, 20 copies each on the NAS: 10.2 ms as shown and 10.1 ms expanded, 10.3 ms for the same copy without either mode.
- GitHub run `copy-modes-6` on `3bc2b916a9`: types pass, 207 of 207 tui test files pass (1,802 tests), and no file is red that is not red on the baseline as well.
- The throwaway tabs above ran without Oh My OpenAgent. Repeated on `3bc2b916a9` with it loaded, 80 columns: Damian's command copied expanded equals the copy after opening it, the palette switches to copying as shown, and a drag from **Send to background** leaves the clipboard alone while a click sends the command there.

## Build and install

- Not built, not installed.
