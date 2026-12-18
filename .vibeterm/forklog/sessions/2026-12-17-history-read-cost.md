# 2026-12-17 history reads re-parsed every message's diff JSON on each page

## Identity

- Workday: 2026-12-17
- Session: [`ses_d783573cbffeOwpaBMyBIiu08i`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d783573cbffeOwpaBMyBIiu08i), spawned by coordinator [`ses_d797831efffeXjbIxgnRvQ39Nn`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d797831efffeXjbIxgnRvQ39Nn)
- Agent/platform: `anthropic/claude-opus-5-5` (high) / darwin, mini
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `history-read-cost`
- Upstream base: `006d837c50` (`v1.19.5`)
- Source result commit(s): `cf6e8e698a`
- Forklog commit: this file's introducing commit

## User requests

Damian, relayed verbatim by the coordinator:

> something is getting stuck at something that these session simply spin and don't move at all. figure it out, fix the root cause

> let's make it our goal to KNOW what exactly keeps a process BUSY at any point in time.

The coordinator's brief: measure which statements dominate `prompt.build` and a history page on a fixture with large `summary.diffs` before changing anything, fix the dominant cost, bound it with statement/byte regression tests, and move `createUserMessage`'s and `SessionRevert.cleanup`'s history reads out of the write lock.

## Goals

- Name and remove the dominant cost of reading a long session's history.

## Constraints and non-goals

- Never touch [`ses_db3847fb5ffejnoEK26vSvBe4c`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_db3847fb5ffejnoEK26vSvBe4c) or [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv); no queries against m4max's live `opencode.db`. m4max was read only through its busy-state logs (`~/.local/state/opencode/busy/*.jsonl`).
- The mini's own `opencode.db` holds a synced copy of `ses_db3847fb5ffejnoEK26vSvBe4c`; its rows were copied read-only into a scratch database and measured there.
- Install on the mini only; m4max rollout is the coordinator's.

## What kept the processes busy

- `prompt.build` itself was not slow. In m4max's busy history, the 8-18 s `prompt.build` spans were spent in `prompt.system environment`/`instructions`, which do no history reads: the event loop was held by other work in the same process.
- m4max's busy logs (`loop.blocked` records, all 138 process logs) blamed `sqlite.query select json_each < history.page < http.request GET /session/:ses/message · oh-my-openagent` for 2,255 s of blocks (558 blocks), and `select part` under the same request for 1,588 s (725). In the process serving `ses_db3847fb5ffejnoEK26vSvBe4c`, the first cause was 321 s (79 blocks), the largest.
- Other large blockers, not changed here: `plugin.event session.status · internal` (2,967 s, attributed by "finished as the block ended"), `select session < GET /session/status` (991 s; `SessionPause.list` evaluates `json_extract` over the project's session metadata), and `begin immediate` waits (680 s).
- `ses_db3847fb5ffejnoEK26vSvBe4c`'s copy: 16,001 messages, 698 MB of message JSON, 684 MB of it in 175 user rows with `summary.diffs` bodies (up to 8.4 MB each); 52,526 parts, 109 MB.

## Measurements

Statements counted through `SlowStatement.observe(..., 0)`; bytes are result text and blob sizes. Real copy of the session on the mini at load average 20-25; "repeat" is a second read in the same process.

| Read | Before | After, repeat | After, first read in a process |
|---|---|---|---|
| 512-message page (`GET /session/:id/message?limit=512`) | 2 statements: projection 513 rows 0.3 MB 16-19 ms, parts 1,566 rows 6.2 MB; 27 ms | 2 statements: keys 513 rows, part keys 1,566 rows 0.1 MB; 2 ms | 3 statements, 5.4 MB of parts; 17 ms |
| Turn history (`filterCompactedEffect`, stops at the last compaction: 67 messages) | 4 statements, 0.9 MB, 13 ms | 4 statements, under 0.1 MB, 1 ms | 6 statements, 0.9 MB, 5 ms |
| Full history, 50 per page (`GET /session/:id/message` without `limit`) | 642 statements, 1,531 ms SQL, 10.3 MB messages + 113.8 MB parts | 963 statements, 273 ms SQL, 0.9 MB messages + 116.8 MB parts | 1,414 statements, 3,052 ms SQL |
| Turn summary reply query | 0.55-0.62 s per turn | 0.00 s (index range from the prompt's `time_created`) | same |

- A full key scan with `length(cast(data as blob))` took 118.8 ms; with `octet_length(data)` 7.7 ms (no size: 6.9 ms).
- Full history still re-reads most part JSON: its 113.8 MB of parts exceed the part cache's 32 MB.
- The first read in a process still runs the projection over every uncached message; it is slower than before because each page adds a key statement.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A history read fetches message and part JSON only for rows the caches lack](../features/2026-12-17-history-read-cost.md) | added | `cf6e8e698a`, red/green `history-read-bound.test.ts` |
| [Message shape normalization](../features/2026-05-23-message-shape-normalization.md) | extended: caches consulted before any JSON is read | `message-v2-*.test.ts` pass |
| [Show and record what keeps a session busy, stage by stage](../features/2026-12-17-busy-stages.md) | extended: `SlowStatement.observe` minimum, read counts in `history.*` details | `test/busy` pass |

## Verification

- `bun test test/session/history-read-bound.test.ts` - unchanged `packages/opencode/src` (core's `SlowStatement` kept): 0 pass, 4 fail (`Received: 60` for revert cleanup; `malformed JSON` for the summary filter); with the fix: 4 pass.
- After rebasing onto `10e57254f3`: `bun typecheck` in `packages/opencode` and `packages/core` clean; history, message-v2, pagination, revert and summary tests 136 pass; `prompt.test.ts` + `pause.test.ts` 212 pass, 1 skip, 0 fail.
- Before the rebase, 18 files (history, message-v2, revert, summary, session, fork, compaction, busy, HTTP session, pause, prompt): 528 pass, 2 skip, 1 fail; core database tests 51 pass, 1 fail. Failures that also fail on the base commit:
  - `httpapi-session.test.ts`: one test times out after 40-47 s in a full-file run on both the base and the fix (a different test each time); `serves read routes` passes alone on the fix.
  - core `DatabaseMigration > serializes concurrent embedded initialization for one database path` fails on the base too.
  - `prompt.test.ts` `a prompt sent before an abort is not sent by the aborted turn, and the next run reads it` failed 3 of 3 runs on the base at load 20-25 (passed in the final run).
- The worktree's `bun install` could not build `tree-sitter-powershell`; its package was copied from `~/.bun/install/cache` into the worktree's `node_modules`, as in [the unpause session](./2026-12-17-unpause-write-lock.md).

## Build and install

- Build command: `OPENCODE_SRC=.vibeterm/worktrees/history-read-cost .vibeterm/build.sh` at `cf6e8e698a` (the primary checkout's `packages/app` had no `vite`, so it was built from the worktree, same commit); v2 migration guard gate passed against the built binary, `opencode-ai@1.19.6` and `@opencode/cli@2.6.3`.
- Installed artifact: `1.19.5-vt-859-006d837c50`, `/Volumes/projects/webapps/opencode-build/bin/opencode` (inode 44825893), mini only.
- Running services: none restarted; running tabs keep the old executable until their own restart.
- Installed-binary check: `serve` on a free loopback port with a scratch HOME and `OPENCODE_DB` pointing at the scratch copy of `ses_db3847fb5ffejnoEK26vSvBe4c`; three `GET /session/:id/message?limit=512` requests returned the same 6.88 MB body in 338, 34 and 17 ms. The process's busy log recorded `history.page 512 rows 8.2 MB (512 read 8.2 MB) · 1566 parts 6.1 MB (1566 read 6.1 MB)` in 78 ms, then `(0 read 0.0 MB)` for both messages and parts in 4 and 3 ms. Server stopped and scratch removed afterwards.

## Commit provenance

- `cf6e8e698a` - fix(session): read message and part JSON only for rows the caches lack.
- Required trailer: `AI-Session-ID: ses_d783573cbffeOwpaBMyBIiu08i`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-17-history-read-cost.md
```

## Unknowns and blocked verification

- Not measured on m4max: the fix is not installed there and its live database was not queried.
- `createUserMessage`'s 5-10 s write-lock holds on m4max ran 30-70 statements in [the unpause session](./2026-12-17-unpause-write-lock.md)'s fixture; with revert cleanup now reading only the tail, admission reads no history under the lock. Whether the remaining hold time came from other fibers' synchronous history reads in the same process is likely but unproven until m4max runs this build.
