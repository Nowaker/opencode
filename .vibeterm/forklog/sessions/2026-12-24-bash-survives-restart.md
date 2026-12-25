# A background bash command survives the end of its opencode

## Identity

- Workday: 2026-12-24
- Session: [`ses_d5e1871a6ffeFMW9nm2j0ecrSn`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d5e1871a6ffeFMW9nm2j0ecrSn)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / linux (hania-arch)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `bash-survives-restart`, on `e351c93275`
- Upstream base: `f5019b302d`
- Source result commit(s): `c5ad5c6c4a`, `5a1ac8780c`, `f576ee0af5`, `46eff90dc0`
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
| opencode fork | `bash-survives-restart` | `e351c93275` | `46eff90dc0` | commits |
| opencode-tools | `bash-survives-restart` | `2915b0d63` | `4a6d2562a` | commits |
| Oh My OpenAgent fork | `bash-survives-restart` | `5cf434740c` | `b1fa1ea776` | commits |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A background command survives](../features/2026-12-24-bash-survives-restart.md) | new | `c5ad5c6c4a` |
| [Bash in the background](../features/2026-11-10-bash-background.md) | extended | `shell-background.test.ts`, 31 pass |

## Faults the tests found before review

- A stop sent right after a restart could end the follower before it passed the stop on: the command ran on while its session was told it was cancelled. The stop is now finished before the end is announced.
- Archiving at the moment a command was taken over missed it.
- After a hard kill within about a second of the start, OMO reported a command that still ran as lost, with a call to run it again. OMO now goes by the same file opencode does.

## First review

The reviewer [`ses_d549c0eeeffeFzF8LHSirRDGFO`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d549c0eeeffeFzF8LHSirRDGFO) rejected the first version. All findings were real; the fork's part of each is in `5a1ac8780c`, test first:

- A command whose shell died during its start could be left running without a record.
- A cancel or the time limit was reported although the command still ran.
- An end counted as delivered once it was published, and a real exit turned into a timeout when the session opened late.
- Output older than a week was removed although its command was still on record.
- Survival was switched on by OMO alone, whatever the other pieces on the machine could do (`f576ee0af5` is the fork's part).

## Second review

Rejected again, mainly because the setting switched off did not mean the old behaviour. The fork's part of the answer is `46eff90dc0`:

- Every bash command had a record, and archiving a session cancelled its ordinary background commands too. Now only a command that may outlive its opencode has one.
- A tab that was open before the command started never looked again.
- On macOS a follower was told from a later process with its pid only to the second.

The second step (`restart-moves-commands`) is set aside until this one is live.

## Other delivered work

- The second step, on its own branch `restart-moves-commands` in the fork (`c6d37104e2`) and in opencode-tools (`f4a413e2b`): a pause taken for a tab restart moves the session's running foreground bash commands to the background, so the restart does not wait for them.

## Verification

- `test/tool/shell-survival.test.ts`: 15 pass, five runs in a row; every command is a real detached process.
- `shell-background` 31, `shell` 25, `session` 18, `execution-home` 13, `background/job` 11, `archive` 8, `run-state` 6 and core `background-job` 4, `session-maintenance*` 16: all pass.
- After the review fixes: `shell-survival` 20, `shell-background` 31, `shell` 25, `truncation` 19, `session` 18, `background/job` 11, `archive` 8, `run-state` 6, `shell-drain` 3: all pass. The real-tab runs below are from before these fixes.
- After the second review, on `46eff90dc0`: `shell-survival` 22, `shell-ordinary` 4, and the others as above. `shell-ordinary.test.ts` passes on `e351c93275` too, and the test files of `e351c93275` for `shell-background`, `shell`, `archive`, `session`, `run-state` and `truncation` pass on this code.
- Process identity on macOS: on m2pro and m1pro it equals what Vibeterm computes, in two time zones.
- `bun typecheck` clean in `opencode`, `core`, `schema`, `tui`. The SDK was regenerated; a second run changed nothing.
- Real tab, 03:48Z to 04:02Z Dec 25, with OMO `cafb1046de`, the real shell, a scripted model and a throwaway tmux server (opencode-tools `bash-survives-restart.e2e.test.ts`). On a build of `c5ad5c6c4a`, 4 of 4 pass: restart by TERM, restart by KILL, an end with no tab open, two tabs on one session. Each had the whole output, exit code 3 and exactly one notice.
- The same four on a build of `restart-moves-commands` `c6d37104e2`, plus a foreground command during a restart, and an older opencode (`vt-1398`), an older OMO (`c108413ea7`) and an older shell (`5bc0bb4f7`), one at a time: 8 of 8 pass. With an older half the command ends with its tab and is reported lost once.

## Build and install

- Compiled for the trial only, `script/build.ts --single`; not installed.

## Commit provenance

- `c5ad5c6c4a` - the feature
- `5a1ac8780c`, `f576ee0af5` - the review fixes
- Required trailer: `AI-Session-ID: ses_d5e1871a6ffeFMW9nm2j0ecrSn`

## Unknowns and blocked verification

- macOS: only the Linux path ran. Process start times come from `ps` there.
- The collector's time limit ran against a real tmux in opencode-tools' tests, not in a running collector.
