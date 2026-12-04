# MCP sign-ins stay bound to their server URL

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `mcp-auth-binding`
- First local commit: `802b8798910`
- Current local commit(s): `802b8798910`
- Upstream base when introduced: `006d837c50` (v1.19.5)
- Last checked against upstream: `006d837c50`

## Original request

Handoff from `ses_de222a46effe1SrQzCSJ5vaW2V` at Mark's request (2026-12-03):

> On this Mac, an MCP OAuth sign-in for `dh-panel-context` must stick. The sign-in itself succeeds, but OpenCode deletes the saved token about 1 s later, so every OpenCode tab then sends no bearer token and the MCP's tools fail with `Unauthorized`. Find which process deletes it and why. Fix it at the cause, in the repo that owns it

## Goals

- A process configured with a different URL under the same MCP name cannot take over, refresh or delete the sign-in other processes use.
- A process that loses a refresh race (single-use refresh tokens) keeps the tokens the winner saved.

## Non-goals

- One stored sign-in per URL under the same name: `mcp-auth.json` still holds one entry per name, so the last explicit sign-in wins.
- Two concurrent refreshes inside one provider can still lose this way when a request reads the winner's token in between; narrower than before, not closed.

## Rationale and constraints

- Every opencode process shares one `mcp-auth.json` entry per MCP name. `ndn/opencode.jsonc` still pointed `dh-panel-context` at the retired `/sse` endpoint while every other config used `/mcp`. On each sign-in the ndn tab missed `getForUrl`, registered a client, and `updateClientInfo` relabelled the entry to `/sse` keeping the `/mcp` tokens; the SDK refreshed them with the new client, got `invalid_grant`, and `invalidateCredentials("tokens")` deleted them (recorded 13:31:04.152Z tokens written, 13:31:05.053Z gone).
- `invalidateCredentials` read and rewrote the entry in two locked steps and deleted whatever was stored, even tokens another process had just rotated.
- Rejected: per-URL storage. It changes the file format read by vibeterm-api's direct OAuth and needs the URL threaded through the name-scoped verifier and state calls.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `802b8798910` | 2026-12-03 | A write for another URL drops that URL's tokens and registration and keeps the pending state; a bare registration never displaces another URL's tokens; invalidation is one locked compare-and-delete of what the provider used | `McpAuth` `updateField`, `McpAuth.invalidate`, `McpOAuthProvider.invalidateCredentials`, `test/mcp/oauth-shared-store.test.ts` |

## Verification

- `bun test test/mcp/oauth-shared-store.test.ts` - 4 pass; on the parent source 3 fail (stale-URL connect, refresh race, invalidation).
- `bun typecheck` (packages/opencode) - exit 0; `bun test test/mcp` - all pass except `oauth-browser.test.ts` timing out when it runs first, which also fails on the parent source.
- `test/server/httpapi-mcp-external.test.ts` "completes a real SDK OAuth and MCP connection exactly once" fails on the parent source too (status `disabled` after a `connected` callback).
- Manual surface (vt-752, Mark's Mac): a Portal sign-in's tokens stayed unchanged for almost six hours where they used to vanish within about 1 s. The panel-context tools answered from a tab and from Portal on iPhone, and a terminal `opencode mcp auth dh-panel-context` re-authentication succeeded. Details are in the session record.

## Timeline

- 2026-12-03 [`ses_dc3deb78dffeHxm2qRbdMagTHr`](../sessions/2026-12-03-mcp-auth-url-binding.md) - initial build, vt-752 on Mark's Mac.

## Current maintenance notes

- `McpOAuthProvider.used` must be set from every `getForUrl` read in `clientInformation()` and `tokens()`; an upstream change to those readers must keep it.
- The store logs `kept another URL's MCP sign-in` when it declines a registration; that line names both URLs.
