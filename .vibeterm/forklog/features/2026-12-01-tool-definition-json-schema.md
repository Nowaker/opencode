# tool.definition can extend a built-in tool's JSON Schema

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/tool-definition-json-schema`
- First local commit: `902ad4d149`
- Current local commit(s): `902ad4d149`
- Upstream base when introduced: `1ad36ba8a5` (dev-nowaker tip)
- Last checked against upstream: `1ad36ba8a5`

## Original request

> bash tool `machine` param

(Damian's answer selecting the option, `qst_23465db12001EqD4hzh3XVPXsp` Q1.)

## Goals

- A plugin adds an argument to a built-in tool (Vibeterm: bash `machine`) that the model sees, and consumes it in `tool.execute.before`.

## Non-goals

- Changing how built-in tools validate their arguments.

## Rationale and constraints

- `tool.definition` got `jsonSchema: undefined` for built-in tools; the schema was derived later from Effect parameters, which a plugin cannot convert without the same effect version.
- The derived schema is cached per parameters object, so the plugin gets a `structuredClone`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `902ad4d149` | 2026-12-01 | registry offers a derived-schema copy to `tool.definition` | `ToolRegistry` `tools()` `tool.definition` trigger; `Hooks["tool.definition"]` in `packages/plugin/src/index.ts` |

## Verification

- `bun test test/tool/registry.test.ts` - 17 pass; the new test fails without the registry change (0 pass, 1 fail).
- `bun run typecheck` in `packages/opencode` and `packages/plugin` - clean.

## Timeline

- 2026-12-01 [`ses_dcc1d3ad5ffeKQU3mFLsiBRbIj`](../sessions/2026-12-01-tool-definition-json-schema.md) - initial build.

## Current maintenance notes

- On an upstream bump, check the `tool.definition` trigger in `packages/opencode/src/tool/registry.ts` still compares `output.jsonSchema` against the offered copy.
