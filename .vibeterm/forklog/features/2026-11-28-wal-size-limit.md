# OpenCode database connections cap the WAL space a reset retains

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `wal-size-limit`
- First local commit: `fc33e550df`
- Current local commit(s): `fc33e550df`; merge `38648b7545`
- Upstream base when introduced: `006d837c50` (v1.19.5)
- Last checked against upstream: `c618499abc` (v1.19.6; the patch applies with a three-way apply, the core hunk context needs adapting for a strict apply)

## Original request

Desktop's `opencode.db-wal` stayed at 16,924,590,080 B after its backlog cleared, and 12 of 12 outside TRUNCATE attempts by the Vibeterm collector failed because readers are always present. Assigned by ses_ef8235798ffejGr4sa22eXmVNv; built by ses_ddd4acf0effeX5Tr5eq5n2sN0H, together with the matching Vibeterm writers change (Tools `fix/opencode-wal-size-limit`).

## Goals

- Every connection the shared database layer opens (Bun and Node openers: TUI, worker, server, plugins through the app service, SQL-query mode) sets `PRAGMA main.journal_size_limit = 67108864` before migrations.
- The interactive `opencode db` sqlite3 subprocess sets the same limit at startup without printing anything before the user's queries.

## Non-goals

- Capping a live WAL backlog that a reader pins, forcing checkpoints, or adding waits.
- Changing read-only opens or unrelated generic databases.

## Rationale and constraints

- SQLite reuses a fully checkpointed WAL from its start without returning its allocation; `journal_size_limit` truncates it on that natural reset.
- 64 MiB is about 16,300 4 KiB frames including overhead, about 2.7 minutes of desktop's observed write rate and well above the automatic checkpoint threshold.
- Connections already open keep the old policy until they reopen; the first shrink needs a reset by a configured writer.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `fc33e550df` | 2026-11-28 | Connection-local WAL size limit, `opencode db` sqlite3 prelude, docs | `packages/core/src/database/database.ts` (`walSizeLimitPragma`), `packages/opencode/src/cli/cmd/db.ts`, `packages/web/src/content/docs/cli.mdx` |

## Verification

- hania-arch, MemoryMax 6G, shared test lock: red at a natural reset (74,283,632 B retained), green exactly 67,108,864 B; the writer committed at busy_timeout=0 while an older reader kept its snapshot. 62 core database tests pass; core and opencode package typechecks pass; both `opencode db` entry paths report 67108864 with no extra output. Reviewed by ses_ef8235798ffejGr4sa22eXmVNv.

## Upstream

- Upstreamable as-is (no fork-only imports). Not filed: the anomalyco/opencode PR slots are full (3/3).
