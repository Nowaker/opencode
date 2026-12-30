# Any tool call that takes long moves to the background

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/background-calls`, `fix/stop-names-the-run`
- First local commit: `6320d29c47`
- Current local commit(s): `6320d29c47` to `11489095ed`, `93ae78d1a5` to `b4de9e7193`; with the surviving background commands in `f5132283e2`, with `1ee2b793b9` (`next-build-0101`) in `af6ef6872e`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Release note

- A running tool call no longer keeps the model from reading a prompt. It moves to the background after 10 seconds when a message waits, and after 60 seconds without one. The times can be set in general and per tool. Off until `tool_background` is set.

## Original request

> all down to 1m. both setting configurable, and even per-tool name configurable. each tool name has a setting entry, without a value.
>
> implement; open questions are just details to tune on the go.

## Goals

- Built-in, plugin and MCP calls move alike, and bash commands follow the same two times.
- The call itself is not restarted or cut. Its result is reported once, by `shell.background.exited`. The engine starts no turn for it.
- Stopping the turn stops lookups, commands and subagents of the running step. A call that may be changing something finishes. What had already moved goes on until somebody stops it a second time.
- A stop and an undo say no more than they know: only a command whose process is gone and a call that had ended by itself have "ended".
- Whoever stops a turn is told what still runs, the subagents a plugin launched in the background included. Those, and commands put there on purpose, stop only when somebody names them.
- A subagent that is continued keeps its ID, so a stop can also name the run somebody was shown. A late stop then leaves the later run alone and says that it goes on (`continued`).
- An undo changes no file while something in the undone part may still write: it stops moved commands and waits up to 10 seconds for them, and refuses beside any other moved call that is not a lookup.
- A call that nothing waited for at its end is reported as `unknown`, never as failed.

## Non-goals

- A subagent's calls don't move: it could end its turn without their results.
- `opencode run` moves nothing, because it exits with its turn.
- A copy of a session made by anything but OpenCode's own fork isn't told that it won't get the result.
- A subagent a plugin has queued but not started has no session yet, so nothing can list it.
- A killed OpenCode publishes nothing. Whoever delivers the results tells the session that the outcome is unknown; Vibeterm's collector does (`_lib/background-calls` in opencode-tools).
- `ended` for a subagent speaks only of that one, not of those it launched itself, although these are told to stop with it.
- A tool that ignores being told to stop is no longer known to run, so an undo cannot wait for it.

## Rationale and constraints

- The answer the model has read is never rewritten, which would break the prompt cache. The late result comes as a message of its own.
- An `endTurn` in a late result is dropped: its step is over.
- What never moves is a property of the tool (`background: false`), not a list in the clock.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `6320d29c47` | 2026-12-26 | A message moves the turn's bash commands | `shellDue` in `packages/opencode/src/tool/background.ts` |
| `c60d0be0f2` | 2026-12-26 | The clock, the move, the settings and the plugin API | `supervise` in `packages/opencode/src/tool/background.ts`; `guard` in `packages/opencode/src/session/tools.ts`; `backgroundHost` in `packages/opencode/src/session/prompt.ts` |
| `8a8d6049ab` | 2026-12-26 | A fork says that a running call's result goes to the original session | `disownBackgroundWork` in `packages/opencode/src/session/session.ts` |
| `a4b0964560`, `edee329a2e`, `8e4c3e0b57`, `e39957b8e7` | 2026-12-26 to 2026-12-29 | What a stop leaves running, how a second one ends it, and the line in the TUI | `running` and `stopLeft` in `packages/opencode/src/tool/background.ts`; `packages/tui/src/component/prompt/left-running.ts`; the two routes under `/experimental/session/{sessionID}/background` |
| `a9a721e863`, `484c1ad3c1` | 2026-12-29 | A plugin's background subagents in the list of what still runs, and their stop by name | `running` and `stop` in `packages/opencode/src/session/background-task.ts` |
| `6fcc38f7b7`, `a6958cd06c` | 2026-12-29 | Undo beside background work | `stopUndone` and `changing` in `packages/opencode/src/tool/background.ts`; `packages/opencode/src/session/revert.ts` |
| `93ae78d1a5`, `b4de9e7193` | 2026-12-29 | The run in the list and in the stop | `current` and `cancelRun` in `packages/opencode/src/session/run-state.ts`; `cancelWith` in `packages/opencode/src/effect/runner.ts` |

## Verification

- [Run 52501652056](https://github.com/Nowaker/opencode/actions/runs/52501652056): types of `schema`, `core`, `plugin`, `opencode` and `tui`, and the focused tests green, those of `tool_background` three times. The run itself ends red only because the generated SDK was not committed yet.
- [Run 52490937749](https://github.com/Nowaker/opencode/actions/runs/52490937749), the whole suite before the last fixes: nothing red that is not red without the series.
- After the rebase onto `bb46d4af7d`, `9becc5ce51`: [run 52516903296](https://github.com/Nowaker/opencode/actions/runs/52516903296), the whole suite. Only `cli/serve/prompt-origin` and `snapshot/snapshot` were red beyond the baseline, and [run 52520751601](https://github.com/Nowaker/opencode/actions/runs/52520751601) shows both red three times out of three on `bb46d4af7d` alone.
- With stage 1 of the commands that survive a restart, `f5132283e2`: [run 52653764149](https://github.com/Nowaker/opencode/actions/runs/52653764149), the whole suite, nothing new red.
- `b4de9e7193`, the stop that names a run: [run 52659751699](https://github.com/Nowaker/opencode/actions/runs/52659751699), types and focused tests green except `undo changes no file while a command cannot be stopped`. The test's command emptied its file before each write and was stopped in between; the test is corrected in the commits of `2026-12-26-undo-stays-open.md`.
- [Run 52663237752](https://github.com/Nowaker/opencode/actions/runs/52663237752), the whole suite on `b4de9e7193`: only `snapshot/snapshot` red beyond the baseline, in the test that also fails on `bb46d4af7d` alone.
- A real OpenCode in real tabs with Vibeterm's half (`opencode-vibeterm-spawn-plugin/tests/background-calls.runtime.test.ts`), built before the rebase: a late result starts one request and is in it once, a paused session holds it, a prompt typed during a call is read before the call ends, and a killed or closed OpenCode is told once as unknown.
- The same tests, a hand-run script for typed prompts, quiet messages and three Escapes, and the stop of an OMO subagent by its ID, on `b006cd52fb` in real tabs on Dec 30: green. OMO's own note about the cancelled subagent still started a turn in the stopped session; the running section (`stop-by-name`) fixes that.
- `afc3fc4217` in real tabs on Dec 30, with Vibeterm's half on that day's tree: all eight cases of `background-calls.runtime.test.ts` green, among them that no call moves while Vibeterm sets no `tool_background`.
- Not done yet: the installed build in a real tab, with a long worktree call and a long search.

## Timeline

- 2026-12-26 [`ses_d4db291bdffehWu2pACjNqDGuk`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d4db291bdffehWu2pACjNqDGuk) wrote the series.
- 2026-12-29 an outside review (`ses_d3f17933affe6G8dyOmqH8wS3T`) found two statements that weren't true and three open decisions; the forks coordinator decided them the same day. Its third look and its look at the stop that names a run ended without open points.
