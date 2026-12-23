# Each directory's location services start once

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fff-on-demand`; upstream candidate `share-location-services`
- First local commit: `35c1e88150`
- Current local commit(s): `35c1e88150`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `c618499abc` (upstream `v1`, `v1.19.6`)
- Upstream: [pr-queue 19](../pr-queue/19-shared-location-services.md), not filed

## Original request

From the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu)'s brief:

> Find out why there are two FileFinder instances per TUI, and remove the duplicate if it is accidental.

## Goals

- One file finder, one filesystem watcher and one plugin set per open directory.
- `/pty` and `/api/pty` see the same terminals.

## Non-goals

- Locations in different workspaces stay separate.

## Rationale and constraints

- `createRoutes` built a location service map of its own since upstream #34625, while `Agent` and `SystemPrompt` used the shared `locationServiceMapLayer`.
- The map compares `Location.Ref` keys structurally, so `{ directory }` and `{ directory, workspaceID: undefined }` were two locations. Either cause alone was enough.
- Disposing an instance now reaches the `/api/pty` terminals too. One with no socket attached ends. An attached one runs on but can't be reconnected.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `35c1e88150` | 2026-12-22 | The routes take the shared layer, and the map canonicalizes its key | `createRoutes` in `packages/opencode/src/server/routes/instance/httpapi/server.ts`; `canonicalRef` in `packages/core/src/location-services.ts` |

## Verification

- `packages/core/test/location-layer.test.ts` (both key shapes) and `packages/opencode/test/server/httpapi-v2-pty.test.ts` "shares one set of location services with the v1 PTY routes". Both fail without the change; with only one half, at least one still fails.
- A scratch TUI in opencode-tools logged `booting location services` twice before and once after.

## Timeline

- 2026-12-22 [`ses_d63614081ffe82fwaUbRl4Y8KI`](../sessions/2026-12-22-file-finder-on-demand.md) - introduced.

## Current maintenance notes

- Known gap: an attached `/api/pty` terminal can be orphaned for up to 60 minutes after a disposal. Close attached terminals on disposal before any client uses that route.
- Not checked: whether a v2 session waiting on a permission or question loses its reply when the instance is disposed.
