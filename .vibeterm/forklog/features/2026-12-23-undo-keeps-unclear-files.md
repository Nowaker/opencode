# Undo finds files under any spelling and keeps what it cannot place

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `undo-symlinked-paths`, `undo-hidden-files`, `undo-recover-followups`; for redo not stated (merge `9df089524d`, "redo keeps files")
- First local commit: `e44fcbc0ae`
- Current local commit(s): `e44fcbc0ae`, `943c64ae7f`, `dc3a2cc9de`, `24169c9510`, `6c5e40a399`, `083ea97de1`, `12652186af`, `288022d5bd`, `f8d61ccbe7`, `4dcdd42013`, `754604138a`, `43f71109be`, `4101079324`, `116518e338`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: TBD

## Original request

From the cluster coordinator `ses_db3847fb5ffejnoEK26vSvBe4c`: undo has to work on sessions copied between machines. The fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) set the rule after a review of the first commit:

> General rule for every unclear case: undo keeps the file and reports it. It never deletes because something could not be read.

## Goals

- A file listed through a symlink to the worktree is undone like any other, and one file under two spellings takes its earliest version.
- Undo deletes only a file that a readable snapshot does not have.
- Every file that undo leaves alone is reported with the true reason.
- A redo that does not finish says so and can be tried again, and it changes nothing outside the session's folder.

- Whatever undo or redo removes or overwrites can be brought back for 30 days, whether the guess was right or not.

## Non-goals

- No stored patch is rewritten.
- The shown diff is unchanged. Redo still writes back a whole snapshot rather than stored paths; what changed in it since is under [Redo](#redo).

## Rationale and constraints

- Only the way into the worktree is resolved. A link inside the worktree is a tracked file, and resolving a folder that a session replaced with a link would point undo at another file.
- macOS `/home` and `/net` are not looked up, because the automounter can hang there.
- `git checkout` removes the current file before it reads the earlier content, so the content is checked first.
- git gets names with `--literal-pathspecs`, `-z` and `core.precomposeunicode=false`.
- The earlier `.gitignore` files are restored before anything is deleted. What they ignore is kept.
- When a path was a folder in the snapshot, the file there now counts as created.
- A file that looks created is looked up in every snapshot of the session from before that step, undone or not. If one has it, it stays.
  - Exception: an older step deleted it. That needs its start snapshot with the file, its end snapshot without it and its patch listing it. A patch alone lists changed files as well.
  - An older snapshot that is gone keeps a file only with a sign that ignore rules were hidden or changed: a `.gitignore` above the file that its snapshot lacks, or a change time of `.git/info/exclude` or `core.excludesFile` within or after the undone part. Otherwise no session older than the 7-day cleanup could undo a created file.
  - With such a sign, files that the project's own git index lists stay too. An index that cannot be read keeps all created files.
- A file stays when its own change time is not newer than the start of the undone part. Stored times are whole milliseconds, so the same millisecond counts as older.
  - Exception: a folder that was moved within the worktree, whose files keep their times. The step's snapshot lacks the new folder, and exactly one folder that is gone from disk had all the older files at the same paths with the same content, not all of them empty. Then the originals come back and the copies go.
  - If no snapshot had the folder of such an older file, its other files that look created stay too.
- A snapshot has a nested repository or a submodule only as a link. A link on a folder above the file, in the snapshot from before the undone part or in an older one, keeps the file. Links in later snapshots do not count, or a repository that the undone part cloned and cleaned up would always stay.
- A subagent command or a `!` command stores no snapshot. If one comes first in the undone part, the last older snapshot counts as part of it.
- A step that ran a tool without a snapshot, because snapshots were off or failed, counts as a snapshot that cannot be read. One that ran no tool counts for nothing.
- Four reviews each found another file that undo took for new. Undo cannot always know, so it saves what it removes.
  - The copies are not a ref on the snapshot from before the undo. The snapshot store leaves out content that the project's own git has (`objects/info/alternates`). After `git gc --prune=now` in the project, such a file was unreadable in a snapshot that a ref protected. A second copy in the store does not last either, because the store's own `git gc` drops what the project has.
  - Each undo has a folder of its own, `undo/<id>` in the data directory: numbered copies and `undo.json`. It does not go through git, so filters, line endings and `git gc` do not touch it, and expiry removes one folder.
  - Order: copy, flush, record, then remove. A file is removed only if its inode, size, mode and times are still the ones from before the copy.
  - Expiry runs with the snapshot cleanup, a minute after a project opens and every hour. The first run past the 30 days marks an undo, and one at least a day later drops it. Otherwise a clock that is far ahead for some hours would take every copy at once. File times do not help there, because they are all old for such a clock.
  - All copies together take at most 2 GiB, or a tenth of the free space (with what the copies take counted as free) when that is less. Undos of two real sessions with 43 and 191 files took 3 and 10 MB, so 2 GiB hold hundreds of them, and undo needs room itself to bring files back. At the limit undo and redo leave the file as it is. Older copies are never dropped early.
- Redo and a second undo write the whole snapshot from before the undo back. What the person edited since is saved first.
  - A file that is as in the snapshot of the first undone patch that lists it is undo's own work and not saved again. Since `43f71109be` that means its content is the stored one, or exactly what git writes for it. The blob id with git's filters alone was not enough: a filter that drops a part of the file, such as a notebook's output, hid an edit to that part, and redo overwrote it for good.
  - `read-tree --reset` keeps what the index knows of equal files, so they are not rewritten and keep their change time.
  - `opencode recover` leaves out what undo changed back unless asked with `--changed`, because that is what the undo was for.
- Portal cannot start such an undo: vibeterm-api refuses `/session/{id}/revert`, and Portal's own undo only changes messages. It has no handling for `tui.toast.show`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `e44fcbc0ae` | 2026-12-23 | Other spellings of the worktree, quoted names, folders that became links | `Snapshot.revert` |
| `943c64ae7f` | 2026-12-23 | Decide for all files before changing any; keep and report unclear ones | `revertFiles` in `packages/opencode/src/snapshot/revert.ts`; `reportKept` in `packages/opencode/src/session/revert.ts` |
| `dc3a2cc9de` | 2026-12-23 | Stop without a way back; keep files below a `.gitignore` that was not restored; report a failed restore; backslash names | `unruled` and `fingerprint` in `revertFiles`; `NoUndoSnapshot` in `packages/opencode/src/session/revert.ts` |
| `24169c9510` | 2026-12-23 | Keep a file that one step hid and a later one showed again | `earlier` in `revertFiles` |
| `6c5e40a399` | 2026-12-23 | Look created files up in the snapshot from the start of the first reverted step | `first` in `SessionRevert.revert` and `revertFiles` |
| `083ea97de1` | 2026-12-23 | Look created files up in all earlier snapshots, the git index and the change time | `older` and `Earlier` in `packages/opencode/src/snapshot/revert.ts`; `starts`, `steps`, `outside` and `since` in `SessionRevert.revert` |
| `12652186af` | 2026-12-24 | Keep the files of a former nested repository; own change time; lookups remembered per folder | `link` and `view` in `older`, and `movedFiles`, in `packages/opencode/src/snapshot/revert.ts` |
| `288022d5bd` | 2026-12-24 | Save every file before undo removes it; `opencode recover`; moved copies go after their originals are back | `packages/opencode/src/snapshot/removed.ts`; `save` and `removed` in `revertFiles`; `notice` in `SessionRevert.revert`; `packages/opencode/src/cli/cmd/recover.ts` |
| `f8d61ccbe7` | 2026-12-24 | A clock far ahead no longer drops every saved undo | `expireRemoved` in `packages/opencode/src/snapshot/removed.ts` |
| `4dcdd42013` | 2026-12-24 | Save what redo, a second undo and changing back overwrite; refuse records that name files outside the project | `restoreFiles` and `undoneVersions` in `packages/opencode/src/snapshot/revert.ts`; `report` in `packages/opencode/src/session/revert.ts` |
| `754604138a` | 2026-12-24 | Limit and show the space that the copies take | `copyLimit`, `spaceLimit` and `refused` in `packages/opencode/src/snapshot/removed.ts` |
| `43f71109be` | 2026-12-29 | Redo saves an edit that git's filters leave out of a file before it overwrites the file | `undoneVersions` and `asWritten` in `packages/opencode/src/snapshot/revert.ts` |
| `4101079324` | 2026-12-29 | A redo that does not finish names the files that are not back and leaves the undo open. When the snapshot itself is gone, it says so and brings back the messages. A file whose earlier content is gone from the store stays as it is; git deleted it before | `Unfinished`, `snapshotGone` and `missingContent` in `snapshot/revert.ts`; `unfinished` and `unrevert` in `packages/opencode/src/session/revert.ts` |
| `116518e338` | 2026-12-29 | Redo writes back only files below the session's folder. In a project that also had a session of the whole, a redo in a subfolder took the other folders back to an old state, edits of other people included | `different` in `restoreFiles` and in `packages/opencode/src/snapshot/index.ts` |

### Redo

- Redo writes back the snapshot from before the undo, but only the files below the session's folder that differ from it. What was edited since the undo is saved first, and `opencode recover` brings it back.
- When git fails or a file cannot be written, redo reports the files that are not back, and the undo stays open so that another redo can bring back the rest. Its state is stored again, so that a client that already shows the undo as gone puts it back.
- When no other try can help, because the snapshot is gone from the store, redo says that the files were not brought back and returns only the messages.
- A file whose earlier content the store no longer has is kept and reported, and does not keep the undo open.

## Verification

See the [session record](../sessions/2026-12-23-undo-keeps-unclear-files.md).

The three redo commits of 2026-12-29 state no test result. Their tests are in `revert-compact.test.ts` (an edit that filters leave out, a file that filters write differently, a redo that git refuses, one file that cannot be written, a snapshot that is gone, earlier content that is gone) and `snapshot.test.ts` ("restore in a subfolder leaves the rest of the project alone").

Test only:

- `f75e66ed9e` (2026-12-23): two recoveries into the same place at once keep both files (`removed.test.ts`).
- `c201357864` (2026-12-29): the test of a moved folder waits for the clock that stamps files instead of `Date.now()`. Linux stamps files up to one tick behind, and the test failed 21 of 75 times alone on a loaded machine. Undo itself only errs towards keeping such a file.

### Case table

A scratch test ran the combinations below on the code of `288022d5bd` (mini, 2026-12-24 07:19Z): 410 runs, and no file from before the undone part was lost. Each run renewed the files' change time first, so the change-time check could not hide a gap in the others. A second series of 410 runs without renewed times lost none either. `083ea97de1` and `12652186af` had the same result.

- Who hid the files: a step, a subagent command, a `!` command or the person. The person's change belongs to no prompt, so only the repair can be undone there.
- Who repaired: a step, or a subagent command for files from before the session when the repair or both are undone.
- Files: there before the session, or made by an older prompt that is not undone.
- Older snapshots: readable, or removed from the store.

The cells count the runs. "New file left" means undo also kept a file the undone prompt had made, and reported it.

| How the files were hidden | Older snapshots | Hiding prompt undone | Repairing prompt undone | Both undone | Cut inside the hiding step | Cut inside the repairing step |
|---|---|---|---|---|---|---|
| `.gitignore` edited | readable | 6 | 12 | 9 | 6 | 8 |
| `.gitignore` edited | gone | 6 | 12, new file left in 4 | 9, new file left in 6 | 6, new file left in 4 | 8 |
| `.gitignore` created | readable | 6 | 12 | 9 | 6 | 8 |
| `.gitignore` created | gone | 6 | 12, new file left in 4 | 9, new file left in 9 | 6, new file left in 6 | 8 |
| `.gitignore` edited, then deleted by the repair | readable | 6 | 12 | 9 | 6 | 8 |
| `.gitignore` edited, then deleted by the repair | gone | 6 | 12, new file left in 12 | 9, new file left in 9 | 6, new file left in 6 | 8, new file left in 8 |
| `.gitignore` of `*`, hiding itself | readable | 6 | 12, new file left in 8 | 9, new file left in 6 | 6, new file left in 6 | 8, new file left in 8 |
| `.gitignore` of `*`, hiding itself | gone | 6 | 12, new file left in 10 | 9, new file left in 8 | 6, new file left in 6 | 8, new file left in 8 |
| `.git/info/exclude` | readable | 6 | 12 | 9 | 6 | 8 |
| `.git/info/exclude` | gone | 6 | 12, new file left in 12 | 9, new file left in 8 | 6, new file left in 5 | 8, new file left in 8 |

## Known limits

Undo can take a file for new that the undone part did not make. It removes it, says so, and `opencode recover` brings it back within 30 days:

- A single file that was moved in with `mv` from outside the project, from an ignored folder or from a former nested repository. Its change time is new.
- A file that no snapshot of the session has, because it was hidden since before the session, such as `.env` in `.git/info/exclude`, when an undone step shows it again. It stays while its change time is old, or when the git index lists it.
- The same for a file that a `.gitignore` hid together with itself since before the session.
- A file in a nested repository that never had a commit, when the undone part removed its `.git` and every file in that folder was touched since. Such a repository leaves no link in a snapshot.
- The prompt that hid the files is no longer in the session, as in a fork without older messages or after "Revert messages". The first undo keeps the files. Another undo removes those that were touched since and that the git index does not list.
- A folder that no snapshot had, if it is an exact copy of the only matching folder that the undone part deleted. It looks like a moved one. The deleted folder comes back.
- A file over 2 MiB is not in snapshots. If it was there before the session and later shrinks below the limit, it looks created.
- A file the person makes between steps and hides before the next snapshot, when an undone step shows it again and the file was touched since.

What `opencode recover` does not bring back:

- What another process writes to a file between the last check and the removal, which follow each other directly, or later through a file it still has open.
- Extended attributes, access control lists, the owner, and that two names were one file (hard links).
- Files after 30 days, or on another machine: session sync does not copy the `undo` folder.
- Copies on a machine whose clock is more than 30 days ahead for longer than a day.

Undo can keep a file the session made, and says so:

- Created files, when the snapshot from before the first undone step is gone. That is the case for steps older than the 7-day cleanup.
- A file that was there at the start, was removed between steps (by a person or a branch switch) and was then made again by the session. The reported reason is misleading there.
- A folder moved in from outside the worktree, because undo could not bring it back.
- A folder moved within the worktree, when the old one exists again or its files were mixed with other older ones.
- Files that an undone prompt made in a folder where a nested repository had been before.
- Files that an undone prompt made, when older snapshots are gone and a `.gitignore` was hidden or git's exclude file changed since. What was hidden is then unknown.

Other:

- Patches stored before `dc3a2cc9de` still have `/` for a backslash in a name.
- Between the last check of a folder and the deletion, another process can still swap that folder for a link.
- Not run on Windows.

## Timeline

- 2026-12-23 [`ses_d6592fd18ffelC1AL9Kxpn221f`](../sessions/2026-12-23-undo-keeps-unclear-files.md) - introduced.
- 2026-12-29 [`ses_d6592fd18ffelC1AL9Kxpn221f`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d6592fd18ffelC1AL9Kxpn221f) - three redo fixes: `43f71109be`, `4101079324`, `116518e338`. The commits do not say how they were found.

## Current maintenance notes

- On an upstream bump, compare upstream's `revert` in `packages/opencode/src/snapshot/index.ts` with `revertFiles`. Take over its fixes, not its loop.
- The letter-case test needs a temp directory that takes `a` and `A` for one file. It prints why when it is skipped.
