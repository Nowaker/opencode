# A TUI plugin's package names are looked up once

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/opentui-lookup-recursion`, carried over as `fix/tui-plugin-lookups`; opentui fork `Nowaker/opentui`: `fix/runtime-plugin-lookup-recursion` (`4db5871d9c`, on `main-nowaker`), upstream PR head `fix/runtime-plugin-lookup-recursion-upstream` (`ab1ef37862`, on `main` v0.9.19), not filed
- First local commit: `69fa4ef3e7`
- Current local commit(s): `61188fea0d`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`

## Original request

From the coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2026-12-27:

> OPENTUI: yes, add 4db5871d9c to patches/@opentui%2Fcore@0.4.5.patch on a branch of our OpenCode fork, with its forklog. It goes with the next fork build after the hang fix. Don't push dev-nowaker. Nothing gets filed upstream until Damian says so

## Goals

- Loading a TUI plugin leaves no memory behind for text that only looks like an import, nor for a package name with a dot in it.

## Non-goals

- Reading a plugin's imports with a real parser instead of OpenTUI's patterns.

## Rationale and constraints

- The TUI loads external plugins through OpenTUI's runtime plugin. It looks package names up with `import.meta.resolve`, in its catch-all `onResolve` and while it rewrites a file's text. Bun asks `onResolve` about every package name whose last dot is followed by a letter (`pkg/file.js`, `dotted.pkg`), so the lookup called itself until the stack overflowed. The error was swallowed; the memory of about 2,000 levels, outside the JS heap, stayed.
- A comment in Vibeterm's interface plugin was enough: OpenTUI's patterns took `from "this process was`, a line break and `handed a prompt that mentions navbar.ts"` for an import. That left 1,066 blocks of 40 KiB and 2,178 of 7 KiB behind. With the guard alone, and the comment still there, 45 and 55.
- That comment is reworded since 2026-12-28 (opencode-tools `64df746232`), so with today's plugins the fix saves nothing. It keeps the next comment, or a package name with a dot, from bringing the waste back.
- Fixed at the source in the opentui fork and consumed here through the `bun patch` of the pinned `0.4.5`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `69fa4ef3e7` | 2026-12-27 | A name already being resolved is left to Bun; an import name ends on the line it starts on | `patches/@opentui%2Fcore@0.4.5.patch` (`resolveFromParent` and `resolveImportSpecifierPatterns` in `runtime-plugin.js`); `packages/opencode/test/cli/tui/plugin-loader-lookups.test.ts` |
| `61188fea0d` | 2026-12-30 | The same change on a newer base, in one `runtime-plugin.js` section with the synchronous loaders of [TUI plugins can require() their own modules](./2026-12-23-plugin-require.md) | the same |

## Verification

- `plugin-loader-lookups.test.ts` passes; without the patch it fails.
- `native-session-owner.test.ts` (9 tests) and `native-activity-runtime.test.ts` (3) pass with the patch on the asgard test VM. The first needs a limit of 120 s per test there: with its own 30 s some tests time out under load, with and without the patch. `startup-title.test.ts` and `approved-action` fail on that VM without the patch too.
- opentui fork: runtime plugin tests of `core` and `solid` pass, on `main-nowaker` and on upstream `main`.
- 2026-12-30, on `9d54ab71f0` on the desktop: the lookup test fails without the patch and passes with it, and the 9 tests of `plugin-loader-entrypoint.test.ts` pass.
- Growth of a process that loads a TUI plugin, same day, three rounds, without / with the patch: Vibeterm's interface plugin (opencode-tools `a5032b67b1`) 30-31 / 30-31 MB; OMO's (`cbf6485cd4`) 4 / 3-4 MB; Vibeterm's from before the comment was reworded (`cdb64d64f0`) 86-87 / 26-27 MB, where one name was looked up about 2,175 times.
- Not yet: a real tab on a build with this patch.

## Timeline

- 2026-12-27 [`ses_d5e55efceffef1l36Z15xNi4ay`](../sessions/2026-12-27-tui-plugin-lookups.md) - introduced. Evidence: commit above, session Verification.
- 2026-12-30 [`ses_d5e55efceffef1l36Z15xNi4ay`](../sessions/2026-12-30-tui-plugin-lookups.md) - carried over to `9d54ab71f0`, because no build had taken it. Evidence: `61188fea0d`, Verification.

## Current maintenance notes

- `runtime-plugin.js` carries two of our changes. A merge that brings them from two branches leaves two sections for the file in the patch, without a conflict: make it one section again.
- On an opentui bump: if the new version contains the fix, drop the `runtime-plugin.js` part of the patch. Otherwise port it again; the pull request text is in the opentui fork, `.vibeterm/forklog/pr-queue/02-runtime-plugin-lookup-recursion.md`.
- opencode-tools compares its copy of these patterns with the installed ones (`opencode-vibeterm-route-plugin/import-search.test.ts`). It accepts the patched ones from opencode-tools `730d6fbf04` on.
