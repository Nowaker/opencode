# Refreshing a project's worktrees writes only what changed

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `TBD`
- First local commit: `ca09a98c43`
- Current local commit(s): `ca09a98c43`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`

## Original request

TBD - the prompt was not looked up for this record. Reconstructed goal: a project with many worktrees stops holding the machine's SQLite write lock on every boot.

## Goals

- A refresh that finds nothing new opens no write transaction.
- Otherwise it writes only worktrees that are new, changed strategy or are gone.

## Non-goals

- Which worktrees are found, and when a refresh runs, are unchanged.

## Rationale and constraints

- Every boot and every new location refreshes the project's worktrees. Each refresh wrote all of them again in one transaction and let other work run between statements.
- On m2pro on 2026-12-21, a project with about 200 worktrees held the write lock for 185 s (209 statements). Another session's turn failed with `SQLITE_BUSY` after 77 s.
- The comparison uses the rows read before the git work. The remaining writes run in `DatabaseTransaction.boundedBatch`, which does not give the event loop away while it holds the lock.
- `ProjectDirectories.create` and `remove` lost their optional transaction argument. Refresh was its only user.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `ca09a98c43` | 2026-12-21 | Compare with the stored rows, write the difference in a bounded batch | `differing` in `ProjectCopy.refresh`, `packages/core/src/project/copy.ts`; `packages/core/src/project/directories.ts` |

## Verification

- Reported by the commit, on a scratch database with 20 worktrees: an unchanged refresh went from 22 statements under the lock to none, and removing one worktree from 23 to 3. Under a scheduler that yields often, other work ran 3 times while the refresh held the lock before, 0 after.
- `packages/core/test/project-copy.test.ts`: "refresh holds the writer only for the directories that changed" and "refresh does not give the event loop away while it holds the writer". The second uses the new fixture `packages/core/test/fixture/writer-dispatch.ts`.

## Timeline

- 2026-12-21 [`ses_d6360f8c4ffeX1UrLr16ngUAVF`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6360f8c4ffeX1UrLr16ngUAVF) - introduced.

## Current maintenance notes

- Related write-lock work: [instance boot](./2026-12-18-project-boot-write-lock.md), [unpause and prompt admission](./2026-12-17-pause-write-lock-bound.md), [admission retry](./sqlite-admission.md).
- On an upstream bump, check that `refresh` still compares before it writes. Upstream's version wrote every discovered worktree.
