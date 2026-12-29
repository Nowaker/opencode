# The model is told how a failed bash command ended

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `bash-exit-code` (on `bb46d4af7d`), `signal-keeps-output` on top of it
- First local commit: `f1a3064268`
- Current local commit(s): `f1a3064268`, `9befeb36d4`
- Upstream base when introduced: `v1.19.6`
- Last checked against upstream: `v1.19.6`

## Original request

The forks coordinator, [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), 2026-12-29 09:24Z:

> a bash command that fails without printing anything comes back as "(no output)", and with output there is no word about the exit code either, so an agent can't tell it from success (ses_da82d52cfffe tried `kill -9 $$` and `exit 137`). In packages/opencode/src/tool/shell.ts, where `meta` is filled: one line "Exit code: N" for anything but 0, or "ended by signal X" when there is no code; nothing for 0. A command moved to the background or stopped by the timeout keeps its own text.

## Release note

- When a bash command fails, the agent is told its exit code, or the signal that ended it. Before, a command that failed without printing anything looked the same as one that worked.

## Rationale and constraints

- The line goes only into the text for the model, inside `<shell_metadata>`. The TUI draws `metadata.output`, which stays as it was. `opencode run`, the web app and ACP clients draw the whole result, so there the block shows, as it already did for a timeout.
- A command that was moved, timed out, aborted or lost the end of its output gets no second line: its own text says how it ended.
- The signal is read from the process (`CrossSpawnSpawner.exitSignal`). `handle.exitCode` fails for such an exit and names the signal only in its error message.
- Under Vibeterm the shell is its wrapper, which ends with a code of its own. A command killed there reads "Exit code: 137", once the wrapper reports 128 plus the signal (Vibeterm `852b42096`); before that it reported 0, and nothing is said.
- Checked readers of the bash result: Oh My OpenAgent's hooks match its start or skip bash, and Vibeterm's plugins and Portal don't parse it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `f1a3064268` | 2026-12-28 | "Exit code: N" or "Ended by signal X" at the end of a failed command's result | `failure` in `packages/opencode/src/tool/shell.ts`; `exitSignal` in `packages/core/src/cross-spawn-spawner.ts` |
| `9befeb36d4` | 2026-12-29 | The end by a signal waits for the last output like any other end | `Effect.catch` on `handle.exitCode` in `packages/opencode/src/tool/shell.ts` |

## Verification

- On the source before the change, the four new failure tests in `packages/opencode/test/tool/shell.test.ts` fail. With `f1a3064268`: `shell` 31 pass, `shell-background` 33, `shell-drain` 10, `shell-timeout-promotion` 1, `shell-snapshot-writer` 1, 0 fail (z97, Linux).
- `packages/core/test/effect/cross-spawn-spawner.test.ts`: 31 pass, 0 fail, three times, with `98e1827a9e`. Without `98e1827a9e` the two setsid holder tests time out in an agent's shell with and without this change.
- Not tried in an installed build.

## Timeline

- 2026-12-28 [`ses_d6257f984ffe1e43hIaaUKY5Sq`](../sessions/2026-12-28-bash-exit-code.md) - introduce.
- 2026-12-29 [`ses_d6257f984ffe1e43hIaaUKY5Sq`](../sessions/2026-12-29-signal-keeps-output.md) - a command ended by a signal keeps its last output (`9befeb36d4`).

## Current maintenance notes

- V2's bash tool (`packages/core/src/tool/bash.ts`) has its own text for the model and is not touched.
