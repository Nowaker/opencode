# An instance boot finds global sessions to adopt before taking the write lock

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `write-on-read`, `database-lock-wait`
- First local commit: `3378564fb9`
- Current local commit(s): `3378564fb9`, `bd10086210`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`
- Upstream: none yet. The same query is in upstream `v1` `Project.fromDirectory`.

## Original request

Coordinator `ses_d797831efffeXjbIxgnRvQ39Nn`, relaying Damian's goal ("let's make it our goal to KNOW what exactly keeps a process BUSY at any point in time"):

> `by sqlite.query update session < http.request GET /agent · Bun/1.4.5`: 27.5 s / 4 blocks; `update session < GET /session/:ses`: 9.8 s / 7. A GET handler writing the session row, and waiting on the shared write lock while doing it. [...] Fix the cause: no writes on read paths, or writes that don't block the loop waiting for the lock.

## Goals

- Booting an instance holds the shared write lock for no session read and writes no session row when no global session of the directory needs adopting.
- A project whose ID changed moves its sessions to the new ID without holding the write lock throughout, and loses nothing when the move stops halfway.

## Non-goals

- Changing which sessions are adopted: still the global project's sessions whose `directory` equals the opened directory.

## Rationale and constraints

- Every first request of a process (`GET /agent` from the TUI worker, `GET /session/:ses` from a plugin) boots the instance through `Project.fromDirectory`, whose immediate transaction ran `UPDATE session SET project_id = ? WHERE project_id = 'global' AND directory = ?`.
- SQLite picked the directory index (Vibeterm's `vt_session_app_tools_directory_idx`) and read every row of the directory to test its project. On m4max `/Volumes/projects/nowaker/opencode-tools` has 13,413 sessions, none global: the write lock was held 13.0-16.8 s per boot and the event loop blocked on the statement.
- The candidates are listed before the transaction. With an index led by `directory`, the rowids of `session_project_idx` and that index are intersected (covering, 0.7-1.4 ms on m4max); without one, the global project's rows are read (`+directory` keeps the planner off a scan by directory). Only those ids are updated under the lock, with the `project_id = 'global'` guard kept.
- When a repository's remote changes, its project gets a new ID, and everything stored under the old one moves on the next open. That was one transaction whatever the project's size; m4max has 4,700 sessions under one ID of opencode-tools.
- The old project's row is deleted last, in a transaction that has seen no session left under it, because deleting it deletes its sessions too. A move stopped halfway keeps both projects and the next open finishes it; two engines can move the same project at once, and a session filed under the old ID meanwhile is taken along. While the move runs, a list of either project shows only part of the sessions.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `3378564fb9` | 2026-12-18 | stray global sessions listed by index before the lock; updated by id only when present | `globalSessionsIn` and the `strays` update in `Project.fromDirectory`, `packages/opencode/src/project/project.ts`; test `a boot with no global sessions to move writes no session row ...` in `test/project/migrate-global.test.ts` |
| `bd10086210` | 2026-12-22 | A changed project ID moves its sessions, and drops the old directory rows, 100 at a time with the lock free for 10 ms in between. Saved permissions move as well; they used to go with the old project's row | `migrateProjectId` and `MIGRATE_BATCH` in `packages/opencode/src/project/project.ts`; `leaveWriterFree` in `packages/core/src/database/transaction.ts`; "a project whose ID changed" in `test/project/migrate-global.test.ts` |

## Verification

See the [session record](../sessions/2026-12-18-write-on-read.md). `bd10086210` adds four tests (many short transactions, a move stopped halfway, a late session with two engines, a permission both IDs have) and states no result.

## Timeline

- 2026-12-18 [`ses_d776daa89ffeZOpD6q3Pw5bKdg`](../sessions/2026-12-18-write-on-read.md) - initial fix; vt-875 on the mini.
- 2026-12-22 [`ses_d6360f8c4ffeX1UrLr16ngUAVF`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d6360f8c4ffeX1UrLr16ngUAVF) - a changed project ID moves in short transactions (`bd10086210`).

## Current maintenance notes

- On an upstream bump, check that `fromDirectory` still adopts global sessions only through `globalSessionsIn`; an upstream rewrite of that query must keep the read outside the immediate transaction.
