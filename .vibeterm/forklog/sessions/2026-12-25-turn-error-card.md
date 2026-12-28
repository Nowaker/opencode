# A failed turn says what went wrong

## Identity

- Workday: 2026-12-25
- Session: `ses_d53094934ffelXtLzkvjBJnk5j`
- Agent/platform: Sisyphus - ultraworker / darwin
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `turn-error-card`
- Upstream base: `f5019b302d`
- Source result commit(s): `d4830bb835`, committed by [`ses_d447e4b30ffeFTfT1bGTN6ZwN7`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d447e4b30ffeFTfT1bGTN6ZwN7)
- Forklog commit: this file's introducing commit

## User requests

> need to print this error (and others) nicely

## Goals

- A readable box for a failed turn, worded by Vibeterm's route plugin, with the stored error one click away.

## Constraints and non-goals

- No test, typecheck or build before the coordinator names a time.
- Carrying on after an error waits for Damian's answer (`qst_2acf629f1001kUIhP3Udssi4tq`).

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A failed turn says what went wrong](../features/2026-12-25-turn-error-card.md) | added | [2026-12-28](./2026-12-28-refused-prompt-in-chat.md#verification) |

## Verification

- Run on [2026-12-28](./2026-12-28-refused-prompt-in-chat.md#verification).

## Build and install

- Build command: not run
- Installed artifact: not installed
