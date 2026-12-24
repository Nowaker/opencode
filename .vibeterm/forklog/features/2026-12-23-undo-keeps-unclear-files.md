# Undo finds files under any spelling and keeps what it cannot place

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `undo-symlinked-paths`, `undo-hidden-files`
- First local commit: `e44fcbc0ae`
- Current local commit(s): `e44fcbc0ae`, `943c64ae7f`, `dc3a2cc9de`, `24169c9510`, `6c5e40a399`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: TBD

## Original request

From the cluster coordinator `ses_db3847fb5ffejnoEK26vSvBe4c`: undo has to work on sessions copied between machines. The fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) set the rule after a review of the first commit:

> General rule for every unclear case: undo keeps the file and reports it. It never deletes because something could not be read.

## Goals

- A file listed through a symlink to the worktree is undone like any other, and one file under two spellings takes its earliest version.
- Undo deletes only a file that a readable snapshot does not have.
- Every file that undo leaves alone is reported with the true reason.

## Non-goals

- No stored patch is rewritten.
- Redo and the shown diff are unchanged: they work on whole snapshots, not on stored paths.

## Rationale and constraints

- Only the way into the worktree is resolved. A link inside the worktree is a tracked file, and resolving a folder that a session replaced with a link would point undo at another file.
- macOS `/home` and `/net` are not looked up, because the automounter can hang there.
- `git checkout` removes the current file before it reads the earlier content, so the content is checked first.
- git gets names with `--literal-pathspecs`, `-z` and `core.precomposeunicode=false`.
- The earlier `.gitignore` files are restored before anything is deleted. What they ignore is kept.
- When a path was a folder in the snapshot, the file there now counts as created.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `e44fcbc0ae` | 2026-12-23 | Other spellings of the worktree, quoted names, folders that became links | `Snapshot.revert` |
| `943c64ae7f` | 2026-12-23 | Decide for all files before changing any; keep and report unclear ones | `revertFiles` in `packages/opencode/src/snapshot/revert.ts`; `reportKept` in `packages/opencode/src/session/revert.ts` |
| `dc3a2cc9de` | 2026-12-23 | Stop without a way back; keep files below a `.gitignore` that was not restored; report a failed restore; backslash names | `unruled` and `fingerprint` in `revertFiles`; `NoUndoSnapshot` in `packages/opencode/src/session/revert.ts` |
| `24169c9510` | 2026-12-23 | Keep a file that one step hid and a later one showed again | `earlier` in `revertFiles` |
| `6c5e40a399` | 2026-12-23 | Look created files up in the snapshot from the start of the first reverted step | `first` in `SessionRevert.revert` and `revertFiles` |

## Verification

See the [session record](../sessions/2026-12-23-undo-keeps-unclear-files.md).

## Known limits

Undo can still delete a file the session did not make:

- A file hidden before the undone steps by something other than `.gitignore`, such as `.env` in `.git/info/exclude`, when an undone step removes that rule. No snapshot has it.
- A file over 2 MiB is not in snapshots. If it was there before the session and later shrinks below the limit, it looks created.
- A file the person makes between steps, hides by hand, and a later step shows again, if the session had changed `.gitignore` before the file was made and not since.

Undo can keep a file the session made, and says so:

- Created files, when the snapshot from before the first undone step is gone. That is the case for steps older than the 7-day cleanup.
- A file that was there at the start, was removed between steps (by a person or a branch switch) and was then made again by the session. The reported reason, that the session did not create it, is wrong there.

Other:

- Patches stored before `dc3a2cc9de` still have `/` for a backslash in a name.
- Between the last check of a folder and the deletion, another process can still swap that folder for a link.
- Not run on Windows.

## Timeline

- 2026-12-23 [`ses_d6592fd18ffelC1AL9Kxpn221f`](../sessions/2026-12-23-undo-keeps-unclear-files.md) - introduced.

## Current maintenance notes

- On an upstream bump, compare upstream's `revert` in `packages/opencode/src/snapshot/index.ts` with `revertFiles`. Take over its fixes, not its loop.
- The letter-case test needs a temp directory that takes `a` and `A` for one file. It prints why when it is skipped.
