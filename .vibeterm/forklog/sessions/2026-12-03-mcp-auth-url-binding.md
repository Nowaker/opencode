# MCP sign-in deleted a second after it was made

## Identity

- Workday: 2026-12-03
- Session: `ses_dc3deb78dffeHxm2qRbdMagTHr`
- Agent/platform: opencode (anthropic/claude-opus-5-5) / darwin (Mark's Mac)
- Repository: `~/projects/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `mcp-auth-binding`
- Upstream base: `006d837c50` (v1.19.5)
- Source result commit(s): `802b8798910`
- Forklog commit: this file's introducing commit

## User requests

Handoff from `ses_de222a46effe1SrQzCSJ5vaW2V` at Mark's request:

> On this Mac, an MCP OAuth sign-in for `dh-panel-context` must stick. [...] Find which process deletes it and why. Fix it at the cause

Mark's go-ahead, relayed by the same session: "lets do it".

## Goals

- Find the process that deletes the `dh-panel-context` tokens after a Portal sign-in, and fix the cause.

## Constraints and non-goals

- No change to the panel-context server or Portal. Tab, vibeterm-api and service restarts only with Mark's approval.
- Never print token or verifier values; the recorder logs sha256 prefixes.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| opencode fork | `dev-nowaker` | `6ab26e7549c` | `802b8798910` | rebase `mcp-auth-binding`, fast-forward push to GitHub `Nowaker/opencode` and GitLab `vibeterm/opencode` over SSH |

The first attempt through `vibeterm_worktree_land` hung for two hours on the HTTPS `origin` push and pushed nothing.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [MCP sign-ins stay bound to their server URL](../features/2026-12-03-mcp-auth-url-binding.md) | new | `test/mcp/oauth-shared-store.test.ts` |

## Other delivered work

- `/Users/mark/projects/ndn/opencode.jsonc` (git-excluded, local): `dh-panel-context` URL `/sse` -> `/mcp`, matching `~/.config/opencode/opencode.json`.

## Verification

- `bun test test/mcp/oauth-shared-store.test.ts` - 4 pass; 3 fail on the parent source.
- `bun typecheck` - exit 0; after the rebase onto `6ab26e7549c`, 43 focused MCP tests pass. The pre-push hook's turbo typecheck passed 30/30.
- Installed binary contains the `kept another URL's MCP sign-in` marker; `opencode.prev-1796319528` does not.
- Manual surface: Mark toggled `dh-panel-context` in Portal and signed in with every opencode process on vt-752. A shape-only recorder of `mcp-auth.json` (sha256 prefixes, no secrets) saw the tokens written at 19:00:40.730Z, bound to `/mcp` with a fresh client, and no change afterwards; the same tokens were present at 19:11:43Z. Before the fix they were gone within about 1 s.
- Manual surface: from this session's tab at 19:01Z, `search_workspace`, `search_code` and `query_relationships` returned panel data.
- Manual surface: Mark confirmed at 20:03Z that `dh-panel-context` `search_workspace` returns results from Portal on his iPhone (a call ran in `ses_dc282b138ffeaKi0siDrz1r4jV` at 19:59:31Z).
- The Portal tokens were still unchanged at 2026-12-04T00:57Z, almost six hours on.
- Manual surface: on 2026-12-04 Mark ran `opencode mcp auth dh-panel-context` in a terminal and chose to re-authenticate; it printed "Authentication successful!". New tokens and a new client, bound to `/mcp`, were in `mcp-auth.json` at 12:58:12Z, a `query_relationships` call from this session's tab succeeded with them, and they were unchanged at 12:58:23Z. No `kept another URL's MCP sign-in` warning was logged.

## Build and install

- Build command: `npm_config_registry=https://registry.npmjs.org/ BUN_CONFIG_REGISTRY=https://registry.npmjs.org/ .vibeterm/build.sh` (`~/.npmrc` points at a registry that answers 401)
- Installed artifact: `1.19.5-vt-752-006d837c50`, `~/projects/opencode-build/bin/opencode`; previous binary archived as `opencode.prev-1796319528`. Retry-header cap applied; v2 migration guard gate passed at 2026-12-03T17:38:02Z.
- Running services: none restarted by this session.

## Commit provenance

- `802b8798910` - fix(mcp): keep one URL's sign-in from deleting another's
- Required trailer: `AI-Session-ID: ses_dc3deb78dffeHxm2qRbdMagTHr`

## Unknowns and blocked verification

- Failing on the parent source too, and not touched here: `test/mcp/oauth-browser.test.ts` times out when it runs first in `bun test test/mcp`, and `test/server/httpapi-mcp-external.test.ts` "completes a real SDK OAuth and MCP connection exactly once" reports `disabled` after a `connected` callback.
- Cause not established: two terminal `opencode mcp auth dh-panel-context` attempts on 2026-12-03 around 13:36Z failed (one with a bare "Authentication failed", one hung at "Starting OAuth flow"). They happened while the clashing ndn tab was still running; the 2026-12-04 run on the fixed build succeeded.
