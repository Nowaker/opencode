# 2026-12-17 session.status plugin events and SessionPause.list blocked m4max's event loop

## Identity

- Workday: 2026-12-17 (work ran past midnight, 2026-12-18 ~04:00-04:30 America/Chicago)
- Session: [`ses_d776daa89ffeZOpD6q3Pw5bKdg`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d776daa89ffeZOpD6q3Pw5bKdg) on the mini, spawned by coordinator [`ses_d797831efffeXjbIxgnRvQ39Nn`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d797831efffeXjbIxgnRvQ39Nn)
- Agent/platform: opencode Sisyphus, `anthropic/claude-opus-5-5` / darwin
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `status-block` (worktree off `dev-nowaker` at `a493f103a5`)
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `3db07e471e`, `645b30883a`
- Forklog commit: this file's introducing commit

## User requests

Damian, relayed verbatim by the coordinator:

> something is getting stuck at something that these session simply spin and don't move at all. figure it out, fix the root cause

> let's make it our goal to KNOW what exactly keeps a process BUSY at any point in time.

## Goals

- Measure what `plugin.event session.status · internal` (2,967 s) and `GET /session/status` -> `SessionPause.list` (991 s), the two largest blockers in m4max's busy logs, actually cost per call, and fix the dominant cost.
- Regression tests bounding statements and bytes per call, not wall time.

## Constraints and non-goals

- Build and install only on the mini; no m4max install or tab restart (the coordinator rolls out).
- No unindexed queries on m4max's live `opencode.db`; every probe there was narrowed by `session_project_idx` or `vt_session_paused_idx` and checked with `EXPLAIN QUERY PLAN`.

## Findings (m4max, 152 busy logs, read-only)

- `GET /session/status`: 66,464 calls in 7.1 h (about 2.6 a second; OMO 56,624, codelight 9,826). Each call ran `SessionPause.list`, which read every paused row's whole metadata in the project: 180-305 rows, 0.46-0.68 MB. Its `select session` statement: 4,523 slow (>= 100 ms) runs, 1,360 s in total, p50 175 ms, p99 1.8 s, max 8.8 s; 553 event-loop blocks totalling 1,617 s were blamed on it.
- `plugin.event session.status · internal` was misattributed. The internal hook (Codex auth's `event`) returns at once for anything but `session.deleted`. In every sampled block, all six plugins' `session.status` spans started together and ended together at the block's end: they were queued before the block and resumed only as it ended, and the blame picked the waiter with the largest overlap. The real holder was unrecorded.
- OMO's `session.status` / `session.updated` handlers (`plugin/event.ts`, `background-agent/manager.ts`, `session-tool-permissions.ts`) do only map lookups and early returns; no fix needed there.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `opencode` | `dev-nowaker` | `a493f103a5` | `645b30883a` | `vibeterm_worktree_land` of `status-block` (2 commits), pushed to `origin` and `nowaker-github` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Pause a session after its current step and unpause it later](../features/2026-11-14-session-pause.md) | changed: `SessionPause.list` probe-cached, pause-only indexed read | `test/session/pause-list-bound.test.ts` |
| [Show and record what keeps a session busy, stage by stage](../features/2026-12-17-busy-stages.md) | changed: block blame from sampled stacks and `js.sync`, waiting event hooks never blamed | `test/busy/blocked.test.ts` |

## Verification

- m4max read path for project `26ad432e…` (180 paused rows): old statement p50 58 ms / 464 KB; pause-only read through `vt_session_paused_idx` p50 4.4 ms / 88 KB; the change probe 0.08 ms. `data_version` changed in 8 of 19 0.45 s intervals, so most polls are answered from the probe alone.
- `bun test test/session/pause-list-bound.test.ts` - 1 pass. 3,000-session fixture with 2 KB of other metadata each: a cold call is probe + one read of 300 rows under 60 KB; an unchanged call is the probe alone (1 row); a local write, another connection's commit and a newly built partial index each trigger exactly one re-read, through the index once it exists. Fails on the base `pause.ts` (one statement, no probe).
- `bun test test/busy` - 11 pass. The two new blame tests fail on the base (`plugin.event session.status · omo (finished as the block ended)` and `· internal (finished as the block ended)`) and pass with the fix: `js.sync < plugin.event session.status · omo`, and `js holdTheThread@blocked.test.ts:…` for a block the event hook only waited through.
- `bun test test/session/history-read-bound.test.ts` - pass.
- `bun test test/session/pause.test.ts pause-contention pause-refusal test/server/httpapi-session.test.ts` - 135 pass, 10 fail. The same 10 fail identically with the base `pause.ts` (tool parts end as `error` on the mini, the known missing `tree-sitter-powershell` bash parser); not caused by this change.
- `bun typecheck` in `packages/opencode` - clean.
- Profiler cost measured in Bun 1.4.5: idle CPU 1.3 -> 2.1 ms per second at the 10 ms interval (1 ms interval: 6 ms per second, rejected).

## Build and install

- Build command: `OPENCODE_SRC=<status-block worktree> .vibeterm/build.sh` (worktree at `645b30883a`, same tree as `dev-nowaker`; the primary checkout lacks `packages/app` dependencies, so `vite` was missing there).
- v2 migration guard gate: PASSED. Retry-header cap marker present.
- Installed on the mini: `1.19.5-vt-862-006d837c50` at `~/projects/webapps/opencode-build/bin/opencode`; previous binary archived as `opencode.prev-1797589472`. Binary 184.5 MB -> 193.3 MB (+8.7 MB from keeping identifiers).
- `.vibeterm/smoke.sh` on the installed binary: `SMOKE OK`.
- Not installed on m4max or desktop; no serve unit or tab restarted.

## Commit provenance

- `3db07e471e` - fix(session): list paused sessions from their pauses alone, and only after a commit
- `645b30883a` - fix(busy): name the code that blocked the event loop, not the hooks that waited
- Required trailer: `AI-Session-ID: ses_d776daa89ffeZOpD6q3Pw5bKdg`

## Unknowns and blocked verification

- The sampled-stack blame has not yet named a real m4max block: that needs this build running there. Until then the real holder behind the former `plugin.event session.status` blocks is unknown.
- `begin immediate` waits (680 s in the evidence) were not addressed.
- `PAUSED_INDEX_DEFINITION` must stay byte-equal (after whitespace collapse) to opencode-tools `SESSION_PAUSE_DEFINITION`; if it drifts, `list` falls back to the project index, still pause-only and still probe-cached.
