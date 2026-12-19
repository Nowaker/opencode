# Plugin tool args are decoded through their Zod schema

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `plugin-args-decode`
- First local commit: `d4507d5a37`
- Current local commit(s): `d4507d5a37`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `c618499abc` (upstream `v1`, `v1.19.6`): same gap; candidate [18](../pr-queue/18-plugin-args-decode.md)

## Original request

The Setup coordinator's report, relayed by the fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv):

> opencode v1 never Zod-decodes plugin tool args. registry.ts fromPlugin wraps the plugin's args, and session/tools.ts:303 passes the raw model JSON to execute(), so z.coerce, defaults and transforms in a plugin's args schema never apply.

## Goals

- A plugin tool's `execute()` receives its args parsed by the tool's own Zod schema: coercion, defaults and transforms apply.
- Input that fails the schema returns the same `Tool.InvalidArgumentsError` built-in tools return, naming each failing field, and never reaches `execute()`.
- The JSON Schema offered to the model is unchanged.

## Non-goals

- Legacy JSON Schema args (not Zod): still passed through as is.
- MCP tools and built-in tools: unchanged; built-ins already decode in `Tool.wrap`.

## Rationale and constraints

- Plugin tools bypass `Tool.wrap`, so the `parameters` guard `fromPlugin` built (`safeParse(...).success`) was never used to decode anything.
- The parse runs inside the tool's `execute`, after `tool.execute.before`, like built-ins: a hook that adds or consumes an argument still sees the raw input. Undeclared keys are stripped, as Effect Schema does for built-ins.
- `safeParseAsync`, so a plugin's async refinement or transform works.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `d4507d5a37` | 2026-12-19 | Parse with `z.object(def.args)` before `def.execute()`; die with `Tool.InvalidArgumentsError` on failure | `fromPlugin` execute and `formatZodIssues` in `packages/opencode/src/tool/registry.ts` |

## Verification

- `bun run test test/tool/registry.test.ts test/tool/tool-define.test.ts` (packages/opencode) - 24 pass. The new case "decodes custom tool args through the tool's Zod schema before execute" fails without the fix (execute received `{ count: "42", tags: "a,b", extra: true }`).
- `bun typecheck` (packages/opencode) - clean; pre-push `bun turbo typecheck` - 30/30.

## Timeline

- 2026-12-19 [`ses_d7046bb4effeSIdgY28SGOMxWs`](../sessions/2026-12-19-plugin-args-decode.md) - initial build.

## Current maintenance notes

- Drop this feature when upstream takes candidate 18 or decodes plugin args itself.
- opencode-tools' `answer_question` keeps its own `safeParse` for v2 and stock opencode; on this fork its schema failures now surface as the engine's invalid-arguments error.
