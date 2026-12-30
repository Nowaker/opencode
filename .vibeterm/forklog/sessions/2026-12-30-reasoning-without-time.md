# A thought without a time no longer crashes the TUI

## Identity

- Workday: 2026-12-30
- Session: `ses_d447e4b30ffeFTfT1bGTN6ZwN7`
- Agent/platform: Sisyphus - ultraworker / Linux (nas, tests on the desktop)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/reasoning-without-time`, on `9d54ab71f0`
- Upstream base: `f5019b302d`
- Source result commit(s): `434ecb9d80`
- Forklog commit: this file's introducing commit

## User requests

From the forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu`, after this session reported what was left of `37b36f4f5a`:

> REASONING WITHOUT A TIME: good that you looked further, a whole screen lost to one null is P2; comparing with null as be7a161c9b does is right.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Settled history leaves memory once nothing shows it](../features/2026-12-22-bounded-offscreen-history.md) | extended | `434ecb9d80` |

## Cause

An engine older than the TUI can send an absent field as null. `be7a161c9b` made the check for finished history accept that. The thought row and its "still thinking" check still read `time.end` directly.

`37b36f4f5a` on `tui-early-lists-null-time` had the missing guards. That branch is on no remote and was never landed; this commit replaces its part for thoughts.

## Verification

- `test/routes/session/reasoning-time.test.tsx` and the new lines in `transcript-filter.test.ts` failed before the fix and pass since.
- `packages/tui`: `bun run typecheck` clean; the whole suite on the desktop 2391 pass, 1 skip, 0 fail.

## Build and install

- Not built or installed.

## Unknowns and blocked verification

- Not tried in a real tab: no engine that sends the null was at hand.
