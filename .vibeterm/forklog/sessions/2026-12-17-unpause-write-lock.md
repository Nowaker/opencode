# 2026-12-17 unpause and prompt admission held m4max's shared write lock for up to 78 s

## Identity

- Workday: 2026-12-17
- Session: [`ses_d793f6b2fffekdondqy2SVSZv2`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d793f6b2fffekdondqy2SVSZv2), spawned by coordinator [`ses_d797831efffeXjbIxgnRvQ39Nn`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d797831efffeXjbIxgnRvQ39Nn)
- Agent/platform: `anthropic/claude-opus-5-5` (high) / darwin, mini
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `unpause-lock`
- Upstream base: `006d837c50` (`v1.19.5`)
- Source result commit(s): `e013116e27`
- Forklog commit: this file's introducing commit

## User requests

> Damian's coordinator sessions on m4max spin for minutes and do nothing. One measured cause: single transactions hold opencode.db's write lock (shared by every opencode process on the machine) for tens of seconds, so every other session's writes wait behind them.

> 1. Measure, don't guess: count and time the statements those three paths run inside their transaction on a fixture session with thousands of messages and large `summary.diffs` (build it in a scratch DB in the test). Name which reads dominate.
> 2. Restructure so reads that don't need the write lock run before `BEGIN IMMEDIATE` (with a cheap re-validation inside, e.g. pause `at`/row version), and history lookups use indexed narrow queries (latest user row by `(session_id, time_created)` index, not a hydrated scan). Keep the existing pause/unpause semantics and their tests green.
> 3. A regression test asserting the transaction for unpause/pause/admission on a large session stays under a bound measured by statement count (not wall time).

## Goals

- Name what the unpause, pause and admission transactions read under the lock, and bound each transaction's statements.

## Constraints and non-goals

- Never touch `ses_db3847fb5ffejnoEK26vSvBe4c` or `ses_ef8235798ffejGr4sa22eXmVNv`; no queries against m4max's live `opencode.db`.
- Build and install only on the mini, if at all; m4max rollout belongs to the coordinator.
- Coordinated with [`ses_d796085acffep5eLopLOaiGt75`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d796085acffep5eLopLOaiGt75) (turn-stage spans in `message-v2.ts` and `prompt.ts` call sites); it rebases onto this change. `hydrate`, `scanNewest` and `page` signatures are unchanged.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `vibeterm/opencode` | `dev-nowaker` | `c5e23e9e7f` | `e013116e27` | fast-forward from `unpause-lock` |

## Measurements

Statements and hold time of the largest write transaction per action, via a temporary per-statement tally on `WriteHold` (removed before commit). Fixture A: 1,500 turns (3,000 messages, 8 KB per diff body) and 40 subagents. Fixture B: 3,000 turns (6,000 messages, 20 KB per diff body), no subagents. Mini, local SSD, no lock contention; m4max's times are larger because each history page re-parses far bigger rows.

| Action | A before | A after | B before | B after |
|---|---|---|---|---|
| unpause | 1,109 / 101 ms | 31 / 3 ms | 29 / 3 ms | 28 / 4 ms |
| unpause with composer selection | 1,258 / 157 ms | 57 / 12-19 ms | 298 / 238 ms | 57 / 14 ms |
| `prompt(unpause: true)` admission | 1,155 / 100 ms | 74 / 10 ms | 75 / 7 ms | 74 / 8 ms |
| pause (per transaction) | 31-33 | 31-33 | 33 | 33 |
| plain and held prompt admission | 30-69 | 30-69 | 30-69 | 30-69 |

- Before: the descendant walk dominated the statement count (about 27 statements per inherited pause, through `Session.get`, `requireExecutionHome` and `setMetadata`); the history scan (122 statements for 3,000 messages, 2 per 50-message page) dominated time, since each page re-parses message JSON in `projectedMessageColumns`. With 20 subagents the regression fixture's largest transaction was 569 statements, close to m4max's 529 and 557.
- Pause and admission were already bounded: pause writes each child in its own transaction.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Unpause and prompt admission hold the shared write lock for a bounded number of statements](../features/2026-12-17-pause-write-lock-bound.md) | added | `e013116e27`, red/green regression test |
| [Pause a session after its current step and unpause it later](../features/2026-11-14-session-pause.md) | changed: inherited pauses released after the root, one transaction each | `pause.test.ts` 82 pass |
| [Log which process holds the SQLite write lock too long](../features/2026-10-11-sqlite-write-hold-log.md) | extended: `WriteHold.observe` | `database-write-hold.test.ts` 7 pass |

## Verification

- `bun test test/session/pause.test.ts -t "bounded number of statements"` - unchanged source: fail (`Received: 569`, `<= 80`); fixed: pass.
- `bun test test/session/pause.test.ts` - 82 pass, 0 fail. The worktree's `bun install` could not build `tree-sitter-powershell`, so its package (with the prebuilt `.wasm`) was copied from `~/.bun/install/cache` into the worktree's `node_modules`; without it, the same 10 deferred-call tests fail on unchanged source too.
- `bun test test/session/prompt.test.ts` - 124 pass, 1 skip, 1 fail in each of two runs, a different test timing out each time at load average 33-41 on the mini; both pass alone with the fix.
- `bun test test/database-write-hold.test.ts` in `packages/core` - 7 pass.
- `bun run typecheck` in `packages/opencode` and `packages/core` - clean.

## Build and install

- Build command: not run.
- Installed artifact: not installed; m4max rollout is the coordinator's.
- Running services: not applicable.

## Commit provenance

- `e013116e27` - fix(session): keep history reads and subagent releases out of the unpause write lock.
- Required trailer: `AI-Session-ID: ses_d793f6b2fffekdondqy2SVSZv2`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-17-unpause-write-lock.md
```

## Unknowns and blocked verification

- Not verified on m4max's real sessions: the fix was not installed there, and the live database was not queried.
- The m4max `createUserMessage` holds of 5-10 s and `pause` holds of about 6 s ran 30-70 statements in the fixture. Their time likely came from other fibers' synchronous history reads in the same process running between the transaction's statements; that is not proven and not changed here.
