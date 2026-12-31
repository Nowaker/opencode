# A Stop beside a paused turn

## Identity

- Workday: 2026-12-31
- Session: `ses_d922831f2ffe4BWvYBNEomy1aK`
- Agent/platform: Sisyphus - ultraworker / macOS (m1pro), work and tests on the NAS
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `stop-keeps-resting-turn`
- Upstream base: `v1.19.6`
- Source result commit(s): the two commits named in the feature
- Forklog commit: this file's introducing commit

## User requests

Quoted in [the feature](../features/2026-12-31-stop-beside-paused-turn.md).

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A Stop beside a paused turn leaves that turn alone](../features/2026-12-31-stop-beside-paused-turn.md) | introduced | `packages/opencode/test/session/pause.test.ts` |
| [ESC counts while a turn is still on its way](../features/2026-12-30-early-stop.md) | a `!` command in a paused session keeps its early ESC too | `packages/tui/test/component/prompt-early-stop.test.tsx` |

## Verification

- `pause.test.ts`: 320 passed with ten of the eleven new ones; the last, a Stop while the paused step still saves its snapshots, was added after that run and passes. Before the change, five cases failed: the command that is over, the background subagent and the three with a `/compact`. The others, a command that still runs among them, passed before too.
- `prompt-early-stop.test.tsx` 19, `run-state.test.ts` 6, `session-abort.test.ts` 1 and `httpapi-exact-abort.test.ts` 7 pass.
- Real terminal on the NAS, scratch home, scripted model, this branch from source: `!ls` with two Escapes 0 to 0.12 s after Enter, 25 times in each of three paused sessions, and the kept call was still there every time. Before, it was gone in three of three sessions.
- `/compact` with two Escapes there, five times in each of two sessions: without this change the call was dropped in both, with it the call ran after `/unpause` in both. The Stops arrived after the `/compact` had come to rest, so none of them canceled it. Once it ran after the unpause, two Escapes stopped it, two times out of two.
- OpenCode vt-1797 answers an abort with the unknown parameter with 200.

## Build and install

- Build command: not run
- Installed artifact: not installed

## Unknowns and blocked verification

- No test sends the parameter through the HTTP route; the real terminal does.

## Second round, after an outside review

The review by `ses_d36cf4bc2ffeyQ3IYYbdXr2n1K` cleared none of the parts. Done on 2026-12-31: a Stop while the paused step saves its snapshots keeps the turn, an early Stop names its requests, and the abort's answer tells whether the paused turn was kept.

Left, in this order:

1. `/compact` in the TUI, as a commit of its own: both `summarize` calls (`routes/session/index.tsx`, `dialog-message.tsx`) through `sdk.requests.send`, with the headers. The engine already takes the name. Tests: a Stop that overtakes a `/compact` in `pause.test.ts`, and the names in the TUI.
2. A test that sends the names through the HTTP route and reads `X-Opencode-Paused-Turn`, in `session-abort.test.ts`.
3. opencode-tools, `feat/stop-keeps-paused-turn`: say that the session is paused only when that header came.
4. One compiled build with the real-OpenCode test of opencode-tools, then the same reader again, by Fri Jan 8 18:00Z.
