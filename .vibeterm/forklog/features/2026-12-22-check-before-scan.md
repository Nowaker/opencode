# A step scans the worktree only when something changed

## Identity

- Status: in review, not landed
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/one-snapshot-per-step`
- First local commit: the `perf(snapshot): scan the worktree only when a step changed it` commit of that branch
- Upstream base when introduced: `eed6bb5421` (`dev-nowaker`)
- Upstream: none. It builds on the fork's own [background snapshots](./2026-11-01-async-snapshots.md).

## Original request

Damian, relayed by [`ses_d6467fdc0ffeY32nimoecUgT9m`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d6467fdc0ffeY32nimoecUgT9m):

> investigate how much a typical session when loaded would save in time if we were to take git snapshot less often, and we can have three different snapshots strategies, e.g. every turn only, every turn + mid-turn injection, etc.; every step but no earlier than every X minutes, etc.

The coordinator, on what to build:

> Build the version that asks git first and scans again if anything differs. The target is now: undo keeps exactly what it keeps today, partial and full turn.

## Goals

- Fewer worktree scans, with undo of a turn, undo from one step on, and the changed files unchanged.
- A failed scan affects only the step it belongs to.

## Non-goals

- No setting, and no snapshot strategy that takes fewer undo points.
- No sharing between sessions. `snapshot-share-writers` stays on hold: a session here only ever starts from its own previous tree.

## Rationale and constraints

- Before: three scans per step (start, end, patch). m4max, 2026-12-21 06:19Z to 2026-12-23 00:05Z (41.8 h), 386 sessions, 24,587 steps: 73,337 scans, 13.5 minutes of git an hour. Waiting per session of 20 or more steps, held tools plus the end of each turn: 1.1 s typical, 60 s where the slowest tenth starts. 19,513 of 25,947 steps ended with the tree they started with, and 23,598 of 23,802 next steps started with it.
- Now: `track(sessionID, known)` asks git whether the worktree still gives `known`, and scans only if not. The check and the scan it may lead to run under one hold of the store lock.
- The check is `ls-files --others` and then `diff-index <known>`. In that order a file another process stages between the two is reported by the second.
- It follows the scan's rules: the same ignore files, the same `core.excludesFile`, and the same size limit. A changed `info/exclude`, or an oversized file that shrank, leads to a scan. So does any doubt: no complete scan by this process yet, a failed git command, or a nested repository in the store (the listings hide what replaced one).
- What the check cannot see, the scan cannot either: a same-size change that leaves every time git records for the file as it was. Two things only a scan picks up: a changed `core.excludesFile` setting, and a tracked file that a global ignore file starts to ignore. Both leave a file in the tree or out of it one scan longer.
- A change between two steps belongs to the earlier step's patch. The patch scan used to find it, because it ran after the next step's start scan. Now the next step's start finds it and extends that patch. So undoing the turn covers it, and undoing from the later step on leaves it alone.
- A new prompt, a compaction, the end of a run (which every undo, unrevert and `!` command follows), a pause and a replayed tool call all make the next step scan without a known tree.
- Between the start check and the step's first write lies the model's answer, as before. A file another session changes in that window and this step then changes too is undone to the version before both. That window is not new.

## Changes

| Change | Stable seam |
|---|---|
| `track` takes a known tree; `patch` compares two stored trees | `Snapshot.Interface`, `unchanged` and `scanned` in `packages/opencode/src/snapshot/index.ts` |
| A step hands its end tree to the next one | `stepEnds`, `trackStart` and the `step-finish` handler in `packages/opencode/src/session/processor.ts` |
| A failed end scan no longer fails the next step's tools | the `step-finish` handler |
| Tests | `test/snapshot/known-tree.test.ts`, `test/session/step-snapshots.test.ts` |

## Verification

Tests and typecheck: not run yet, queued on hania-arch.

Cost of the check against a scan that finds no change, 40 rounds each of the same git commands in a throwaway store, m4max under load (2026-12-22):

| Worktree | Files | Check, median / p90 | Scan, median / p90 |
|---|---|---|---|
| `worldmodern` | 4,710 | 43 / 90 ms | 90 / 177 ms |
| `opencode-tools` | 15,686 | 72 / 94 ms | 137 / 168 ms |
| `dotfiles` | 1,140 | 36 / 61 ms | 73 / 136 ms |

Replay of the 41.8 h above with a check at half a scan (a model, not a measurement of the installed build; it reproduces about 70% of the measured tool wait): 10,703 scans and 44,498 checks instead of 73,337 scans, 8.9 instead of 13.5 minutes of git an hour, 0.3 instead of 1.1 s of waiting in a typical session and 17 instead of 60 s where the slowest tenth starts.

## Timeline

- 2026-12-22 `ses_d5fcdea79ffe3fLQrP3SoU6Qv8` - measurement, replay and initial build for review.

## Current maintenance notes

- `unchanged` must follow every listing, ignore and size rule of `add`. A new rule in one belongs in the other, with a case in `known-tree.test.ts`.
- `snapshot op` log lines with `result=unchanged` are checks that needed no scan.
