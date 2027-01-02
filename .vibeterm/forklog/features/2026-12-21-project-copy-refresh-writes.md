# Refreshing a project's worktrees writes only what changed

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `TBD` for the first commit, then `database-lock-wait`
- First local commit: `ca09a98c43`
- Current local commit(s): `ca09a98c43`, `c165c6736b`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`

## Original request

TBD - the prompt was not looked up for this record. Reconstructed goal: a project with many worktrees stops holding the machine's SQLite write lock on every boot.

## Goals

- A refresh that finds nothing new opens no write transaction.
- Otherwise it writes only worktrees that are new, changed strategy or are gone.
- However many rows a refresh has to write or remove, it holds the lock only for a short transaction at a time.

## Non-goals

- Which worktrees are found, and when a refresh runs, are unchanged.

## Rationale and constraints

- Every boot and every new location refreshes the project's worktrees. Each refresh wrote all of them again in one transaction and let other work run between statements.
- On m2pro on 2026-12-21, a project with about 200 worktrees held the write lock for 185 s (209 statements). Another session's turn failed with `SQLITE_BUSY` after 77 s.
- The comparison uses the rows read before the git work. The remaining writes run in `DatabaseTransaction.boundedBatch`, which does not give the event loop away while it holds the lock.
- Session sync kept copying another machine's worktree directories to mini, where they do not exist, and each refresh deleted them again: 7,750 rows, one DELETE each, in one transaction of 7,752 statements (2026-12-22). Each row stands on its own, so nothing needs one transaction. A refresh stopped halfway announces what it wrote, and the next one does the rest.
- `ProjectDirectories.create` and `remove` lost their optional transaction argument. Refresh was its only user.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `ca09a98c43` | 2026-12-21 | Compare with the stored rows, write the difference in a bounded batch | `differing` in `ProjectCopy.refresh`, `packages/core/src/project/copy.ts`; `packages/core/src/project/directories.ts` |
| `c165c6736b` | 2026-12-22 | Missing directories are removed 500 at a time with one statement per transaction and changed ones written 100 at a time, with the lock free for 10 ms in between. A directory is checked again right before its batch, so a copy created meanwhile is kept. The `project copy refresh done` log line has counts instead of every path; one such line was 770 KB | `UPDATE_BATCH`, `REMOVE_BATCH` and `write` in `ProjectCopy.refresh`; `removeMany` in `packages/core/src/project/directories.ts` |

## Verification

- Reported by the commit, on a scratch database with 20 worktrees: an unchanged refresh went from 22 statements under the lock to none, and removing one worktree from 23 to 3. Under a scheduler that yields often, other work ran 3 times while the refresh held the lock before, 0 after.
- `packages/core/test/project-copy.test.ts`: "refresh holds the writer only for the directories that changed" and "refresh does not give the event loop away while it holds the writer". The second uses the new fixture `packages/core/test/fixture/writer-dispatch.ts`.
- Reported by `c165c6736b`, on a scratch database at load 60-70: removing 7,750 rows takes 16 transactions, and the longest hold was 32 to 251 ms over three runs. It adds three tests to the same file: thousands of missing directories, a refresh stopped halfway, and two refreshes at once. No test result is stated.

## Timeline

- 2026-12-21 [`ses_d6360f8c4ffeX1UrLr16ngUAVF`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6360f8c4ffeX1UrLr16ngUAVF) - introduced.
- 2026-12-22 [`ses_d6360f8c4ffeX1UrLr16ngUAVF`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d6360f8c4ffeX1UrLr16ngUAVF) - short transactions (`c165c6736b`).

## Current maintenance notes

- Related write-lock work: [instance boot](./2026-12-18-project-boot-write-lock.md), [unpause and prompt admission](./2026-12-17-pause-write-lock-bound.md), [admission retry](./sqlite-admission.md).
- On an upstream bump, check that `refresh` still compares before it writes. Upstream's version wrote every discovered worktree.
