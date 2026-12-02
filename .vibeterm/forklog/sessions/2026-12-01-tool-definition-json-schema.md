# tool.definition JSON Schema for plugin-added arguments

## Identity

- Workday: 2026-12-01
- Session: `ses_dcc1d3ad5ffeKQU3mFLsiBRbIj`
- Agent/platform: `Sisyphus (anthropic/claude-opus-5-5)` / `darwin`
- Repository: `vibeterm/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/tool-definition-json-schema`
- Upstream base: `1ad36ba8a5`
- Source result commit(s): `902ad4d149`
- Forklog commit: this file's introducing commit

## User requests

> bash tool `machine` param

## Goals

- Let Vibeterm's spawn plugin add `machine` to the bash tool's schema.

## Constraints and non-goals

- The fork's main checkout on m4max held another session's uncommitted retry work; all work was in a worktree.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `vibeterm/opencode` | `dev-nowaker` | `1ad36ba8a5` | TBD | land feature commit + this record |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [tool.definition JSON Schema](../features/2026-12-01-tool-definition-json-schema.md) | added | registry test |

## Verification

- `bun test test/tool/registry.test.ts` - 17 pass.
- `bun run typecheck` (opencode, plugin) - clean.

## Build and install

- Build command: TBD
- Installed artifact: TBD
