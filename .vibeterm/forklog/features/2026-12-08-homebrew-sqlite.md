# Homebrew's SQLite on macOS

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `homebrew-sqlite`
- First local commit: `0f28878161` (before landing; the rebased commit on `dev-nowaker` is the one to read)
- Current local commit(s): see `git log --grep "load Homebrew's SQLite on macOS" dev-nowaker`
- Upstream base when introduced: `TBD` (the `dev-nowaker` tip `87df7a9af5` it lands on)
- Last checked against upstream: `TBD`

## Original request

From coordinator `ses_db3847fb5ffejnoEK26vSvBe4c` to worker `ses_da6774cadffeaGZQQgyXEghGlQ`, relaying Damian's choice of "Both" (ship our own SQLite now, upgrade m4max to macOS 27 later):

> **opencode fork** (compiled Bun binary; find the fork via `_lib/forks-dir`): the same, at startup, before the DB opens; build via the fork's `.vibeterm/build.sh` (which runs the v2-guard gate).

## Goals

- Every opencode process on macOS (TUI, its server worker, `serve`, `db`) runs Homebrew's SQLite instead of Apple's `/usr/lib/libsqlite3.dylib`, which is 3.51.0 on macOS 26 and has the WAL-reset corruption bug fixed in 3.51.3.
- Checkpoints keep reaching the disk with F_FULLFSYNC as under Apple's build.

## Non-goals

- Linux: Bun links its own SQLite (3.53.4 in Bun 1.4.4).
- Installing or upgrading Homebrew's sqlite: Vibeterm's `sqlite-library` setup step does that.

## Rationale and constraints

- Bun loads Apple's library on macOS. `Database.setCustomSQLite` must run before any database opens; Bun loads the library inside the call and refuses a different one afterwards.
- Bun keeps a path it failed to load and fails every later open, so a failure selects Apple's library again rather than leaving the process without SQLite.
- Apple builds with `SQLITE_DEFAULT_CKPTFULLFSYNC`; Homebrew does not, and a plain fsync on macOS leaves write order to the drive cache.
- The path matches Vibeterm's `_lib/sqlite-library/select.ts`, so a Vibeterm plugin selecting again inside this process is accepted.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `0f28878161` | 2026-12-08 | Select Homebrew's library first thing; `checkpoint_fullfsync` on every core connection | `packages/core/src/database/sqlite-library.ts` (`SqliteLibrary.choose`, `selection`), first import of `packages/opencode/src/boot.ts`, import and `PRAGMA checkpoint_fullfsync` in `packages/core/src/database/sqlite.bun.ts` `nativeLayer` |

## Verification

- `bun test test/sqlite-library.test.ts` (packages/core, m2pro) - 6 pass, including the real opencode database layer reporting Homebrew's version and `checkpoint_fullfsync = 1`.
- `bun test` of the six `database-*`/`sqlite-error` suites (packages/core) - 50 pass.
- `bun run typecheck` in `packages/core` and `packages/opencode` - exit 0.
- `OPENCODE_SRC=<worktree> OPENCODE_INSTALL=<scratch> .vibeterm/build.sh` (m2pro) - built `1.19.5-vt-760-006d837c50`, v2-guard gate passed against the built binary and `opencode-ai@1.19.6`.
- Manual surface: the built binary's `opencode db "select sqlite_version()"` with scratch homes printed `3.54.1` (Homebrew); the installed binary printed `3.54.0` (Apple). A scratch `opencode serve` was read from outside with Vibeterm's `readLoadedSqlite`: `homebrew`, `/opt/homebrew/Cellar/sqlite/3.54.1/lib/libsqlite3.3.54.1.dylib`.

## Timeline

- 2026-12-08 `ses_da6774cadffeaGZQQgyXEghGlQ` - initial build, for coordinator `ses_db3847fb5ffejnoEK26vSvBe4c`.

## Current maintenance notes

- An upstream bump checks that `boot.ts` still imports `@opencode-ai/core/database/sqlite-library` before anything that can open a database, and that `sqlite.bun.ts` `nativeLayer` is still the core open path.
- Vibeterm's `sqlite-writer-versions` doctor row reads which library each running opencode process mapped; a regression shows there as Apple's library.
