# An instance boot finds global sessions to adopt before taking the write lock

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `write-on-read`
- First local commit: `3378564fb9`
- Current local commit(s): `3378564fb9`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`
- Upstream: none yet. The same query is in upstream `v1` `Project.fromDirectory`.

## Original request

Coordinator `ses_d797831efffeXjbIxgnRvQ39Nn`, relaying Damian's goal ("let's make it our goal to KNOW what exactly keeps a process BUSY at any point in time"):

> `by sqlite.query update session < http.request GET /agent · Bun/1.4.5`: 27.5 s / 4 blocks; `update session < GET /session/:ses`: 9.8 s / 7. A GET handler writing the session row, and waiting on the shared write lock while doing it. [...] Fix the cause: no writes on read paths, or writes that don't block the loop waiting for the lock.

## Goals

- Booting an instance holds the shared write lock for no session read and writes no session row when no global session of the directory needs adopting.

## Non-goals

- Changing which sessions are adopted: still the global project's sessions whose `directory` equals the opened directory.

## Rationale and constraints

- Every first request of a process (`GET /agent` from the TUI worker, `GET /session/:ses` from a plugin) boots the instance through `Project.fromDirectory`, whose immediate transaction ran `UPDATE session SET project_id = ? WHERE project_id = 'global' AND directory = ?`.
- SQLite picked the directory index (Vibeterm's `vt_session_app_tools_directory_idx`) and read every row of the directory to test its project. On m4max `/Volumes/projects/nowaker/opencode-tools` has 13,413 sessions, none global: the write lock was held 13.0-16.8 s per boot and the event loop blocked on the statement.
- The candidates are listed before the transaction. With an index led by `directory`, the rowids of `session_project_idx` and that index are intersected (covering, 0.7-1.4 ms on m4max); without one, the global project's rows are read (`+directory` keeps the planner off a scan by directory). Only those ids are updated under the lock, with the `project_id = 'global'` guard kept.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `3378564fb9` | 2026-12-18 | stray global sessions listed by index before the lock; updated by id only when present | `globalSessionsIn` and the `strays` update in `Project.fromDirectory`, `packages/opencode/src/project/project.ts`; test `a boot with no global sessions to move writes no session row ...` in `test/project/migrate-global.test.ts` |

## Verification

See the [session record](../sessions/2026-12-18-write-on-read.md).

## Timeline

- 2026-12-18 [`ses_d776daa89ffeZOpD6q3Pw5bKdg`](../sessions/2026-12-18-write-on-read.md) - initial fix; vt-875 on the mini.

## Current maintenance notes

- On an upstream bump, check that `fromDirectory` still adopts global sessions only through `globalSessionsIn`; an upstream rewrite of that query must keep the read outside the immediate transaction.
