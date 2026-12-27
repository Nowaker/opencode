# A TUI plugin's package names are looked up once

## Identity

- Workday: 2026-12-27
- Session: [`ses_d5e55efceffef1l36Z15xNi4ay`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d5e55efceffef1l36Z15xNi4ay)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / linux (hania-arch)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/opentui-lookup-recursion`, on `e351c93275`
- Upstream base: `f5019b302d`
- Source result commit(s): `69fa4ef3e7`
- Forklog commit: this file's introducing commit

## Goals

- Carry the opentui fork's `4db5871d9c` in the patch of `@opentui/core` 0.4.5, found while looking for what fills a tab's memory outside the JS heap.

## Constraints and non-goals

- `dev-nowaker` is not pushed by this session, and nothing is filed upstream before the user says so.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A TUI plugin's package names are looked up once](../features/2026-12-27-tui-plugin-lookups.md) | introduced | `plugin-loader-lookups.test.ts`, red without the patch |

## Verification

- Ran on the asgard test VM on this tree: `plugin-loader-lookups.test.ts` red without the patch and green with it. `native-session-owner.test.ts` (9 tests) and `native-activity-runtime.test.ts` (3) pass with the patch on the asgard test VM. The first needs a limit of 120 s per test there: with its own 30 s some tests time out under load, with and without the patch. `startup-title.test.ts` and `approved-action` fail on that VM without the patch too.
- The commits were made from the same files without a checkout on hania-arch, because that machine was reserved for a measurement.

## Build and install

- Build command: not run.
- Installed artifact: not installed.
