# A leader setting with several keys no longer stops the start

## Identity

- Workday: 2026-12-31
- Session: `ses_d6dd076b5ffeeAyAwaXUKx2Iwk`
- Agent/platform: `Sisyphus - ultraworker` / `darwin`
- Repository: `vibeterm/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `leader-setting-takes-one-key`, cut from Saturday's version at `9d5eb6ba8c`
- Upstream base: `v1.19.6`
- Source result commit(s): `5945d50e9e`
- Forklog commit: this file's introducing commit

## User requests

TBD - no user prompt. Found by this session while trying the leader key on the loading screen; the coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` asked for it: "a setting must not keep OpenCode from starting".

## Goals

- `"leader": "ctrl+x,ctrl+g"` starts OpenCode. The first key leads, on the loading screen and after it.
- A leader that names no key OpenCode knows leaves `ctrl+x`, with the reason in the console.

## Constraints and non-goals

- One key leads. Several leaders at once would need a change in `@opentui/keymap`.
- A leader with a space in it, such as `ctrl+x g`, starts OpenCode but names a key nobody can press. That was so before.

## Features touched

None with a file of its own. The seam is `leaderKey` and `registerLeader` in `packages/tui/src/keymap.tsx`.

## Other delivered work

- `packages/web/src/content/docs/keybinds.mdx` says that one key leads.

## Verification

- `packages/tui/test/keymap.test.tsx`, "the leader setting ... leaves one leader key and OpenCode starts": three cases, all fail on the old code. With `visibility-keymap.test.tsx` 25 tests pass; types of the changed files are clean.
- `a867fd78a1`, desktop: types of `plugin`, `tui` and `opencode` clean; the whole of `packages/tui` 2485 passed, 1 skipped, 0 failed.
