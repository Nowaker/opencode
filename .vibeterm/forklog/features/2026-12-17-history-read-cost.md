# A history read fetches message and part JSON only for rows the caches lack

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `history-read-cost`, `part-cache-review`, `part-cache-idle`
- First local commit: `cf6e8e698a`
- Current local commit(s): `cf6e8e698a`, `085fa79008` (reviewed as `a5b7f34568`), `3cf06f1f4a`
- Upstream base when introduced: `006d837c50` (`v1.19.5`)
- Last checked against upstream: `006d837c50` (`v1.19.5`)
- Upstream: none. Fork-only: the projection it replaces is the fork's own ([Message shape normalization](./2026-05-23-message-shape-normalization.md)).

## Original request

Damian, relayed verbatim by coordinator [`ses_d797831efffeXjbIxgnRvQ39Nn`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d797831efffeXjbIxgnRvQ39Nn):

> something is getting stuck at something that these session simply spin and don't move at all. figure it out, fix the root cause

> let's make it our goal to KNOW what exactly keeps a process BUSY at any point in time.

## Goals

- A history page or a turn's history scan re-reads no message or part JSON that this process already decoded and that has not changed since (same `time_updated`).
- Revert cleanup, which prompt admission runs under the shared write lock, reads only the reverted message and the messages after it.
- A turn summary's reply query never evaluates JSON functions over the session's earlier history.

## Non-goals

- The first read of a history in a process still runs the SQL projection that strips `summary.diffs` bodies over every uncached row. Storing a projected column (and backfilling it) would remove that too; not done.
- A full-history read (`GET /session/:id/message` without `limit`, fork, export) of a session whose parts exceed the part cache's 32 MB still fetches most part JSON; it now runs one extra key statement per 50-message page for that.
- `GET /session/status` (`SessionPause.list`'s `json_extract` over the project's session metadata) and `plugin.event session.status` blocks seen in m4max's busy log are not changed.

## Rationale and constraints

- On m4max on 2026-12-18, `ses_db3847fb5ffejnoEK26vSvBe4c` had 16,001 messages and 698 MB of message JSON, 684 MB of it in 175 user rows carrying `summary.diffs` bodies. `projectedMessageColumns` re-parsed each of those rows with `json_each`/`json_remove`/`json_set` on every page, and native samples of the busy process showed SQLite's JSON functions.
- m4max's busy logs blamed `sqlite.query select json_each < history.page < GET /session/:ses/message · oh-my-openagent` for 2,255 s of event-loop blocks across all processes (321 s in that session's process), and `select part` under the same request for 1,588 s: OMO polls the newest 512 messages, which re-read 6.2 MB of part JSON each time.
- The info cache and part cache already held those rows keyed by `(id, time_updated)`; only the SQL in front of them ignored that. Reading keys first and JSON only for misses keeps the caches' existing staleness rules (every write from this process forgets its row).
- `octet_length(data)` reads a text value's size from the record header; `length(cast(data as blob))` loads the value, overflow pages included (118.8 ms against 7.7 ms for a full key scan of that session).
- The summary reply query (`json_extract(data, '$.parentID')` over the whole session) cost about 0.6 s per turn on that session's copy; bounding it by the prompt's `time_created` makes it an index range.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `cf6e8e698a` | 2026-12-17 | Key-first history reads: `keyColumns`/`partKeyColumns`, JSON fetched only for cache misses | `MessageV2.page`, `scanNewest`, `hydrate`; `createPartCache().cached` |
| `cf6e8e698a` | 2026-12-17 | Revert cleanup reads the reverted tail only | `SessionRevert.cleanup`, `newerThan` |
| `cf6e8e698a` | 2026-12-17 | Summary reply query bounded by the prompt's creation time | `SessionSummary.summarize` (`readUserDiffs().created`) |
| `cf6e8e698a` | 2026-12-17 | `SlowStatement.observe(observer, minimumMs)` | `packages/core/src/database/slow-statement.ts` |
| `a5b7f34568` | 2026-12-19 | Part cache evicts the part read longest ago; parts of an older page (`before`/`after` anchor, or a full scan past its first page) fill free room only and never evict, so a history larger than 32 MB walked in a loop keeps hitting its first 32 MB instead of missing every row. Staleness rules unchanged | `createPartCache` `touch` and `Admission` in `session/message-part-cache.ts`; `hydrate(..., admission)` in `MessageV2.page` and `scanNewest`; `test/session/message-v2-part-cache.test.ts` |
| `3cf06f1f4a` | 2026-12-22 | An older page evicts parts nobody has read for five minutes, so a cache full of idle sessions' parts no longer refuses every other session's older pages; a hit also needs the stored size to match; removed parts are forgotten after the removal commits | `evictIdle`, `hit`, `forgetWhere` and the `now` parameter in `createPartCache`; `forgetMessageParts`/`forgetSessionParts` in `message-v2.ts`; `removeSessions`, `removeMessage`, `removePart` in `session.ts` |
| `9216332ed5` | 2026-12-24 | A part invalidated while a read is in progress is not cached from that read | `Reading`, `begin`/`end`, `forgetSessions` (was `forgetWhere`) in `createPartCache`; `readParts` in `message-v2.ts` |
| branch `part-cache-carried` | 2026-12-30 | The commits from `98bc9325be` on, carried onto `9d54ab71f0`. `getUserText`, which came with `68ab7d90ce`, takes part too | `getUserText` in `message-v2.ts` |
| branch `history-without-parts` | 2027-01-02 | `GET /session/:id/message?parts=false` returns the usual message info and page cursors with empty parts arrays, without querying the part table. The default remains unchanged. | `MessagesQuery`, `SessionHttpApi.messages`, `MessageV2.page`, `hydrate` |

## Verification

- `bun test test/session/history-read-bound.test.ts` - unchanged `packages/opencode/src`: 0 pass, 4 fail (revert cleanup `Received: 60` page statements; the summary filter hit `malformed JSON` in earlier rows); with the fix: 4 pass.
- Real copy of `ses_db3847fb5ffejnoEK26vSvBe4c` (rows copied read-only from the mini's `opencode.db` into a scratch database): see the [session record](../sessions/2026-12-17-history-read-cost.md#measurements).
- `bun typecheck` in `packages/opencode` and `packages/core` - clean.
- Jan 2: the history-read and HTTP tests passed (14 tests). On an indexed, read-only copy of one 2,263-message session, traversing the same 19 HTTP pages returned 43,970,523 vs. 1,947,857 bytes (parts vs. no parts). First-process traversal: 688 vs. 224 ms; repeat: 434 vs. 54 ms. The metadata-only path issued zero part-table statements. The largest raw info field was `summary.diffs` (41,756,324 bytes in the copy); the existing projection strips those diff bodies from the HTTP response.

## Timeline

- 2026-12-17 [`ses_d783573cbffeOwpaBMyBIiu08i`](../sessions/2026-12-17-history-read-cost.md) - initial build; installed on the mini only.
- 2026-12-19 [`ses_d70367787ffegwd9A0uYbb0tdu`](../sessions/2026-12-19-cache-research.md) - scan-resistant part cache (`a5b7f34568`, review branch `part-cache-review`): on m4max one process re-read 19.7 GB of part JSON from a 33 MB history walked in a loop. Gates on mini: the two new scan tests fail on the old cache, the replay test passes on both; part-cache, hydration, history-read-bound and message-v2 tests 74 pass; `packages/opencode` and `packages/tui` typechecks clean.
- 2026-12-22 [`ses_d5e1871a6ffeFMW9nm2j0ecrSn`](../sessions/2026-12-19-cache-research.md#review-fix-2026-12-22) - review fix `3cf06f1f4a` on `part-cache-idle`: idle eviction for older pages, size check on hits, removed parts forgotten. Not landed.
- 2026-12-24 [`ses_d5e1871a6ffeFMW9nm2j0ecrSn`](../sessions/2026-12-19-cache-research.md#follow-ups-to-the-review-fix-2026-12-24) - follow-ups `98bc9325be`, `0749d3c8ea`, `11c3c4b66c` (accepted) and `9216332ed5` (not reviewed). Not landed.

## Current maintenance notes

- The regression test is `packages/opencode/test/session/history-read-bound.test.ts`; it counts statements through `SlowStatement.observe(..., 0)` and fails if a read starts selecting `data` (or the projection) for cached rows again.
- A new column on `message` or `part` that a reader needs must be added to `keyColumns`/`partKeyColumns` or read with the JSON.
- Event replay (`PartUpdated` in `core/src/session/projector.ts`) writes part rows without `MessageV2.forgetPart`; a replayed part leaves the cache only because its `time_updated` changed. A replayed write in the same millisecond as a cached read is served stale if it also keeps the size in bytes. The same holds for a direct database write that keeps `time_updated`, which opencode-tools' cost backfill, fork copy cost and pause replica discard do. Forgetting replayed parts after the projection commits would close it; not done.

### Upstream integration checklist

- Locate each stable seam in the new upstream tree.
- Classify the customization as preserved, conflicted, superseded, or removed.
- Reverse any deliberate uncommitted patch before merging, then reapply its canonical patch afterward.
- Run `history-read-bound.test.ts`, the message-v2, revert and summary tests, and `bun typecheck` in `packages/opencode` and `packages/core`.
- Build through `.vibeterm/build.sh` and verify the installed binary.
- Confirm protected services kept the same PID and start timestamp.
- Link a new timeline row to the current session record.
- Update `Last checked against upstream`.
