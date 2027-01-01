# Closing a tab ends its file watchers first

## Identity

- Workday: 2026-12-23
- Session: [`ses_d63614081ffe82fwaUbRl4Y8KI`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63614081ffe82fwaUbRl4Y8KI)
- Agent/platform: `Sisyphus` on `anthropic/claude-opus-5-6` / darwin (mini; built and tested on m4max)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `close-watchers-first`
- Upstream base: `f5019b302d`
- Source result commit(s): `ec175003dd`, `cd637b0bf7`
- Forklog commit: this file's introducing commit

## User requests

- See the feature.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` | `close-watchers-first` | `5b04f34737` | `cd637b0bf7` | two fix commits |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Closing a tab ends its file watchers before the worker](../features/2026-12-23-watchers-end-first.md) | new | script runs, TUI runs and tests in the feature |

## Build and install

- Not built or installed by this session.

## Commit provenance

- `ec175003dd` - end the file watchers before the worker is terminated
- `cd637b0bf7` - wait for the file watchers when disposal is refused too
- `daa6f585e0` - test only, from branch `watcher-test-error` (`2225e1badc` there): the worker says what failed instead of running into the timeout
- Required trailer: `AI-Session-ID: ses_d63614081ffe82fwaUbRl4Y8KI`

## Unknowns and blocked verification

- Whether the crashes on m2pro stop can only be seen once a build with this change runs there.
