# A background bash command survives the end of its opencode

## Identity

- Workday: 2026-12-24
- Session: [`ses_d5e1871a6ffeFMW9nm2j0ecrSn`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d5e1871a6ffeFMW9nm2j0ecrSn)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / linux (hania-arch)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `bash-survives-restart`, on `e351c93275`
- Upstream base: `f5019b302d`
- Source result commit(s): `c5ad5c6c4a`
- Forklog commit: this file's introducing commit

## User requests

> one tmux, commands survive and can re-attach is P1.

> the second tmux should be P4, with a deep analysis performed first

## Goals

- A background bash command outlives a restart, a crash or the parking of its tab, and the next tab follows it again.

## Constraints and non-goals

- Nothing about tmux in opencode, and nothing that prepares for a second tmux server.
- An older opencode, OMO or shell beside two new halves must behave as before.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| opencode fork | `bash-survives-restart` | `e351c93275` | `c5ad5c6c4a` | commit |
| opencode-tools | `bash-survives-restart` | `2915b0d63` | `8dc6d94bb` | commits |
| Oh My OpenAgent fork | `bash-survives-restart` | `5cf434740c` | `cafb1046de` | commit |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A background command survives](../features/2026-12-24-bash-survives-restart.md) | new | `c5ad5c6c4a` |
| [Bash in the background](../features/2026-11-10-bash-background.md) | extended | `shell-background.test.ts`, 31 pass |

## Faults the tests found before review

- A stop sent right after a restart could end the follower before it passed the stop on: the command ran on while its session was told it was cancelled. The stop is now finished before the end is announced.
- Archiving at the moment a command was taken over missed it.
- After a hard kill within about a second of the start, OMO reported a command that still ran as lost, with a call to run it again. OMO now goes by the same file opencode does.

## Other delivered work

- The second step, on its own branch `restart-moves-commands` in the fork (`c6d37104e2`) and in opencode-tools (`f4a413e2b`): a pause taken for a tab restart moves the session's running foreground bash commands to the background, so the restart does not wait for them.

## Verification

- `test/tool/shell-survival.test.ts`: 15 pass, five runs in a row; every command is a real detached process.
- `shell-background` 31, `shell` 25, `session` 18, `execution-home` 13, `background/job` 11, `archive` 8, `run-state` 6 and core `background-job` 4, `session-maintenance*` 16: all pass.
- `bun typecheck` clean in `opencode`, `core`, `schema`, `tui`. The SDK was regenerated; a second run changed nothing.
- Real tab, 03:48Z to 04:02Z Dec 25, with OMO `cafb1046de`, the real shell, a scripted model and a throwaway tmux server (opencode-tools `bash-survives-restart.e2e.test.ts`). On a build of `c5ad5c6c4a`, 4 of 4 pass: restart by TERM, restart by KILL, an end with no tab open, two tabs on one session. Each had the whole output, exit code 3 and exactly one notice.
- The same four on a build of `restart-moves-commands` `c6d37104e2`, plus a foreground command during a restart, and an older opencode (`vt-1398`), an older OMO (`c108413ea7`) and an older shell (`5bc0bb4f7`), one at a time: 8 of 8 pass. With an older half the command ends with its tab and is reported lost once.

## Build and install

- Compiled for the trial only, `script/build.ts --single`; not installed.

## Commit provenance

- `c5ad5c6c4a` - the feature
- Required trailer: `AI-Session-ID: ses_d5e1871a6ffeFMW9nm2j0ecrSn`

## Unknowns and blocked verification

- macOS: only the Linux path ran. Process start times come from `ps` there.
- The collector's time limit ran against a real tmux in opencode-tools' tests, not in a running collector.
