# Idle TUIs stop paying for fff's file watcher

## Identity

- Workday: 2026-12-22
- Session: [`ses_d63614081ffe82fwaUbRl4Y8KI`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63614081ffe82fwaUbRl4Y8KI)
- Agent/platform: `Sisyphus` on `anthropic/claude-opus-5-5`, then `anthropic/claude-opus-5-6` / darwin (mini)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fff-on-demand`; `share-location-services` (upstream candidate); `forklog-shared-location` (this record)
- Upstream base: `f5019b302d`
- Source result commit(s): `45c170ae05`, `41f825d4c2`, `35c1e88150`
- Forklog commit: this file's introducing commit

## User requests

From the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), quoting the cluster coordinator:

> Measure the idle CPU of one parked-candidate TUI and tell me where it goes (rendering? polling?), because 5-15% per idle tab x 30 is the bulk of mini's load.

## Goals

- Idle TUIs stop spending CPU on fff's watcher and git-status refresh, with no stale search results.

## Constraints and non-goals

- No landing, install or restart by this session.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` | `fff-on-demand` | - | `35c1e88150` | three commits, rebased onto `51bdd23f73` |
| `webapps/opencode` | `share-location-services` | `c618499abc` (`v1`) | `df5ebd2b10` | upstream candidate, one commit |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [The file finder scans when searched](../features/2026-12-22-file-finder-on-demand.md) | new | `fff-lifecycle.test.ts`; idle CPU table |
| [Each directory's location services start once](../features/2026-12-22-location-services-once.md) | new | `location-layer.test.ts`, `httpapi-v2-pty.test.ts` |

## Other delivered work

- [pr-queue 19](../pr-queue/19-shared-location-services.md): the shared location services fix for upstream `v1`, not filed.
- The `jsc.sampling-profiler` thread is deliberate: the busy diagnostics start it, and Bun can't stop it. An idle Bun process used about 0.1% of a core more with it. No change.

## Verification

- Idle CPU before and after, and the tests that failed first: see the two features.
- Reviewed by `ses_d61841398ffe1scAMeYcCbaEFz`: changes requested on `7db39e54f2`, accepted at `271fde61dc` with one more round.
- The full gate (typecheck, core and server tests) was not run on the final commits `41f825d4c2` and `35c1e88150`; the fork coordinator runs the focused files on the landing stack, and the pre-push hook typechecks it. The runs this session has, all on mini unless noted:
  - `fff-lifecycle.test.ts` with the final code, on base `f8770e4435`: 40 of 40 (4 tests, 10 reruns).
  - The new `httpapi-v2-pty.test.ts` case "shares one set of location services with the v1 PTY routes", in the second round: 1 pass; it fails with the private map.
  - The same location services change on upstream `v1` (`share-location-services`): `location-layer.test.ts` 4 pass, and `httpapi-v2-pty.test.ts` with `httpapi-pty.test.ts` 14 pass in one run and load failures in others (below).
  - On the first version, before the review rounds: `search.test.ts` and `container-search.test.ts` 10 pass, `location-filesystem.test.ts` and `tool-read.test.ts` 22 pass, `location-layer.test.ts` 4 pass, `httpapi-sdk.test.ts` 18 pass with `--timeout 60000`, and `bun turbo typecheck` 30 of 30 on m4max (`7db39e54f2`).
- The idle CPU numbers are from `7db39e54f2`, before the review rounds. Installed tabs were not measured.
- Four terminal tests in `httpapi-pty.test.ts` and `httpapi-v2-pty.test.ts` fail on mini under load with and without this change. For three of them, 24 runs each per side on stock `v1` and with the fix gave 42 and 46 failures of 72.

## Build and install

- Not built or installed by this session.

## Commit provenance

- `45c170ae05` - create the finder on first search (authored in `ses_d73dd4635ffeP8C9HgevRTGmcj`)
- `41f825d4c2` - rescan on demand instead of watching
- `35c1e88150` - start each location's services once
- Required trailer: `AI-Session-ID: ses_d63614081ffe82fwaUbRl4Y8KI`

## Unknowns and blocked verification

- Idle CPU of installed tabs, and whether a v2 session waiting on a permission or question loses its reply on disposal.
