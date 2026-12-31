# A leader key pressed while OpenCode loads runs its command

## Identity

- Workday: 2026-12-31
- Session: `ses_d6dd076b5ffeeAyAwaXUKx2Iwk`
- Agent/platform: `Sisyphus - ultraworker` / `darwin`
- Repository: `vibeterm/opencode`
- Integration branch: `dev-nowaker`
- Development branch: `leader-key-while-loading`, cut from `9d5eb6ba8c`
- Source result commit: `d1f7648f36`
- Forklog commit: this file's introducing commit

## User requests

TBD - no single user prompt. `ses_d922831f2ffe4BWvYBNEomy1aK` found that `ctrl+x m` right after the start types an "m" instead of opening the model list, and `ses_d63d4bd4cffe1wuhnRs1HsBQAu` asked for a fix if it is small.

## Goals

- A leader key shortcut pressed on the instant screen does what it does in the loaded TUI, once that is up.

## Constraints and non-goals

- Only on the instant screen. With `startup.instant_prompt` off, early keys go into the prompt as before.
- The screen doesn't show that a leader key is pending.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Instant home and session prompt](../features/2026-10-06-tui-instant-prompt.md) | changed | `d1f7648f36` |

## Verification

- `d1f7648f36`, desktop: types of `plugin`, `tui` and `opencode` clean; the whole of `packages/tui` 2494 passed, 1 skipped, 0 failed.
- Tried in a real OpenCode run from source in a terminal of its own, with `ctrl+x m` 0.1 s and 0.7 s after the instant screen came up. With the change the model list opened both times and the prompt stayed empty; without it an "m" stood in the prompt both times.

## Build and install

- Not built and not installed by this session.

## Commit provenance

- Required trailer: `AI-Session-ID: ses_d6dd076b5ffeeAyAwaXUKx2Iwk`
