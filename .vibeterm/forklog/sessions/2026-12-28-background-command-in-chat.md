# A command sent to the background says so in its call

## Identity

- Workday: 2026-12-28
- Session: `ses_d447e4b30ffeFTfT1bGTN6ZwN7`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/background-command-in-chat`, on `copy-modes` (`1e3dccd288`), whose call box it needs
- Upstream base: `f5019b302d`
- Source result commit(s): `6aafa9890d`, `bde3f82010`
- Forklog commit: this file's introducing commit

## User requests

Damian, 2026-12-15 (`msg_277692b31001rXGvXNCWuJE1as`), relayed verbatim by the forks coordinator, [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> i clicked send to background in tui, and the output didn't seem to indicate sending to background actually happened. the call output looks like it finished cleanly, that's it. there are no other entries in the chat log about a backkground tool call, any id or anything to abort it. something that we normally see, afair.
>
> the final report only got queued when it was finished

## Findings

- The place in the box is the one [`ses_d463a755effeU7X1RHV7y8gnde`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d463a755effeU7X1RHV7y8gnde), who built it, suggested.
- `6442b82c01` passed `toolResultForSessionID` with its stop. The engine then reports the stop as the agent's own `background_cancel`, and Vibeterm sends no exit notice, so the agent would not learn that a person stopped its command.
- A background command dies with its engine, and nothing reports it. So until an end is known the line says only that the command was sent there, and Stop answers "not running any more".

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Run bash commands in the background](../features/2026-11-10-bash-background.md) | extended: `6aafa9890d`, `bde3f82010` | `background-ends.test.ts`, `tool-box.test.tsx`, `copy-modes.test.tsx`, `shell-background.test.ts`, real tab |

## Review

The outside review of `34f4e43936` found, fixed in `bde3f82010`:

- A notice quoted in other text, or a real one whose command or output quoted another, ended a command that was still running. A notice now counts only with its record, which proves that the text is unchanged since it arrived, not who sent it: one pasted with its `[vibeterm_metadata]` head still counts. The coordinator accepted that, because a real notice exists only once its command has ended.
- Every `bash_` ID in an answer of `background_cancel` counted, although it quotes the command's text.
- **Stop** in a fork stopped the original session's command, because a fork copies the call with its ID and the server checked no owner.
- The whole history was read on every new part, also in a session without a background command.

## Verification

- `bde3f82010`: `packages/tui` 1814 pass, 1 skip, 0 fail; `shell-background.test.ts` and `job.test.ts` 44 pass; typechecks clean in `core`, `opencode`, `tui` and `sdk/js`. Each finding's tests failed before it.
- Real tab from source at 120 and 60 columns with Oh My OpenAgent's TUI plugin, in opencode-tools' delivery harness (`startDeliveryInboxRuntime`) with its real inbox and watcher: the notice of a command that ended, and the one of a command stopped with **Stop**, arrive with their record, and the line shows `completed with exit code 0` and `stopped`.
- `packages/tui`: the whole suite 1809 pass, 1 skip, 0 fail. After it the line moved above the time and the actions for a call without output, and the copy test got one more case; the three files around it pass (45). Typecheck clean there and in `packages/opencode`.
- `packages/opencode`: `shell-background.test.ts` and `shell-timeout-promotion.test.ts` 33 pass. The new tests failed before the change.
- Real tab from source on a throwaway tmux socket with scratch directories, Oh My OpenAgent's TUI plugin and Vibeterm's spawn plugin, at 120 and 60 columns: a click on **Send to background** gives the line with the ID, **Stop** ends the command, and the spawn plugin logs that it sent the exit notice. Vibeterm's delivery watcher does not run in that setup, so the text of a notice was pasted into the session; the line then shows how the command ended.

## Build and install

- Not built: the check ran from source.
- Installed artifact: not installed
