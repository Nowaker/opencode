# 2026-12-19 does opencode gain from an optional caching engine (Redis or in-process)?

## Identity

- Workday: 2026-12-19
- Session: [`ses_d70367787ffegwd9A0uYbb0tdu`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d70367787ffegwd9A0uYbb0tdu) on m4max, spawned by the fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv)
- Agent/platform: opencode Sisyphus, `anthropic/claude-opus-5-5` / darwin
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): none (research only, no source change)
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): none
- Forklog commit: this file's introducing commit

## User requests

Damian, relayed by the fork coordinator:

> you can ask the said oc & omo fork coordinator if maybe there's room for an optional caching engine to be used by opencode to make it faster overall. redis is a fantastic choice for key caching. here in ML, rack attack uses it for request counts per rules, e.g. ip, path per ip, and also for rails view framgnets caching, eg. cache of the entire homepage for site id X and some other params. i feel like opencode (and possibly even vibeterm itself) would improve greatly from it. oc & omo fork coord should investigate it for oc, and if it's a yes, go, at it.

## Answer

No Redis. Every expensive repeat in the data comes from one process re-reading its own local SQLite or rescanning its own worktree, not from processes missing data another process already has. The fixes are a caller bug in OMO, a scan-resistant part cache, small in-process memos in two opencode-tools plugins, and (not a cache) snapshot queueing. A Redis copy would hold the same JSON SQLite already serves from the page cache. It would still need a parse on every read and an invalidation from each of ~100 writer processes, and it would add a daemon per host that must fail open.

## Method

- Source: the busy-span logs every opencode process on m4max writes (`~/.local/state/opencode/busy/*.jsonl`): 5,285,438 spans from 514 process threads, 2026-12-17 20:54 to 2026-12-19 13:33 CST (40.6 h), loaded into DuckDB. Snapshot timings: 42,467 `snapshot op op=track` lines of `opencode.log` and `opencode.log.draining`, 2026-12-18 06:23Z to 2026-12-19 20:01Z. Installed build during the window: `1.19.5-vt-859` and later (key-first history reads included).
- Span totals of concurrent work overlap (the ~92 `tool.definition` hooks of a step run together), so wall-time sums overstate cost. Rankings below use spans on a step's sequential path, `loop.blocked` (time the event loop was held), and standalone re-measurements.
- Parent joins require the child to fall inside the parent's time window, because PIDs are reused over 40 h.
- No query touched `opencode.db` beyond one `project` row by primary key. Git probes ran against a copy of the snapshot store in `tmp/`.

## Where the time goes

| Rank | Hot spot | What repeats | Measured (40 h, m4max) | Cheapest correct fix | Owner |
|---|---|---|---|---|---|
| 1 | Snapshot `track` before each step | git scan of an unchanged worktree | 91% of tracks added 0 files (38,579 of 42,467) and took 211,881 s: 153,715 s queued behind other tracks of the same store, 58,167 s holding it. On a step's path: p50 437 ms, p95 6.6 s | Not a cache: let queued tracks share the next scan that starts after their request. One `serve` process with 43 sessions in `opencode-tools` waited 111,382 s (p50 9.5 s per track) | fork |
| 2 | History reads (`GET /session/:id/message`) | part JSON of the same rows | 389k limited reads (avg 286-393 rows), 30,940 s, p95 ~300 ms; 204 GB of part JSON re-read after cache misses. 9,263 s of blocked event loop under key-first `history.page` | OMO: stop the full-history walk. Fork: scan-resistant part cache | OMO + fork |
| 3 | Full-history reads (no `limit`) | the whole session, 50 rows per page | 3,099 requests, 10,809 s, p95 9-26 s | Same as rank 2 | OMO + fork |
| 4 | `experimental.chat.system.transform` hooks in `llm.prepare` | ancestor `readdir` walk for AGENTS.local.md, settings reads | agents-local-md 12,595 s (p50 14 ms, p95 2.2 s); vibeterm-spawn 2,109 s (p50 97 ms). Standalone the walk takes 1.4-5 ms; 1,248 of 2,579 calls over 1 s overlapped an event-loop block | In-process memo per directory without awaiting I/O on a hit | opencode-tools |
| 5 | Serializing an already cached history page | `projectHistory` + JSON of unchanged rows | ~280k fully cached requests, 7-12 ms each outside the read (~4,000 s) | Response memo keyed by the page's `(id, time_updated)` keys | fork |
| 6 | `tool.definition` in vibeterm-spawn | `loadSettings()` once per tool, ~92 per step | 0.43 ms per call standalone = 40 ms per step; `prompt.tools` total 1,898 s (p50 40 ms) | Read settings once per tool list | opencode-tools |
| 7 | `prompt.system instructions` / `environment` | instruction file discovery | 2,136 s (p95 748 ms) / 1,286 s (p95 823 ms) | Small; revisit after rank 1 removes the load | fork |

Not worth caching (measured):

- Startup plugin imports: OMO ~180 ms, vibeterm-spawn ~500-600 ms per process, the same with Bun's transpiler cache off (`BUN_RUNTIME_TRANSPILER_CACHE_PATH=0`). Bytecode compilation was already tried and dropped (opencode-tools `docs/research/2026-10-06-idle-cpu-startup.md`).
- Git's own caches for snapshots: on a copy of the `opencode-tools` store, `diff-files` 28 ms, `ls-files --others` 35-40 ms, `write-tree` 16 ms; `core.fsmonitor=true` with the built-in daemon and `core.untrackedCache` on or off changed nothing measurable. Rewriting `info/exclude` each track does not invalidate the untracked cache (35 vs 37 ms).

## Findings behind the ranks

### History reads: a walker larger than the cache

- The part cache (`packages/opencode/src/session/message-part-cache.ts`) holds 32 MB and evicts in insertion order; a hit does not refresh an entry. A loop that reads more than 32 MB of parts misses on every row.
- Process 33416 read `ses_d968e97ceffeby3sSWsLh5896A` every 2-3 s in pages of 512, 512, 512, 512, 512, 361 messages (~33 MB of parts) and re-read 19.7 GB in 5,137 pages. That session was re-read for 119.8 GB in all; `ses_d9d5eb938ffeZRPCq6IVCRJik2` 56.0 GB; the fork coordinator `ses_ef8235798ffejGr4sa22eXmVNv` 33.3 GB.
- The walker matches OMO's background-agent parent-wake reader: `MAX_WAKE_HISTORY_ROWS = 512`, `scanOlder: true` (`packages/omo-opencode/src/features/background-agent/parent-wake-session-inspector.ts`, called from `task-run-recovery.ts` reconcile). Its snapshot cache is a `WeakMap` keyed by the client object, and `resumeStoredParentWake` passes a new wrapper object on every call, so that path never hits it. Its live-server client (`shared/live-server-route.ts`, a separate `createOpencodeClient`) sends no plugin User-Agent, which fits the untagged requests (135 GB of the 204 GB). Attribution is by shape and code; tagging that client confirms it.

### Snapshots: unchanged worktree, serialized queue

- The 0-file tracks still run about seven git processes (`rev-parse`, `config`, `ls-files -ci`, `ls-files --stage`, `diff-files`, `ls-files --others`, `write-tree`) under the store's in-process queue (`snapshot/cohort.ts`). Queued tracks share a scan only while no writer is active; in a process with dozens of sessions one almost always is, so the average cohort is 1.08 and tracks run one by one.
- One store, the `opencode-tools` main checkout, took 201,907 s of the 211,881 s.

## Recommendation

1. OMO (rank 2-3): key the parent-wake snapshot by session ID instead of the client object, read only the newest rows, and tag the live client's User-Agent. Expected: most of the 204 GB re-read and of the 9,263 s blocked loop go away.
2. Fork part cache (rank 2-3): refresh recency on a hit, and stop admitting rows once a single read would evict rows it inserted itself, so a cyclic scan keeps the first 32 MB cached instead of none. For process 33416 that is about 97% hits instead of 0%. Test-first in `message-v2-part-cache.test.ts`.
3. Fork snapshots (rank 1): queue coalescing, not a cache. A track requested at time R can take the result of any scan that starts after R. Needs a design decision on the writer rule, since revert depends on it.
4. opencode-tools (ranks 4 and 6): memoize the agents-local-md discovery and the per-tool settings read. Hand-off to the TUI plumbing coordinator.
5. Fork response memo (rank 5): optional, after 1-2.

Redis or any shared store: no. If a cross-process memo is ever needed (for example a snapshot result per store), a row in the existing SQLite database or a file in the store's git dir does it without a new daemon.

## Verification

- Every number above comes from the DuckDB queries over the busy logs, the `snapshot op` log lines, or the standalone probes in this session (`tmp/cache-research/`, ignored, not committed).
- Not measured: the effect of each fix; phase 2 measures the same workloads after rollout.

## Build and install

- Phase 1: not run; no source changed.

## Phase 2

The fork coordinator approved (a)-(d) on 2026-12-19 and deferred (e). Tests, typechecks and installs ran on mini and hania-arch through their heavy-run queues, never on m4max.

- (b) part cache: `a5b7f34568` on review branch `part-cache-review` (from `5db68a95e0`). See [A history read fetches message and part JSON only for rows the caches lack](../features/2026-12-17-history-read-cost.md).
- (d) opencode-tools `16b2c0c`: vibeterm-spawn reads fleet settings only for the bash tool in `tool.definition`. The agents-local-md discovery numbers went to `ses_d7036ac83ffePlAskIEMB8gLpr`.
- (a) OMO `861894420c` (cross-client parent-wake reuse) landed and was rebuilt on hania-arch, mini and m1pro; a post-hoc review found stale-prefix reuse, fixed forward by `58fc7c8afd` + `ebb6a2c2af` (every wake decision reads fresh).
- (c) snapshot sharing while writers run: review rejected; held as a separate lane.
- Correction to rank 1: a no-op snapshot scan is about 100 ms of git on the `opencode-tools` worktree; the cost is the queue.
- mini busy logs, 2026-12-20: OMO 512-row history pages rose from 38-252 per hour (00-07Z) to 4,187-5,993 (09-11Z, after the 08:29Z rebuild) and 6,319-7,191 (14-17Z, fresh reads), 22-24.5 GB of part JSON per hour, 28,002 of them for `ses_ef8235798ffejGr4sa22eXmVNv` since 13:33Z. Cause not yet located.
- Not measured after rollout yet: nothing of (b) is installed.

## Review fix, 2026-12-22

- Session: [`ses_d5e1871a6ffeFMW9nm2j0ecrSn`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d5e1871a6ffeFMW9nm2j0ecrSn) on hania-arch, spawned by the forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu). Review: [`ses_d5fd2621fffec0jbEqWCw25Sfz`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d5fd2621fffec0jbEqWCw25Sfz).
- Branch `part-cache-idle`, from `dev-nowaker` `51bdd23f73`. (b) is carried over as `085fa79008` (was `a5b7f34568`) and its forklog commit as `e1fac4e694` (was `0642ea6151`); the fix is `3cf06f1f4a`. Not landed and not installed.
- Blocker: with the cache full of one session's parts, older pages of every other session were refused for good. The review's sequence (50 parts of 800 KB, then `filterCompactedEffect` of 150 messages of 40 KB) re-read 92 parts per scan. An older page now evicts parts nobody has read for five minutes, least recently read first.
- Also in the fix: a hit needs the stored size to match as well as `time_updated`, and `removePart`, `removeMessage` and session deletion forget the removed parts after the removal commits.
- Red first: the 7 new tests fail on `e1fac4e694` and pass on the fix. A scratch run of the review's sequence with the clock moved past the window: 92 parts re-read before, 0 after; the same after deleting the first session.
- On hania-arch, one file at a time with a 60 s test limit: `message-v2-part-cache` 12 pass, `history-read-bound` 4 pass, `message-v2-hydration` 11 pass. Under load 30 the part-cache file's oldest test had exceeded the default 5 s limit before any change. The typecheck of every package is the pre-push hook's, so a pushed branch has passed it.
- Not measured: the effect on a real workload, and memory with the cache kept full.

## Follow-ups to the review fix, 2026-12-24

- Session: [`ses_d5e1871a6ffeFMW9nm2j0ecrSn`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d5e1871a6ffeFMW9nm2j0ecrSn) on hania-arch. Branch `part-cache-followups`, on `part-cache-idle` `98194d92dc`: `98bc9325be` and the commit before this one. Not landed and not installed.
- A cached part is served only for the message it was read with; a part moved under the same time and size kept its old message. Red first.
- Removing a message no longer searches the whole part cache: 300 removals cost 0.2 s with 5,363 cached parts and 0.9 s with 60,349, inside the revert's write transaction. The ids then came from the part table's index; since the review the cache keeps them itself, see below.
- `history.page` and `history.scan` spans in the busy log say `N not cached` when the full cache refused parts, to judge the five-minute limit on real use.
- Decided against copying file and tool parts before `experimental.chat.messages.transform`. Copying itself is cheap: over the 26 of the 40 most recent hania-arch sessions with at least 50 such parts, a shallow copy took 0.02 to 0.08 ms per step and a full one 3 ms (median) to 13 ms. But `opencode-image-dim-cap-plugin` shrinks images inside the cached parts and keeps no copy of its own, so with copies it would shrink every oversized image again at each step.
- `message-v2-part-cache`, `history-read-bound`, `revert-compact` and `test/busy`: 46 pass.
- Review of `a3e6c8e865`, rejected for one point: asking the table which parts a removed message had misses a cached part whose row is already gone, and one stored between that query and the delete. The commit before this one lets the cache index its parts by message and forget the whole message, which needs neither the query nor a search. Both cases are tests, red before.
- `message-v2-part-cache` 16, `session` 18, `messages-pagination` 56 and `revert-compact` 18 pass.
- Second follow-up, on branch `part-cache-generation`, on `ee3e060486`: `9216332ed5`. A read that had its rows when a part was rewritten or removed put the old row back into the cache; within the same millisecond and at the same size it was then served for good. Each read now notes what is invalidated while it runs and leaves only that out of the cache. A single counter for all invalidations would have refused nearly every page while a turn streams. Six new tests, red before; `message-v2-part-cache` 22, `message-v2-hydration` 11 and `message-v2` 73 pass. Not reviewed, not landed.
- Not changed: the info cache of whole messages has the same window between a read and `forgetInfo`.
