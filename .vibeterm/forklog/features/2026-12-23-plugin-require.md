# TUI plugins can require() their own modules

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `plugin-loader-require`
- First local commit: the commit that adds this file
- Current local commit(s): the commit that adds this file
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none. The fault is in OpenTUI 0.4.5 (`anomalyco/opentui`).

## Original request

None from Damian. The forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) asked for a check of the lazy `require()` calls that Vibeterm's TUI plugins reach, after settings reads, the queue shortcut and clicks on session ids had failed on them.

## Goals

- `require()` of a plugin's own TypeScript or JavaScript module works on the TUI thread, as it does in the server worker.

## Non-goals

- `require()` of a module that imports `@opentui/*` or `solid-js`: OpenTUI hands those over through asynchronous virtual modules, which were not changed or tested.

## Rationale and constraints

- OpenTUI's runtime plugin support sends every source file outside `node_modules` through an asynchronous `onLoad`. Bun refuses to `require()` such a module with `TypeError: require() async module`, even when it is loaded already, so awaiting an import first does not help.
- Nothing in those loaders needs to be asynchronous: they read one file and run Babel, which has `transformSync`.
- The alternative was to rewrite every lazy `require()` a Vibeterm TUI plugin can reach, about 40 calls, and to keep new ones out.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| this one | 2026-12-23 | the source loaders of `@opentui/solid` and `@opentui/core` are synchronous | `patches/@opentui%2Fsolid@0.4.5.patch` (`scripts/solid-plugin.js`, `scripts/solid-transform.js`), `patches/@opentui%2Fcore@0.4.5.patch` (`runtime-plugin.js`) |

## Verification

- `packages/opencode/test/cli/tui/plugin-loader-entrypoint.test.ts`: the new test fails without the patches; 9 pass with them. It also loads one module by `require()` then `import()` and one the other way round: each runs once and both ways hand out the same object.
- Manual surface, throwaway tmux socket and scratch homes, one TUI plugin requiring 16 Vibeterm modules: the installed `1.19.6-vt-1263-f5019b302d` refused all 16, this tree run from source loaded all 16.

## Timeline

- 2026-12-23 [`ses_d8364b730ffe2xuuSleKn2rg0g`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d8364b730ffe2xuuSleKn2rg0g) - initial build.

## Current maintenance notes

- Not measured yet: whether the synchronous loaders slow the start. The compiled binary is compared with the one before it, cold and warm, before this is installed.
- An OpenTUI bump: look for `async` in the `onLoad` handlers of those two files. The test above fails when one is back.
