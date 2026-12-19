# 2026-12-18 instance boots and BEGIN waits blocked m4max's event loop on the write lock

## Identity

- Workday: 2026-12-18
- Session: [`ses_d776daa89ffeZOpD6q3Pw5bKdg`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d776daa89ffeZOpD6q3Pw5bKdg) on the mini, prompted by coordinator [`ses_d797831efffeXjbIxgnRvQ39Nn`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d797831efffeXjbIxgnRvQ39Nn)
- Agent/platform: opencode Sisyphus, `anthropic/claude-opus-5-5` / darwin
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `write-on-read` (worktree off `dev-nowaker` at `54d32dca36`)
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `3378564fb9`, `e3dd449ef6`, `9c6fe1d903`, `7d9d696ef8`
- Forklog commit: this file's introducing commit

## User requests

Coordinator `ses_d797831efffeXjbIxgnRvQ39Nn`, following Damian's "let's make it our goal to KNOW what exactly keeps a process BUSY at any point in time":

> - `by sqlite.query begin immediate`: 42.7 s / 5 blocks, plus 14.0 s / 3 under `llm.request` and 8.1 s / 2 under `llm.wait` (a write lock waited for on the event loop mid-step).
> - `by sqlite.query update session < http.request GET /agent · Bun/1.4.5`: 27.5 s / 4 blocks; `update session < GET /session/:ses`: 9.8 s / 7. A GET handler writing the session row, and waiting on the shared write lock while doing it.
> Find which code issues `update session` on those GET paths [...] and who holds the write lock during the `begin immediate` waits. Fix the cause: no writes on read paths, or writes that don't block the loop waiting for the lock.

## Findings (m4max, read-only)

- `update session` under a GET was `Project.fromDirectory`, run by the instance boot of a process's first request. Its immediate transaction adopted global sessions of the directory with an UPDATE that read every one of the directory's 13,413 rows through the directory index. `opencode.log` `sqlite write lock held` lines: `Project.fromDirectory < InstanceStore.boot < InstanceStore.load` held the lock 16.8 s (PID 18123) and 13.0 s (PID 12309), plus five more of 5.5-5.8 s that day.
- `begin immediate` blocks were waits, not holds: bun:sqlite waits out `busy_timeout` (5 s) on the thread. The holders during them were other processes' transactions (`SessionPrompt.run` and `SessionPrompt.prompt` holds of 5.4-10.9 s, and the boot transactions above). vt-863's sampled blame showed some of those holders stalled on opencode-tools' `observe@index.ts` (its write-hold wrapper) inside a plugin's synchronous reads and in `runTmuxBlocking`; those are Vibeterm plugin code, not this fork.
- A block's window started at the writer's previous run, a second before the thread was held, so a statement that ended just before a block could take the blame.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `opencode` | `dev-nowaker` | `54d32dca36` | `9c6fe1d903` | `vibeterm_worktree_land` of `write-on-read` (3 commits), pushed to `origin` and `nowaker-github` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [An instance boot finds global sessions to adopt before taking the write lock](../features/2026-12-18-project-boot-write-lock.md) | new | `test/project/migrate-global.test.ts` |
| [SQLite admission recovery and safe diagnosis](../features/sqlite-admission.md) | changed: BEGIN never waits on the thread | `core/test/database-begin-wait.test.ts` |
| [Show and record what keeps a session busy, stage by stage](../features/2026-12-17-busy-stages.md) | changed: block window, four frames | `test/busy` |

## Verification

- m4max, read-only: the old UPDATE's filter took 626 ms cold / 30 ms warm with no lock contention; the rowid intersection 0.7-1.4 ms (2,207 matching rows for the largest global directory: 1.9-9.5 ms).
- `core/test/database-begin-wait.test.ts` (new): another connection holds `BEGIN IMMEDIATE`; each refused BEGIN returns in under 100 ms and the retry commits after the holder does. On the old code one BEGIN held the thread 5,360 ms.
- `test/project/migrate-global.test.ts` (new case): with and without a directory index, a boot with no stray global session runs no `update session`; one stray is adopted. On the old code the boot runs `update session` under `begin immediate`.
- `bun test` in `packages/core`: 1,278 pass, 0 fail (acquisition test's backoff values updated to 10-100 ms).
- `packages/opencode`: `test/project` (all), `pause-contention`, `touch-writer`, `exact-owner-fence`, `httpapi-error-middleware`, `test/busy`: all pass except `Worktree.remove > continues when git remove exits non-zero after detaching`, which times out identically on the base.
- `bun typecheck` in `packages/core` and `packages/opencode`: clean.

## Build and install

- `OPENCODE_SRC=<status-block worktree detached at 9c6fe1d903> .vibeterm/build.sh` (the `write-on-read` worktree's install lacked `vite`).
- Installed on the mini: `1.19.5-vt-875-006d837c50`; retry-header cap marker present; `.vibeterm/smoke.sh`: `SMOKE OK`.
- Not installed on m4max; no serve unit or tab restarted.

## Commit provenance

- `3378564fb9` - fix(project): find global sessions to adopt before the write lock, by index alone
- `e3dd449ef6` - fix(core): a retried transaction's BEGIN never waits out busy_timeout on the thread
- `9c6fe1d903` - fix(busy): blame a block on work during its own window, with four sampled frames
- Required trailer: `AI-Session-ID: ses_d776daa89ffeZOpD6q3Pw5bKdg`

## Unknowns and blocked verification

- Holders that keep the lock long remain: `SessionPrompt.run`/`prompt` transactions of 5-11 s, some stalled by opencode-tools plugin code running synchronously while they hold it. This fix stops the waiters from blocking their event loops; it does not shorten those holds.
- Statements outside a retried transaction (autocommit writes, nested savepoints) still wait out busy_timeout on the thread.
- `Worktree.remove` test timeout on the mini is pre-existing and not investigated.

## Follow-up: statement blame share

Coordinator `ses_d797831efffeXjbIxgnRvQ39Nn` asked to re-measure `GET /session/status` (`select session`, `select pragma_data_version`) and `update session < GET /session/:ses` on vt-876 and fix only what remained.

- Measured on m4max, read-only: busy logs of the 103 opencode processes whose first span is after 2026-12-19T00:52Z (vt-876 and vt-878 by user agent), 271 minutes.
- `update session` under `GET /session/:ses` or `GET /agent`: 0 blocks (the boot adoption fixed in `3378564fb9`).
- Pause read under `GET /session/status`: 280 runs of 100 ms or more, 80 s in total, p50 142 ms (before `3db07e471e`: 4,523 runs, 1,360 s in 7 h). 9 blocks were blamed on it (13.2 s), but it ran for only 2.2 s of them.
- `data_version` probe: 32 runs of 100 ms or more, 13.4 s in total, longest 2.5 s; 1 block (1.5 s). A live 60 s loop on m4max measured it at p99 13 ms, so a slow probe is a wait (read-transaction start or a starved thread under load 15-80), not work.
- Boot global-session lookup under `GET /agent`: 7 runs of 100 ms or more, 8.5 s, longest 2.3 s, all on a process's first request.
- The blame, not the work, was what remained: 271 of 310 statement-blamed blocks had the statement run for under a fifth of the block (749.8 s of blocks, 100.8 s of statement time). `7d9d696ef8` blames a statement only for a block it filled at least half of; otherwise the sampled stacks name the block and the statement follows as `· also <chain> for N ms`.
- `test/busy/blocked.test.ts` `does not blame a short slow statement for a block that other code mostly held`: fails on the old blame with `sqlite.query with n · 1 rows 0.0 MB < http.request GET /session/status · omo`; passes 3 of 3 runs with the fix (busy suite 12/12). `bun typecheck` in `packages/opencode` clean.
- Built from the `status-block` worktree at `7d9d696ef8`, installed on the mini as `1.19.5-vt-881-006d837c50`: guard gate passed, retry cap present, `smoke.sh` OK. Not installed on m4max.
- Largest blockers in the same logs, not addressed here: a dynamic `importModule` in `load@chunk-*.js` (231 s, 42 blocks), a `bun:sqlite` `iterate` (85 s, 2 blocks), opencode-tools reads through its write-hold `observe@index.ts` (`read@listing-v1.ts` 54 s, `writeRetiredSessions@retired-write.ts` 51 s), and 1,566 slow `select part` statements under `plugin.hook tool.definition` (251 s of statement time).
