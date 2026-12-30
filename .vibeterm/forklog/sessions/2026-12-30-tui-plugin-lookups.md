# A TUI plugin's package names are looked up once, carried over

## Identity

- Workday: 2026-12-30
- Session: [`ses_d5e55efceffef1l36Z15xNi4ay`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d5e55efceffef1l36Z15xNi4ay)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / linux (NAS, tests on the desktop)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/tui-plugin-lookups`, on `9d54ab71f0`
- Upstream base: `f5019b302d`
- Source result commit(s): `61188fea0d`
- Forklog commit: this file's introducing commit

## User requests

From the coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2026-12-30:

> YOURS: a002389101 / 69fa4ef3e7, P1, because memory comes first now: a TUI plugin's package names are looked up once, about 55 MB less per open tab. TRAP: patches/@opentui%%2Fcore@0.4.5.patch already has another change to runtime-plugin.js (e9be445b89), and a merge gives two sections for that file; generate the patch again. Measure a real tab before and after on m2pro.

## Goals

- The fix of 2026-12-27, which no build had taken, sits on the current base with one patch section for `runtime-plugin.js`.

## Constraints and non-goals

- `dev-nowaker` is not pushed by this session.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A TUI plugin's package names are looked up once](../features/2026-12-27-tui-plugin-lookups.md) | carried over; saves nothing with today's plugins | `plugin-loader-lookups.test.ts`, red without the patch; figures in the feature's Verification |
| [TUI plugins can require() their own modules](../features/2026-12-23-plugin-require.md) | preserved | `plugin-loader-entrypoint.test.ts`, 9 pass |

## Verification

- The installed `runtime-plugin.js` has blob `45a830c60a`: the file of `9d54ab71f0` (`8024ef3a63`) plus the change of `69fa4ef3e7`.
- Tests and figures: the feature's Verification, entries of 2026-12-30.

## Build and install

- Build command: not run.
- Installed artifact: not installed.
