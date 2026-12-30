# A forked session keeps what asked for it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/session-copy-request`
- First local commit: `532ce78612`
- Current local commit(s): `532ce78612`
- Upstream base when introduced: `f5019b302d` (the `v1` line; built on `14e0bfb7b7`)
- Last checked against upstream: `f5019b302d`

## Original request

> if data unclear, it means vt is not leaving enough data in the session log [...] to understand where these forks come from, e.g. what triggered them

## Goals

- A copied session says which menu entry, command or client asked for it, and at which message it was cut.
- A copy of a copy names its own request, not the one that made its source.

## Non-goals

- Naming what made older copies. That was never recorded and can't be recovered.

## Rationale and constraints

- `ses_d81aae764ffeftl26afN6EhGea` was forked by hand in a TUI on 2026-12-16. Which menu entry was used could not be found out afterwards.
- Vibeterm turns this request into its own record, `metadata.vibeterm.copy`. That covers the copies made by its tools; copies made in the TUI, over HTTP and by ACP are made here, so only this side knows the request.
- An HTTP caller that names no route is recorded as `http`, never as a person.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `532ce78612` | 2026-12-25 | `session.fork` takes `route` (1 to 128 characters) and keeps it, with the requested message, in `metadata.vibeterm.copyRequest`; a cut is named only when that message is in the source, because a missing one copies everything | `ForkInput.route` and `forkMetadata` in `packages/opencode/src/session/session.ts`; the fork handler in `httpapi/handlers/session.ts` |

Routes sent: `tui:fork-dialog`, `tui:message-menu`, `tui:fork-in-background:<point>`, `tui:startup-fork`, `cli:run-fork`, `acp`, and `http` when a caller names none.

## Verification

- Independent review of `532ce78612`: ACCEPT.
- The SDK generator reproduces the committed generated files.
- On `532ce78612`, on desktop: `fork-lineage`, `fork`, `session-actions` and `service-session` tests and the TUI's `automatic-input-view` tests, 67 pass, 0 fail; types the same as on `14e0bfb7b7`, including its one known error in `packages/core/src/plugin/internal.ts`.

## Timeline

- 2026-12-25 `ses_d4ed61d18ffeBIc45ueGVe4o3P` - initial build, first as `0059b673b1`. Evidence: `532ce78612`.
- 2026-12-29 `ses_d4ed61d18ffeBIc45ueGVe4o3P` - a cut at a message that is gone is no longer recorded; rebased onto `14e0bfb7b7`. Evidence: `532ce78612`.

## Current maintenance notes

- `packages/sdk/openapi.json` and `packages/sdk/js/src/v2/gen/` are generated; regenerate them with `bun ./packages/sdk/js/script/build.ts`.
- A new fork entry in the TUI has to send its own `route`; without one it is recorded as `http`.
