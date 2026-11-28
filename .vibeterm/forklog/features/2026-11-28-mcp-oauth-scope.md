# A configured MCP OAuth scope is used exactly

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `mcp-oauth-scope`
- First local commit: `2a0e49a86e`
- Current local commit(s): `2a0e49a86e`, `8745d101a4`; merge `a3f03bbbab`
- Upstream base when introduced: `006d837c50` (v1.19.5)
- Last checked against upstream: `006d837c50`

## Original request

TBD - reported by the setup coordinator (ses_f018f02fdffeRMgHyFr1qOP8YU) from its Nextcloud MCP worker (ses_de02717dbffe): `mcp.<name>.oauth.scope` reached only the OAuth client metadata, and the patched SDK preferred the 401 challenge scope, then the PRM `scopes_supported`. Assigned by ses_ef8235798ffejGr4sa22eXmVNv; built by ses_ddcc0d801ffemJ3ojxqHrT10kP.

## Goals

- A nonblank configured scope is the exact scope for authorization and dynamic client registration (trimmed, no automatic `offline_access`).
- A 403 `insufficient_scope` challenge requiring scopes outside the configured set fails with a clear error before refresh or reauthorization.
- WWW-Authenticate Bearer parameter names match case-insensitively; quoted values may contain commas or parameter names.
- Without a configured scope, discovery order and refresh-scope augmentation are unchanged.

## Non-goals

- Rewriting stored credentials; narrowing an existing grant needs logout and re-auth (documented).

## Rationale and constraints

- MCP 2025-11-25 and 2026-07-28 make discovery-order scope selection a SHOULD; a challenge says what satisfies an operation, not permission to widen a client's explicit scope. An intersection would omit a required scope, so out-of-policy step-up fails instead.
- The SDK orchestration owns the scope shared by authorization and registration, so the change lives in `patches/@modelcontextprotocol%2Fsdk@1.29.0.patch` (CJS and ESM).

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `2a0e49a86e` | 2026-11-28 | Honor configured OAuth scopes; fake-server tests | `patches/@modelcontextprotocol%2Fsdk@1.29.0.patch`, `test/mcp/oauth-scope.test.ts` |
| `8745d101a4` | 2026-11-28 | Schema description and docs | `core/src/v1/config/mcp.ts`, `web/src/content/docs/mcp-servers.mdx` |

## Verification

- hania-arch, MemoryMax 6G: baseline 2 pass / 2 fail (configured `tools:read` replaced on /authorize and /register); parser follow-ups red then green; final `test/mcp` 113 pass / 0 fail; OpenCode and core typechecks, Prettier, legacy SDK generation clean. Reviewed by ses_ef8235798ffejGr4sa22eXmVNv.
