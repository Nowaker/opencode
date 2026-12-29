# A paused session shows its pause whatever project it is filed under

## Identity

- Workday: 2026-12-28
- Session: `ses_d447e4b30ffeFTfT1bGTN6ZwN7`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/paused-footer-on-open`
- Upstream base: `f5019b302d`
- Source result commit(s): `b94bfa238c`, `6abfc3989b`
- Forklog commit: this file's introducing commit

## User requests

The forks coordinator, [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> NO "paused" FOOTER after reopening: please find out, that's your next job, P2, because that footer is the one line Damian would have needed.

> Please keep it to that: look the pause up for the open session itself, not for the folder's project.

## Findings

- A TUI asks `GET /session/status` when it starts. The answer names only the stored pauses of its directory's project (`SessionPause.list`). A pause taken with `hold_wakes` and an ordinary one behave the same.
- A session can be filed under another project ID than its directory's. On the NAS, 145 unarchived top-level sessions of opencode-tools carry the ID of `gitlab.com/nowaker/opencode-tools`, while the remote there is `gitlab.com/Nowaker/opencode-tools`. Their tabs opened without the paused footer.
- [`ses_d6360f8c4ffeX1UrLr16ngUAVF`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6360f8c4ffeX1UrLr16ngUAVF) repairs the stored IDs. Until then, other readers of `/session/status`, such as OMO, still miss such a pause.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Session pause](../features/2026-11-14-session-pause.md) | fixed: `6abfc3989b` | `prompt-paused.test.tsx`, real tab |
| [Status row messages](../features/2026-12-23-status-row-messages.md) | extended: `b94bfa238c` | `prompt-paused.test.tsx`, real tab |

## Verification

- `packages/tui`: `bun typecheck` clean; the whole suite 1760 pass, 1 skip, 0 fail. Each new behavior's test failed before its change.
- Real tab on a throwaway tmux socket with scratch directories: a session paused with `hold_wakes` and filed under another project ID, opened in its own directory. `1.19.6-vt-1420-f5019b302d` shows no footer. The build of this branch, `1.19.6-vt-1422-f5019b302d`, shows it with the time on the local clock, and `/unpause` clears it.

## Build and install

- Build command: `.vibeterm/build.sh --build-only --target linux-x64`
- Installed artifact: not installed
