# A drag from [ actions ] copies nothing

## Identity

- Workday: 2026-12-29
- Session: [`ses_d463a755effeU7X1RHV7y8gnde`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d463a755effeU7X1RHV7y8gnde)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / linux (nas)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `actions-drag`
- Upstream base: `f5019b302d`
- Source result commit(s): `8967546a77`, `50d14c064d` (test only)
- Forklog commit: this file's introducing commit

## User requests

Coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), 2026-12-28, on a fault found while fixing **Send to background**:

> The drag from [ actions ] is the same one-line fix: P3, as a commit of its own on a branch of its own, whenever you like.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` | `actions-drag` | `bb46d4af7d` | `50d14c064d` | two commits, not landed |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Tool call box](../features/2026-12-27-tool-call-box.md) | changed: a drag from **[ actions ]** copies nothing | `8967546a77` |

## Verification

- The new test in `tool-box.test.tsx` fails without the fix (the drag copies "so far") and passes with it, five runs in a row; a click still opens Message Actions.
- In a throwaway tab on the NAS with Oh My OpenAgent loaded, 80 columns: a drag from **[ actions ]** leaves the clipboard alone, a drag from the text to the button copies the text without the button, and a click opens Message Actions.
- GitHub run `actions-drag-1` on `8967546a77`: types pass, 240 of 240 tui test files pass (2,212 tests). One file outside tui was red once and green on its retry, and is not on the baseline: `packages/core/test/database-write-hold.test.ts`.
- That one is older than this branch. Its fixture created a table on the measured connection, and on a slow disk that was logged as a hold of its own. `50d14c064d` creates the table on another connection. With the threshold at 1 ms the setup was logged in 6 of 6 runs before and in none of 6 after; the file passes four times in a row.

## Build and install

- Not built, not installed.
