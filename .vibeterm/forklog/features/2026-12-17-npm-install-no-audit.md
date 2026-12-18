# Plugin and config package installs skip npm's audit

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `turn-stages`
- First local commit: `94ca5be96d`
- Current local commit(s): `94ca5be96d`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`

## Original request

Coordinator `ses_d797831efffeXjbIxgnRvQ39Nn`, assigning the red test:

> Fork `test/plugin/server-url.test.ts` (one ~40 s cold plugin-load block against a 30 s limit). Find whether the cold load itself regressed (bisect, as you did for prompt-window) or the limit is wrong for a loaded host. Fix the cause, not just the limit, unless the load really is expected.

## Goals

- Installing a plugin or a config-directory package never blocks the event loop on npm's vulnerability audit.

## Non-goals

- Any other change to how Arborist installs, resolves or locks packages.

## Rationale and constraints

- `Npm` in `packages/core/src/npm.ts` reifies with Arborist, which audits by default. Nobody reads that report, and `@npmcli/metavuln-calculator` checks every advisory's version ranges with `semver` synchronously: JSC's sampling profiler put 97% of a 40-75 s event-loop block there on a loaded Mac.
- The test was red since it was added (`c333ffb3cc` takes 45 s too), so this was never a regression; real sessions froze the same way on every plugin install.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `94ca5be96d` | 2026-12-17 | `audit: false, fund: false` on Arborist; core's test preload moves a TMPDIR inside a repository out of it, as `packages/opencode`'s preload does | `reify` in `packages/core/src/npm.ts`; `packages/core/test/preload.ts` |

## Verification

Reported by [`ses_d796085acffep5eLopLOaiGt75`](../sessions/2026-12-17-busy-stages.md): with `npm_config_audit=false` the plugin client's first call took 7.7 s against 75.9 s with the audit, at load 23; `test/plugin/server-url.test.ts` 2/2 at its own 30 s limit at load 37; core's 5 `npm-config.test.ts` tests pass with the preload fix; core suite 1276 pass, 1 fail (the migration test fixed in `6ff29dcc2d`) against 1259 pass, 18 fail before.

## Timeline

- 2026-12-17 [`ses_d796085acffep5eLopLOaiGt75`](../sessions/2026-12-17-busy-stages.md) - introduced.

## Current maintenance notes

- If upstream adds its own Arborist options in `reify`, keep `audit: false` after the spread of the user's npm config so an `.npmrc` cannot turn it back on.

### Upstream integration checklist

- Locate `reify` in `packages/core/src/npm.ts` and confirm the Arborist options still carry `audit: false`.
- Run `bun run test test/plugin/server-url.test.ts` in `packages/opencode` and `bun test test/npm.test.ts test/npm-config.test.ts` in `packages/core`.

## Supersession or removal

- Not applicable; status is active.
