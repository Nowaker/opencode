# The file finder scans when searched, not on every file change

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fff-on-demand`; its first commit comes from `lazy-file-finder` (`c43f074b12`)
- First local commit: `45c170ae05`
- Current local commit(s): `45c170ae05`, `41f825d4c2`, `e287f790a9`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `c618499abc` (upstream `v1`, `v1.19.6`)

## Original request

Relayed by the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), the cluster coordinator's words:

> Measure the idle CPU of one parked-candidate TUI and tell me where it goes (rendering? polling?), because 5-15% per idle tab x 30 is the bulk of mini's load.

## Goals

- An idle TUI spends no CPU on fff's file watcher or git-status refresh, however much other processes write into its repository.
- A search rescans first when the index is older than `indexMaxAge`, so results are at most 2 s plus the scan time old, or about 4 s plus it when no search saw the last scan finish.

## Non-goals

- The agent's glob and grep tools: they call ripgrep directly. Only `/find/file`, `/api/fs/find` and `debug file` use this index.
- The separate Parcel watcher (`packages/core/src/filesystem/watcher.ts`), which feeds file events.

## Rationale and constraints

- fff's watcher re-walked the tree and recomputed git status after every change. In opencode-tools, with 15k tracked files and hundreds of agent worktrees, `fff-git-status` was 2253 of 2861 busy samples of an idle TUI.
- `indexMaxAge` is 2 s after the last scan finished, so one rescan serves a burst of completion keystrokes. On 15k files a rescan answers in about 50 ms and uses about 1 s of CPU over the next 2 s.
- A running scan is never restarted. fff's wait gives up after 5 s, and restarting then would keep a slow tree from ever being indexed. That search returns what the unfinished index holds, usually nothing, and logs a warning.
- A scan that finished with nobody waiting is dated by its start. Otherwise the next search, even an hour later, took the old index as fresh. The exception is a scan that outlasted the 5 s wait: the next search uses its index at any age, because rescanning would only time out again and such a tree would never return results.
- Rejected: `scanFiles()`. In fff 0.10.5 it defers the rescan while the previous scan's post-scan pass runs, without reporting it as scanning, so a wait on it returned the stale index. `reindex()` marks the new index as scanning at once.
- No config key: nothing needed the watcher, and `OPENCODE_DISABLE_FFF` still switches to ripgrep.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `45c170ae05` | 2026-12-18 | The finder is created on a location's first search | `acquire` in `fffLayer`, `packages/core/src/filesystem/search.ts` |
| `41f825d4c2` | 2026-12-22 | `disableWatch`, and a rescan on demand | `indexMaxAge` and `search` in `fffLayer`; `reindex` on `Fff.Picker` in `fff.bun.ts` and `fff.node.ts`; `packages/core/test/filesystem/fff-lifecycle.test.ts` |
| `e287f790a9` | 2026-12-23 | The index of a scan that outlasted its wait is used once | `startedAt` in `fffLayer` |

## Verification

- Idle CPU on mini, a scratch source run in opencode-tools after one `@op` search, 60 s of `top`, before and after alternating at load 48-103, % of one core: before 10.2, 10.4, 5.3; after 2.6, 3.2, 5.7. `sample 5` showed no busy fff or notify samples after. Measured on `7db39e54f2`, before the review rounds changed when a rescan starts, and together with [location services started once](./2026-12-22-location-services-once.md).
- `fff-lifecycle.test.ts`: a file created after the last scan is found once the index is over age; four concurrent finds on a slow scan cause one rescan; a scan that finished after its search was aborted is followed by a rescan; a scan that outlasted its wait is not started over. Each failed before its fix.
- Not measured in installed tabs yet.

## Timeline

- 2026-12-18 `ses_d73dd4635ffeP8C9HgevRTGmcj` - creation on first search, committed on `lazy-file-finder` and not landed. Evidence: `c43f074b12`.
- 2026-12-22 [`ses_d63614081ffe82fwaUbRl4Y8KI`](../sessions/2026-12-22-file-finder-on-demand.md) - carried forward, watcher replaced by rescans on demand, three review rounds.

## Current maintenance notes

- On an fff bump, check that `reindex()` still reports `isScanning()` at once and that `waitForScan()` still defaults to 5 s.
- Not offered upstream; `v1` still starts the watcher.
