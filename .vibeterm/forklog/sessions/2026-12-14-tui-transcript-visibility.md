# Visible prompt refusals, backgrounded Bash calls and entry times in the TUI transcript

## Identity

- Workday: 2026-12-14
- Session: [`ses_d885410d8ffel83H6dWMFM5Kqc`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d885410d8ffel83H6dWMFM5Kqc), worker for fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv) (m4max)
- Agent/platform: `Sisyphus` (anthropic/claude-opus-5-5) / `linux` (hania-arch)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/tui-transcript-visibility` (from `dev-nowaker` `0976097edf`)
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `cb12fd20b7`, `44b67d0bba`, `6442b82c01`, `371b6449b6`; Oh My OpenAgent `7420ba8b01`
- Forklog commit: this file's introducing commit

## User requests

> tui improvement (maybe affects portal also): cannot just be a stupid error message telling me to check the logs. need an actual error in the chat log so the user can see what the issue is. an error message in opencode log would only be acceptable for real exceptions. not deliberate blocks like from omo.

> executed in ses_2067af02f0018YmbbmIJmy3dKJ, i clicked send to background in tui, and the output didn't seem to indicate sending to background actually happened. the call output looks like it finished cleanly, that's it. there are no other entries in the chat log about a background tool call, any id or anything to abort it. something that we normally see, afair. the final report only got queued when it was finished

> add: read mid-turn [TIMESTAMP HERE] - so it's clear how long it waited. and screen all entries that end up in tui chat log - for missing properties like time submitted, how long it ran (if it applies), etc. - and add where missing. all of these elements that we add on top of opencode defaults should be tui.conf configurable, like all the other ones we added.

## Goals

- A deliberate refusal reaches the transcript with its own message; real exceptions keep "Unexpected server error".
- A backgrounded Bash call shows its job ID, how to stop it, and links its result.
- Every transcript entry shows the times its data has, each addition behind a `tui.json` knob.

## Constraints and non-goals

- `dev-nowaker` on hold: no push, no build or install, no merge; this forklog commit sits on the feature branch to move onto `dev-nowaker` with it.
- No live opencode data or config touched; real TUI runs used scratch XDG directories and throwaway tmux sockets under `.vibeterm/tmp/qa-tui-transcript`.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `~/projects/webapps/opencode` | `fix/tui-transcript-visibility` | `0976097edf` | this forklog commit | cherry-pick `5adb691d96` as `cb12fd20b7` (SDK types regenerated), three commits, forklog |
| `~/projects/forks/oh-my-openagent` | `hephaestus-prompt-refusal` | `d2fe93e157` | `7420ba8b01` | commit |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A chat.message hook can refuse one prompt](../features/2026-12-11-chat-message-prompt-refusal.md) | carried to this branch, NOT SENT row added | `cb12fd20b7`, `44b67d0bba`, OMO `7420ba8b01` |
| [Run bash commands in the background](../features/2026-11-10-bash-background.md) | TUI shows backgrounded calls | `6442b82c01` |
| [Transcript entries say when they were sent and when a mid-turn prompt was read](../features/2026-12-14-transcript-entry-times.md) | added | `371b6449b6` |

## Other delivered work

- The prompt-refusal wire shape (`400 {"name":"PromptAdmissionError","data":{"message","possiblyAccepted":false}}`, no `session.error`) was sent to the Portal coordinator `ses_d899fd6f5ffesJHXGcHPvgrW4G` (delivery `dlv_000000000001GVO4cIHMNfjIiF`).

## Verification

- Focused tests and red->green per feature: see each feature's Verification section.
- `bun typecheck` in `packages/tui` clean after each commit.
- bg-send root cause from the stored part of `msg_233e8b819001nxQ4m70LsOVFJE` / `prt_233e9aed00015GV5eKpQ6vMhNa` (2026-12-01 17:21 CST, desktop): `state.status: "completed"`, `metadata.background: true`, `metadata.jobId: "bash_233e9af210010T1KzcmD8YP9Tn"`, `metadata.outputPath`, and `metadata.output: "== 10.5.111.253\n"`. `Shell` drew only `metadata.output`.

## Build and install

- Build command: not run
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `cb12fd20b7` - typed prompt refusal on every prompt route (cherry-pick of `5adb691d96`)
- `44b67d0bba` - NOT SENT transcript row
- `6442b82c01` - backgrounded Bash call row
- `371b6449b6` - entry times and `entry_details` knobs
- Required trailer: `AI-Session-ID: ses_d885410d8ffel83H6dWMFM5Kqc`

## Unknowns and blocked verification

- A background job stopped from the TUI in plain opencode keeps reading IN BACKGROUND after a re-render, because only Vibeterm delivers the exit notice that turns it into BACKGROUND DONE. Whether the spawn plugin delivers a `vibeterm_bash_exit` notice for a job stopped this way was not checked.
- Portal does not yet render the NOT SENT row or the background job row.
