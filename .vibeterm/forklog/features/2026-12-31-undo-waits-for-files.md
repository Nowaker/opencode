# An undo waits for files that are still on another machine

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch: `undo-waits-for-files`, cut from `after-build-eight` at `de8c800ac8`
- Upstream: none, the entry it reads is Vibeterm's

## Release note

- An undo or a redo in a session whose files are still on another machine no longer does half the work. It changes nothing, says which machine has the files, has them fetched and works on the next try. Undoing messages only is always possible.

## Original request

Agreed with the forks coordinator (`ses_d63d4bd4cffe1wuhnRs1HsBQAu`) and the sync coordinator (`ses_d702ffa6fffe3UKPPYHReIhpw0`) on 2026-12-31, before Vibeterm may copy messages ahead of files while a laptop on Wi-Fi is in use:

> The files for this undo are still on NAME. Nothing was changed. They are being fetched now; try again in a moment.

## Rationale and constraints

- Measured with 1.19.6-vt-1797: with one snapshot missing, the undo put back the files it had a snapshot for, left the others and reverted all messages. With the snapshot from before an open undo missing, the redo brought the messages back without the files and dropped the undo. Neither named a machine.
- It refuses only when a snapshot is really missing and `metadata.vibeterm.filesWaiting` names a machine. An entry alone blocks nothing, so one that is out of date does no harm, and once the files are here the next try works without a restart.
- `filesWaiting` counts only when its `sessionId` is this session. A copy or a fork carries the entry of the session it came from.
- The store drops snapshots after 7 days, and an undo also reads those of the session's older steps. In a long session some are therefore missing on every machine. So the plugin that copies sessions is asked, through the hook `snapshot.fetch`, and can answer that no machine has these; the undo then goes on as it always did.
- The check comes before an undo stops background commands, because a refused undo must change nothing.
- Snapshots are looked up with all their folders, but not the content of files: a copy brings both in one pack.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| the commit that adds this file | 2026-12-31 | see the release note | `filesElsewhere`, `machinesWithFiles` and `stillElsewhere` in `packages/opencode/src/session/revert.ts`; `missingSnapshots` in `snapshot/revert.ts`, which `restoreFiles` uses too; `missing` in `snapshot/index.ts`; the hook `snapshot.fetch` in `packages/plugin/src/index.ts`; "when files of the session are still on another machine" in `revert-compact.test.ts` |

## Verification

- `revert-compact.test.ts`: 94 pass with the change. With only the new tests, 10 of them fail and the other 84 pass. The four that pass either way hold what must stay as it was: no machine named, an entry from another session, snapshots that are all here, and an undo of messages only.
- A running server from source on Linux, driven over HTTP, with a plugin that answers the hook (2026-12-31). With the first step's snapshot taken out of the store: 400, no file and no message changed, once with "being fetched now" and once with "cannot be reached now". With the snapshot back, the same request undid all three files without a restart. A redo without the snapshot from before the undo kept the undo open, and then brought all three files back. Messages only went through. Without an entry, and with one for which the plugin found no machine, the undo did what it did before.

## Current maintenance notes

- Without a plugin that answers `snapshot.fetch`, or when it takes longer than 10 seconds, the refusal names the machines of the entry and says to try again once the files have arrived.
- Vibeterm writes the entry and answers the hook. `sessionSync.filesWaitWhileInUse` stays off until every machine runs a build with this commit.
