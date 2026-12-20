# Queued snapshot tracks share a capture while other sessions' writers run

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `snapshot-share-writers`
- First local commit: `3ddb533070`
- Current local commit(s): `3ddb533070`
- Upstream base when introduced: `006d837c50` (`v1.19.5`); review branch `cache-research-review` on `4de96e43f5` (after the `v1.19.6` integration `671b0c5de8`)
- Last checked against upstream: `v1.19.6` (`671b0c5de8`)
- Upstream: none. It changes the fork's own track sharing ([Send the model request while file snapshots run](./2026-11-01-async-snapshots.md), `5bb04a7ecf`).

## Original request

Damian, relayed by the fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv):

> you can ask the said oc & omo fork coordinator if maybe there's room for an optional caching engine to be used by opencode to make it faster overall.

The coordinator's decision on the sharing rule, 2026-12-19:

> decision on (c) snapshot coalescing: option 2, share across writers. Your analysis holds: revert can't restore less than it can today, and the queue goes away. Build it test-first in cohort.ts, with these guards:
> 1. Strictly after: a request is answered only by a scan that STARTS after the request was made. Never reuse a scan already running when the request arrived, because it could miss the requesting session's own changes from its previous step. Test: a scan in flight when the request arrives is not reused, and the request waits for the next one.
> 2. The existing restore-ordering and interrupted-writer tests stay unchanged and green.
> 3. Add a test that a session's own edits made before its request are in the snapshot it receives, even while another session's writer is active.
> 4. Put the reasoning (what revert can and can't restore, unchanged from today) in a short comment on the sharing rule and in the forklog entry.

And on the code it made dead:

> if `snapshotWriters.active` and `unsafe` are only read by shell-snapshot-writer.test.ts after (c), remove them and that test's assertions on them in the same landing as (c).

## Goals

- A step's snapshot request joins any queued track cohort of the same store and directory whose capture has not started, whether or not another session's writer is running.
- A request is never answered by a capture that started before it.
- What revert can restore stays as it was.

## Non-goals

- A writer that starts during a shared capture still makes every member capture again on its own; a single shared recapture is not built (decide from the post-rollout measurement).
- Cross-process sharing: the queue stays process-local.

## Rationale and constraints

- Before: a queued track shared a capture only while no writer was active in the worktree. Writers are write/edit/apply_patch, a whole bash command (`tool/shell.ts`), every plugin tool run (`tool/registry.ts`) and a user's `!` shell, and an interrupted write/edit/apply_patch/revert set `unsafe` for the rest of the process. In a process running dozens of sessions in one worktree some writer was nearly always active, so nothing was shared and every step queued behind every other scan. On m4max over 40 h (2026-12-17 to 2026-12-19) 38,579 of 42,467 tracks added no files and took 211,881 s, 153,715 s of it queued; one `serve` process with 43 sessions in `opencode-tools` waited 111,382 s, a median of 9.5 s per step. A no-op scan of that worktree takes about 100 ms of git ([cache research](../sessions/2026-12-19-cache-research.md)).
- Revert is unchanged. It restores each file of the reverted steps from that step's starting tree (`snapshot/index.ts` `revert`), and that tree is still scanned after the request and before the step's own tools run, so the step's own changes are always revertible and changes other sessions finished before the scan stay in place.
- What revert cannot restore is also unchanged: a file another session's bash command or plugin tool was rewriting during the scan can be recorded mid-write. That was already true when each track scanned alone, since that scan ran beside the same writers. Now several sessions may share that one tree; each later scan was exposed the same way, so the chance of it does not rise.
- With that rule nothing reads whether a writer is running or was interrupted, so `snapshotWriters` keeps only the generation each writer start bumps, and `unsafeOnInterrupt` is gone from write/edit/apply_patch/revert.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `3ddb533070` | 2026-12-19 | Join any cohort whose capture has not started; recapture only when a writer started during the capture | `makeSnapshotStore().track`, `start` in `packages/opencode/src/snapshot/cohort.ts` (comment on the sharing rule) |
| `3ddb533070` | 2026-12-19 | Writer registry keeps only the start generation; `unsafeOnInterrupt` removed | `snapshotWriters` in `snapshot/writers.ts`; `writeLocked` in `snapshot/index.ts`; `tool/write.ts`, `tool/edit.ts`, `tool/apply_patch.ts` |
| `3ddb533070` | 2026-12-19 | Tests | `test/snapshot/track-cohorts.test.ts` (`tracks queued while another session's writer runs share one capture that has each session's earlier edits`, `a track requested while another session's writer runs never takes a capture already in flight`); `test/tool/shell-snapshot-writer.test.ts` asserts the generation only |

## Verification

All on mini through its heavy-run queue (no runs on m4max):

- Red, new tests on the old `src/snapshot` and tool files, on `81079bfde6`: `track-cohorts.test.ts` 6 pass, 1 fail (`tracks queued while another session's writer runs share one capture ...`). The in-flight test passes on the old code too: the old code never reused a running capture either; it guards the new rule.
- Green on `671b0c5de8` (`v1.19.6`): `track-cohorts`, `track-failure`, `snapshot`, `shell-snapshot-writer`, `revert-compact` tests: 96 pass, 0 fail (97 tests, 5 files). The restore-ordering, `a known write during a shared capture forces both tracks to recapture before a queued restore` and interrupted-track tests are unchanged.
- `bun typecheck` in `packages/opencode`: clean.

## Timeline

- 2026-12-19 [`ses_d70367787ffegwd9A0uYbb0tdu`](../sessions/2026-12-19-cache-research.md) - initial build, test-first, on review branch `cache-research-review` with the part-cache change.

## Current maintenance notes

- `cohort.ts` is fork-only; an upstream change to `snapshot/index.ts` `track`/`patch`/`revert` locking must keep each step's starting tree scanned after its request.
- If post-rollout logs show many recaptures (`snapshot op` lines with `cohort_size` > 1 followed by single-member captures), the next step is one shared recapture instead of one per member; that changes `a known write during a shared capture ...`.

### Upstream integration checklist

- Locate `snapshot/cohort.ts`, `snapshot/writers.ts` and the `snapshotWriters.hold` call sites in the new upstream tree.
- Classify the customization as preserved, conflicted, superseded, or removed.
- Run `test/snapshot/track-cohorts.test.ts`, `test/tool/shell-snapshot-writer.test.ts`, the snapshot and revert tests, and `bun typecheck` in `packages/opencode`.
- Build through `.vibeterm/build.sh` and verify the installed binary.
- Link a new timeline row to the current session record.
- Update `Last checked against upstream`.
