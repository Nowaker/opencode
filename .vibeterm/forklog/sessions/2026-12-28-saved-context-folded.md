# The saved context of a summary is one line until it is clicked

## Identity

- Workday: 2026-12-28
- Session: `ses_d447e4b30ffeFTfT1bGTN6ZwN7`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/fold-saved-context`, on `copy-modes` (`1e3dccd288`), whose expanded copy it uses
- Upstream base: `f5019b302d`
- Source result commit(s): `4ef8be75d5`; opencode-tools `f10aefa52`
- Forklog commit: this file's introducing commit

## User requests

See the [feature](../features/2026-12-28-saved-context-folded.md#original-request), relayed verbatim by the forks coordinator, [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu).

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [The saved context of a summary is one line](../features/2026-12-28-saved-context-folded.md) | added: `4ef8be75d5` | `saved-context.test.ts`, `saved-context.test.tsx`, `copy-modes.test.tsx`, real tab |

## Verification

- `packages/tui`: the whole suite 1811 pass, 1 skip, 0 fail; typecheck clean. The three tests of the line, the setting and find failed before the change.
- Real tab from source on a throwaway tmux socket with scratch directories and Oh My OpenAgent's TUI plugin, on a real summary of 35 KB: folded at 120x40 and 60x40, open after a click, and open from the start with the setting `false`.
- opencode-tools `f10aefa52`: 71 tests pass; the entry equals the one generated from this branch's schema; setting it in Vibeterm writes `transcript.collapse_saved_context` to a scratch `tui.json`.

## Build and install

- Not built: the check ran from source.
- Installed artifact: not installed
