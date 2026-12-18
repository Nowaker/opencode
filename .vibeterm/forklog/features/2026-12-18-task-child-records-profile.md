# A task child's internal first prompt records the profile its session lacks

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/task-child-records-profile`
- First local commit: `d6bb9cc396`
- Current local commit(s): `d6bb9cc396`
- Upstream base when introduced: `bed8cd9b85` (`dev-nowaker`; upstream `v1`, `v1.19.5`)
- Last checked against upstream: `bed8cd9b85`

## Original request

From the fork/tools coordinator `ses_ef8235798ffejGr4sa22eXmVNv`:

> At prompt.ts:1541-1559, skip the profile write for derived input only when the session already has a chosen profile, as you proposed.

## Goals

- An input with OMO's `<!-- OMO_INTERNAL_INITIATOR -->` marker writes its agent and model to a session that has no chosen profile (no stored agent or no stored model), as OMO's `task()` launch prompt does for a new child.
- The same input still leaves a chosen profile alone, as `7702ae2ce9` intended for OMO wake notices.

## Non-goals

- Backfilling task children created before this change; Vibeterm resolves their profile from their recorded user turn.

## Rationale and constraints

- `7702ae2ce9` ("machine input follows the session's chosen profile") skipped `sessions.setAgentModel` for every marked input. OMO's `buildTaskPromptBody` sends the child's launch prompt as `createInternalAgentTextPart`, and OMO creates the child through `session.create` with a model and no agent, so the child's row kept an empty agent.
- Vibeterm deliveries read that row: `dlv_000000000001pB2FblZyk3W6Bq`, `dlv_000000000001qJe33en4nHLWLH` and `dlv_000000000001lxpKrhC5zH0UlB` to `ses_d7538cb6effeAbD50xVS0dOp2n`, `ses_d75385c76ffe2axgenDtgMy3f4` and `ses_d75380315ffeI59aDKhBf2H6lq` on mini (2026-12-18) were refused as model-unroutable.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `7702ae2ce9` | 2026-12-17 | marked input no longer rewrites the stored profile | `isDerivedInput` in `packages/opencode/src/session/prompt.ts` |
| `d6bb9cc396` | 2026-12-18 | ...only when the session already has a chosen profile | the `setAgentModel` guard in `SessionPrompt.prompt`'s admission, `chosenProfile` |

## Verification

- `bun test test/session/prompt.test.ts -t "task child's internal first prompt|OMO notice leaves"` (packages/opencode): without the source change the task-child test fails (`Expected: "plan"`, `Received: undefined`); with it both pass.
- `bun test test/session/prompt.test.ts` - 132 pass, 1 skip, 0 fail (includes `7702ae2ce9`'s tests).
- `bun run typecheck` (packages/opencode) - clean.

## Timeline

- 2026-12-18 [`ses_d75341152ffewtb5NGNDf0T6og`](../sessions/2026-12-18-task-child-records-profile.md) - initial build.

## Current maintenance notes

- Keep `isDerivedInput` and `chosenProfile` together in the guard: removing either brings back one of the two failures above.
