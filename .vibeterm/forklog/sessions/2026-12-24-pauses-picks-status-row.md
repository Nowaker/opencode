# A person's pause wins, a hand pick stays, and the status row is safe to click

## Identity

- Workday: 2026-12-24
- Session: [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / darwin (mini)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `next-version-1224`
- Upstream base: `f5019b302d`
- Forklog commit: this file's introducing commit

## Goals

- Put the reviewed branches of several sessions together, in one version that is tested as a whole.

## Features touched

| Feature | Commits here | Reviewed as |
|---|---|---|
| [Hand pick stays](../features/2026-12-24-hand-pick-stays.md) | `e2846c9061`, `8d1d163940` | `abb00cf31b` |
| [Instant prompt](../features/2026-10-06-tui-instant-prompt.md) | `82592d24a1`, `25a6f2a368` | `354e92e0f6` |
| [Session pause](../features/2026-11-14-session-pause.md) | `306c8eaa07`, `3dba6797e2`, `3dd53c7e74`, `5d4511f826`, `af5d9eee21`, `384f8d0d1f` | `369478b4c3` |
| [Status row](../features/2026-12-23-status-row-messages.md) | `8d860d222a`, `ca7a9b5979` | `f840d804cc`, `ca7a9b5979` |

## Verification

- Every commit was picked unchanged from its reviewed branch, except `ca7a9b5979`, written here for a fault the review of `f840d804cc` found.
- `08ecfe20af` was left out: `62be3f0c64` (reviewed as `2a5f3ee9cf`) is the same test fix.

## Build and install

- Not built when this was written.
