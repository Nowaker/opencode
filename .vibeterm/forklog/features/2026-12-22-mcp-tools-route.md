# A route lists one MCP server's tools as opencode holds them

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `mcp-tools-route`
- First local commit: `c10ac4b75a`
- Current local commit(s): `c10ac4b75a`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none.

## Original request

From the Portal coordinator [`ses_d899fd6f5ffesJHXGcHPvgrW4G`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d899fd6f5ffesJHXGcHPvgrW4G), not Damian's words:

> Problem: Portal's MCP panel can say "Connected" while its Tools list shows "Streamable HTTP error". Portal lists tools over its own separate connection, using only the config's URL and headers. The OAuth sign-in belongs to opencode, so the MCP answers Portal with 401.
>
> 1. opencode fork: a read-only route that returns one MCP's tools (name, description, input schema) from the list opencode already holds. It must reflect a sign-in or reconnect that happened after start, and never return tokens, headers or config.

## Goals

- `GET /mcp/{name}/tools` answers `{ status: "connected", tools: [{ name, description?, inputSchema }] }` from the list in memory, so it follows a sign-in, a reconnect and a tool-list change without contacting the MCP server.
- A server that is not connected answers only its status, so it can be told from one that has no tools. An unknown name is a 404 `McpServerNotFoundError`.
- `mcpTools: 1` in `GET /global/health` says the route is served.

## Non-goals

- Calling a tool, or listing every server's tools at once.

## Rationale and constraints

- The answer copies three named fields and nothing else. A status error is left out because it can quote the server's configuration; `GET /mcp` still has it.
- opencode adds no credentials, but the MCP server's own names, descriptions and schemas are passed on as they are, so a secret a server writes there is in the answer. `3cb58e37e8` (docs, 2026-12-22) says so in `server.mdx`, which had promised that the answer never carries credentials.
- Names are the MCP server's own, without the `<server>_` prefix the model sees.
- An engine without the route gives the path to the web UI and answers 200, so a client must read `mcpTools` in the health answer first. Vibeterm's spawn plugin does.
- An absent `description` must be left out of the object: the response encoder writes `undefined` as `null`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `c10ac4b75a` | 2026-12-22 | the route, its health flag, SDK, OpenAPI snapshot and docs | `MCP.toolList` and `ToolList` in `packages/opencode/src/mcp/index.ts`; `McpPaths.tools` in `httpapi/groups/mcp.ts`; `mcpTools` in `httpapi/groups/global.ts` |

## Verification

- Tests written first: 6 failed before the change. Afterwards the MCP lifecycle, MCP HTTP, OAuth, OpenAPI, SDK, instance, pause and snapshot files pass.
- `./packages/sdk/js/script/build.ts` and the OpenAPI snapshot: a second run changes nothing. `packages/client` generation produces no changes.
- Manual surface: this build in a disposable `vibeterm-instance`, with a fake MCP that needs an OAuth sign-in. The route answered `needs_auth`, then listed the tool right after the sign-in with the same opencode processes running, then followed a disconnect and a reconnect. No token, header value, client ID or address was in the answer.

## Timeline

- 2026-12-22 [`ses_d5ea32e43ffe5Mv2CltGe72esA`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d5ea32e43ffe5Mv2CltGe72esA) - initial build, for the forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu).

## Current maintenance notes

- After changing the route or the health answer, run `./packages/sdk/js/script/build.ts`, then `bun dev generate > ../sdk/openapi.json` from `packages/opencode`. That snapshot had fallen behind, so `c10ac4b75a` also brings in `messageCut` and `openQuestionList`.
- The consumer is opencode-tools: `_lib/vibeterm-api/mcp-live.ts` and `_lib/vibeterm-api/mcp-tools-wire.ts`.
