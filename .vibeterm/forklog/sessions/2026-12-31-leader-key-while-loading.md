# A leader key pressed while OpenCode loads runs its command

## Identity

- Workday: 2026-12-31
- Session: `ses_d6dd076b5ffeeAyAwaXUKx2Iwk`
- Agent/platform: `Sisyphus - ultraworker` / `darwin`
- Repository: `vibeterm/opencode`
- Integration branch: `dev-nowaker`
- Development branch: `leader-key-while-loading`, cut from `9d5eb6ba8c`
- Source result commits: `d1f7648f36`, `9980183860`, `6525ad6c7e`, `2d5f896d4b`
- Forklog commit: this file's introducing commit

## User requests

TBD - no single user prompt. `ses_d922831f2ffe4BWvYBNEomy1aK` found that `ctrl+x m` right after the start types an "m" instead of opening the model list, and `ses_d63d4bd4cffe1wuhnRs1HsBQAu` asked for a fix if it is small.

## Goals

- A leader key shortcut pressed on the instant screen does what it does in the loaded TUI, once that is up.

## Constraints and non-goals

- Only on the instant screen. With `startup.instant_prompt` off, early keys go into the prompt as before.
- The screen doesn't show that a leader key is pending.
- A comma list as `leader`, such as `"ctrl+x,ctrl+g"`, makes the loaded TUI fail at start, with or without this change. Fixed on the branch `leader-setting-takes-one-key`.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Instant home and session prompt](../features/2026-10-06-tui-instant-prompt.md) | changed | `d1f7648f36`, `9980183860` |

## Verification

- `d1f7648f36`, desktop: types of `plugin`, `tui` and `opencode` clean; the whole of `packages/tui` 2494 passed, 1 skipped, 0 failed.
- Tried in a real OpenCode run from source in a terminal of its own, with `ctrl+x m` 0.1 s and 0.7 s after the instant screen came up. With the change the model list opened both times and the prompt stayed empty; without it an "m" stood in the prompt both times.

### After the review

`9980183860`, desktop: types of `plugin`, `tui` and `opencode` clean; the whole of `packages/tui` 2522 passed, 1 skipped, 0 failed.

The reviewer `ses_d63d4bd4cffe1wuhnRs1HsBQAu` named cleared the idea only for commands that show something. The second code commit on this branch does that:

- Only commands that open a list or change what is shown wait. Any other is not run, and the line says so for three seconds. The key for leaving works at once in an empty prompt and never with text in it.
- An Enter pressed first is sent before the command opens, in a session. On the home screen the new session takes the command along. An Enter pressed after a command or a click is not kept.
- In the loaded prompt the command is dropped by Escape, an edit, an Enter, an open dialog or a history that fails to load.
- A leader key read last goes from the worker to the main thread, and on to the TUI's own keymap.
- Which key is the leader, and what a second leader, backspace, Escape and an unknown key do after it, was read off the loaded keymap in a test of its own and is the same here.
- In a real OpenCode run from source: `ctrl+x m` and `ctrl+x l` opened their list once loaded; `ctrl+x q` ended it with an empty prompt and did nothing with text; `ctrl+x u` with text did nothing and said so; an Enter after `ctrl+x m` sent nothing and the text stayed.

### After the second and third review

- `6525ad6c7e`: an Enter after such a key says that the command runs first; a list waits until Vibeterm has handed over its last text; on the home screen a command that only a session has does not wait; an Enter in the loaded prompt drops a waiting command there too.
- `2d5f896d4b`: a switch such as the sidebar waits for nothing, so that pressed twice it is not undone later; while a list still waits, the loaded prompt says "Opens once loaded".
- `2d5f896d4b`, desktop: types of `plugin`, `tui` and `opencode` clean; the whole of `packages/tui` 2525 passed, 1 skipped, 1 failed. The failed one, "a drag upwards goes on through what scrolls by while output arrives", waited 15 s for lines 61 to 63 of a running command; the last frame has three empty rows there. Alone it passed 5 of 5 times, and with six at once on two cores 24 of 24 times on `2d5f896d4b` and 24 of 24 on `9d5eb6ba8c`. Its cause is open.
- The same code merged with `hold-moves-with-text` and `leader-setting-takes-one-key` (`ec8a053a4b`), desktop: types clean, 2542 passed, 1 skipped, 0 failed, that test included.

## Build and install

- Not built and not installed by this session.

## Commit provenance

- Required trailer: `AI-Session-ID: ses_d6dd076b5ffeeAyAwaXUKx2Iwk`
