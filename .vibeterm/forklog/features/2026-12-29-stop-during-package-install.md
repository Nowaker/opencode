# A process told to stop during a package install stops

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/stop-during-package-install`
- First local commit: `786bc81479`
- Current local commit(s): `786bc81479`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Release note

- `opencode serve` stops at the first SIGTERM also while it installs the packages of a config folder in the background.

## Original request

No user prompt. `test/cli/serve/prompt-origin.test.ts` was red on the plain build of 2026-12-29; the forks coordinator (`ses_d63d4bd4cffe1wuhnRs1HsBQAu`) asked for the cause before any change to the test.

## Goals

- A signal that would end the process still ends it when it comes during an install, after the installer has rolled back.

## Non-goals

- Changing what the TUI and `opencode run` do with a signal they handle themselves.
- Changing `@npmcli/arborist`.

## Rationale and constraints

- `@npmcli/arborist` catches SIGTERM, SIGHUP and SIGINT while it writes packages. It sends the signal again only on `beforeExit`, which a server never reaches, so the signal was lost.
- The installer's error is no reliable sign of a signal: a download that fails at that moment hides it. A first version relied on it, and its test stayed red.
- `proper-lockfile` brings `signal-exit`, which ends the process only when nobody else listens. A listener of ours therefore has to end the process itself while the installer does not listen.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `786bc81479` | 2026-12-29 | The signal is noted during an install and sent again once the last one has ended | `passOn` in `packages/core/src/npm-signals.ts`; `reify` in `packages/core/src/npm.ts` |

## Verification

- [Run 52538880617](https://github.com/Nowaker/opencode/actions/runs/52538880617): without the fix the new test is red and `prompt-origin` is red three times out of three; with it the new tests are green three times and `prompt-origin` five times. Types of `packages/core` clean.
- The whole suite has not run on this branch, and SIGHUP and SIGINT have no test of their own.

## Timeline

- 2026-12-29 [`ses_d4db291bdffehWu2pACjNqDGuk`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d4db291bdffehWu2pACjNqDGuk) found the cause and fixed it.

## Current maintenance notes

- After a bump of `@npmcli/arborist`, check whether its `lib/signal-handling.js` still waits for `beforeExit`. If it doesn't, `npm-signals.ts` can go.
