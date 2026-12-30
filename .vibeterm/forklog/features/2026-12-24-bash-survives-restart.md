# A background bash command survives the end of its opencode

## Identity

- Status: active, for landing switched off; not to be switched on before the open points of the third review are done
- Integration branch: `dev-nowaker`
- Development branch(es): `bash-survives-restart` (cut from `dev-nowaker` `e351c93275`), `bash-survives-landing-1228` (merged with `6b432bee62`)
- First local commit: `c5ad5c6c4a`
- Current local commit(s): `c5ad5c6c4a`, `5a1ac8780c`, `f576ee0af5`, `46eff90dc0`, `7c672f0206`, `e8cbd3f980`, merge `64ca59e3c2`, `3701cea9a7`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`
- Other halves: opencode-tools and Oh My OpenAgent, branch `bash-survives-restart` in each

## Original request

The user, passed on by the forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu): "one tmux, commands survive and can re-attach is P1."

## Goals

- Whatever ends opencode (a restart, a crash, parking) leaves its background commands running. Only a cancel, a person's stop, the time limit, or archiving or deleting the session ends them.
- The next opencode that opens the session follows them again: output, exit code, limit, matching lines, cancel, one exit event.
- A command that ended meanwhile is announced once, with the time it ended. One nobody can account for is announced as `lost`, never with a guessed exit code.
- One follower per command, and none for a session at home on another machine.

## Non-goals

- opencode knows nothing about tmux. It starts the configured shell again in a mode that follows the command.
- Off by default. Vibeterm's spawn plugin sets `bash_background.keep_on_restart` only where the shell, the collector, the exit notice, opencode and OMO on the machine all know such commands. opencode says so with `shellJobs: 1` in the plugin input. Vibeterm's own setting `tools.keepOnRestart` is off too, and switches it back at once.

## How it works

Whether a command may outlive its opencode is decided once, at its start: `keep_on_restart` is set, and the shell answers with a handle. Any other command has no record and takes the way it always took; `shell-ordinary.test.ts` holds that, and also runs on `e351c93275`.

One directory per command that may, `<data>/shell-jobs/<id>/` (0700, files 0600), named to the shell in `OPENCODE_SHELL_JOB_DIR`. The files have a version, now 2; a shell of another version takes no part.

| File | Written by | Holds |
|---|---|---|
| `job.json` | opencode | whose command it is, who follows it, `foreground` / `background` / `stopping` / `ended`, limit, wake |
| `handle.json` | the shell | how to follow and how to stop the command; without it the command ends with opencode |
| `result.json` | the shell | how it really ended, once nothing of it runs; `stopped` when the stop hit a command that still ran |
| `notice.json` | the spawn plugin | the session's inbox has the news of the end, or can never take it |

- TERM to the shell stops the command unless `job.json` says `background`. `stopping` is stored before the stop is sent. No end is announced without `result.json`: a stop that could not be confirmed stays `stopping` and is tried again, and `background_cancel` answers false.
- A handle counts from the moment it exists, also with `ready: false`: a shell killed while it started the command leaves it findable. A record goes only after its command.
- A command that ended by itself keeps its own exit, also when a stop or the time limit came after it.
- A follower is a pid with its boot and exact start (`ProcessIdentity`), the same words Vibeterm uses. An open tab looks every 10 s, by the change time of the `shell-jobs` directory, whether another process started a command for its session. Claiming one that nobody follows happens under a file lock.
- An end may be published twice after a crash, under the same id; Vibeterm's inbox accepts it once. The record of a command that could be followed stays, and its end is announced again by the next opencode, until `notice.json` is there; Vibeterm's collector drops it after two weeks.
- What became of the turn a command moved in by itself (`2026-11-10-bash-background.md`) is in `job.json` as `turn`: `stopped` once a person stopped it, `past` once the session's next one began. The next follower takes it over, so the end of a command left by a stop starts no turn, and an undo or a second stop ends it, also after a restart. It is stored at each change, for an opencode that is killed.
- An undo changes no file while a command that moved by itself runs where no stop from here reaches it: another opencode follows it, or nobody yet after a restart. Once it ended there, the undo is free.
- The hourly cleanup of tool output leaves the output file of a recorded command alone.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `c5ad5c6c4a` | 2026-12-24 | The record and its rules | `packages/opencode/src/tool/shell/job-record.ts` |
| `c5ad5c6c4a` | 2026-12-24 | Following a command again | `tool/shell/adoption.ts`; called from `followCommands` in `cli/tui/worker.ts` and `ensureRunning` in `session/run-state.ts` |
| `c5ad5c6c4a` | 2026-12-24 | Announcing an end from the record | `tool/shell/job-end.ts`, `publishExited` in `tool/shell.ts` |
| `c5ad5c6c4a` | 2026-12-24 | Archive and delete stop the session's commands | `setArchived`, `remove` in `session/session.ts`; `stopRemaining` |
| `c5ad5c6c4a` | 2026-12-24 | A cancel says so before it interrupts | `onCancel` in `packages/core/src/background-job.ts` |
| `c5ad5c6c4a` | 2026-12-24 | Event `shell.background.kept`; `startedAt`, `endedAt`, `wake`, status `lost` | `packages/schema/src/shell-background-event.ts` |
| `c5ad5c6c4a` | 2026-12-24 | `bash_background.keep_on_restart` | `packages/core/src/v1/config/config.ts` |
| `5a1ac8780c` | 2026-12-24 | Ends told only when certain, and until the session has them | `ending`, `pendingStop`, `stopLater` in `tool/shell/job-record.ts`; `forgetLater` in `job-end.ts`; `tool/truncate.ts`; `backgroundCancel` in `httpapi/handlers/experimental.ts` |
| `46eff90dc0` | 2026-12-24 | A record only for a command that may outlive its opencode; the look every 10 s; exact process identity | `list`, `changedAt` in `job-record.ts`; `releaseKept` and `publishExited` in `tool/shell.ts`; `stopKeptCommands` in `session/session.ts`; `packages/core/src/util/process-identity.ts` |
| `f576ee0af5` | 2026-12-24 | `shellJobs` in the plugin input | `packages/plugin/src/index.ts`, `packages/opencode/src/plugin/index.ts` |
| `7c672f0206` | 2026-12-24 | Records that cannot be read fail nothing else | `readable`, `list`, `find` in `tool/shell/job-record.ts` |
| `64ca59e3c2` | 2026-12-28 | Fork merge with the limit that ends a call (`2026-10-11-tool-call-time-limit.md`). `failUnsettled` and the last snapshot use the tail that moved to `job-end.ts`; a command with a record keeps its longer stop, `STOP_MS` | `failUnsettled`, `withinGrace`, `kill` in `tool/shell.ts` |
| `3701cea9a7` | 2026-12-28 | Binding a tab to its session loads no project. It uses that of its own folder if it is loaded, and loads another only for a command recorded there; loading holds an owner admission, so a restart or a move was refused meanwhile, also with the setting off | `followCommands` in `cli/tui/worker.ts` |
| branch `kept-commands-idle` | 2026-12-30 | Waiting for a command that goes on without this process does not count as active work, so an idle tab can be put away or restarted meanwhile. Its matching lines and its end wait for the seal to be lifted, or for the next opencode. The history of a session is still not rewritten while any command runs | `park`, `whenOpen`, `runsCommands` in `packages/opencode/src/owner/quiescence.ts`; `over`, `kept` in `tool/shell.ts`; `follow` in `tool/shell/adoption.ts`; `drain` in `tool/shell/background-output.ts` |
| branch `moved-commands-survive` | 2026-12-30 | `turn` in the record; undo and stop reach a command an earlier opencode moved | `setTurn`, `running` in `tool/shell/job-record.ts`; `remember`, `noteReleased`, `noteFollowed`, `elsewhere` in `tool/background.ts`; `revert` in `session/revert.ts` |

## Accepted limits

- **Before going back to any older half:** switch `tools.keepOnRestart` off, and wait until `vibeterm-shell.ts --list` prints nothing or stop what it lists. The next two describe what happens otherwise.
- **Back to an older OMO:** it reports a command that still runs as lost, with a call that would start it again.
- **Back to an older opencode:** the command runs on, but nobody follows it or tells the session until a newer opencode opens it. Vibeterm's collector still enforces the limit.
- Two weeks after a command ended unseen, the collector drops its record.
- Only the case where one half was older from the start was run; going back while a command runs is judged from the code.
- A restart of the whole tmux server ends the commands, so it still waits for them.
- A stop does not find a child that put itself into a session of its own (`setsid`) and lost its parent before; on Linux the command's systemd scope finds it, on macOS nothing does.

## Verification

See the [session record](../sessions/2026-12-24-bash-survives-restart.md).

## Timeline

- 2026-12-24 [`ses_d5e1871a6ffeFMW9nm2j0ecrSn`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d5e1871a6ffeFMW9nm2j0ecrSn) ([record](../sessions/2026-12-24-bash-survives-restart.md)) - initial build, then the fixes for two reviews and the first part of the third. Evidence: `c5ad5c6c4a`, `5a1ac8780c`, `f576ee0af5`, `46eff90dc0`, `7c672f0206`.
- 2026-12-28 the same session - merged with `dev-nowaker` `6b432bee62` for the landing, switched off; the whole suite then found that binding a tab loaded a project. Evidence: `64ca59e3c2`, `3701cea9a7`.
- 2026-12-30 the same session - on top of the merge with the background calls (`f5132283e2`): the turn of a moved command is kept over a restart, and an undo knows commands that another opencode follows. Each new case in `shell-survival.test.ts` fails without its part.
- 2026-12-30 the same session - a real tab with a running command was never put away: the engine counted the command as active work and refused the seal. The tests of the parking side had a stand-in for opencode that did not. Covered by "a background command and the seal of its opencode" in `test/tool/shell-survival.test.ts`.

## Current maintenance notes

- `job.json`, `handle.json`, `result.json` and `notice.json` are a contract with opencode-tools `_lib/vibeterm-shell/job.ts`; OMO reads `handle.json`.
- Regenerate the SDK with `./packages/sdk/js/script/build.ts` after touching the events or the setting.
