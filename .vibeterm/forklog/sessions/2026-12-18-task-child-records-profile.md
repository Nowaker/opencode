# Task children record their profile again

## Identity

- Workday: 2026-12-18
- Session: `ses_d75341152ffewtb5NGNDf0T6og`
- Agent/platform: `Sisyphus` on `anthropic/claude-opus-5-5` / opencode `1.19.5-vt-869-006d837c50`, darwin (mini)
- Repository: `vibeterm/opencode` fork
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/task-child-records-profile`
- Upstream base: `dev-nowaker` `bed8cd9b85`
- Source result commit(s): `d6bb9cc396`
- Forklog commit: this file's introducing commit

## User requests

> Fork fix (you own it). [...] At prompt.ts:1541-1559, skip the profile write for derived input only when the session already has a chosen profile, as you proposed. Fork tests for both cases: a task child's internal first prompt writes the agent and model; an OMO notice on a session that already has a chosen profile leaves it alone. Keep 7702ae2ce9's other test cases green [...] Add a forklog entry linked to 7702ae2ce9. Push the branch to both remotes [...] Don't touch dev-nowaker.

From `ses_ef8235798ffejGr4sa22eXmVNv` (fork/tools coordinator).

## Goals

- OMO task children record their agent and model on their first prompt.

## Constraints and non-goals

- Not merged into `dev-nowaker`; the branch is pushed for review.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `vibeterm/opencode` | `fix/task-child-records-profile` | `bed8cd9b85` | `d6bb9cc396` + forklog | commit |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A task child's internal first prompt records the profile its session lacks](../features/2026-12-18-task-child-records-profile.md) | new | `test/session/prompt.test.ts` |

## Verification

- `bun test test/session/prompt.test.ts` - 132 pass, 1 skip, 0 fail.
- `bun run typecheck` (packages/opencode) - clean.

## Build and install

- Build command: not run.
- Installed artifact: not installed.
- Running services: not applicable.

## Commit provenance

- `d6bb9cc396` - the fix and its tests.
- Required trailer: `AI-Session-ID: ses_d75341152ffewtb5NGNDf0T6og`

## Unknowns and blocked verification

- Not built or installed; a real OMO `task()` launch on a build with this change is unverified.
