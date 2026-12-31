# Undo finds files under any spelling and keeps what it cannot place

## Identity

- Workday: 2026-12-23
- Session: `ses_d6592fd18ffelC1AL9Kxpn221f`
- Agent/platform: `anthropic/claude-opus-5-6` / macOS
- Repository: `vibeterm/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `undo-symlinked-paths`, `undo-hidden-files`, `undo-recover-followups`, `undo-leftovers`, `undo-recover-followups-2`, `undo-folder-becomes-link`
- Upstream base: `f5019b302d`
- Source result commit(s): `e44fcbc0ae`, `943c64ae7f`, `dc3a2cc9de`, `24169c9510`, `6c5e40a399`, `083ea97de1`, `12652186af`, `288022d5bd`, `f8d61ccbe7`, `4dcdd42013`, `754604138a`, `43f71109be`, `4101079324`, `116518e338`, `90a6e2000c`, `9c02d58fbc`, `99a031910e`, `2fbab33c2f`, `89cc180807`, `f8995f5a71`, `0f08c8d80d`, `9f03bb5de7`
- Forklog commit: this file's introducing commit

## User requests

From the fork coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu`, after the review of `e44fcbc0ae`:

> General rule for every unclear case: undo keeps the file and reports it. It never deletes because something could not be read.

## Goals

- Undo works on sessions copied between machines, whatever spelling their paths have.
- Undo never deletes or resets a file it cannot place.

## Constraints and non-goals

- No push to `dev-nowaker` and no install from this session.
- Undo is tested on real sessions only as scratch copies.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `vibeterm/opencode` | `undo-symlinked-paths` | `a62f27a5bc` | `943c64ae7f` | two commits |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Undo keeps what it cannot place](../features/2026-12-23-undo-keeps-unclear-files.md) | introduced | tests and real sessions below |

## Verification

- `bun typecheck` in `packages/opencode`: clean on m4max and mini.
- Each guard in `revertFiles` was switched off in turn; at least one test failed every time.
- `snapshot.test.ts` on m4max: 92 pass, 1 skip, 0 fail. On mini: 90 pass, 1 skip, 2 fail, both 5 s timeouts.
  - "an interrupted cleanup removes the partial pack" timed out on mini in 4 of 4 runs without this change (`dev-nowaker` `3889a089f2`) and in 4 of 4 with it.
  - "two processes snapshotting the same worktree at once" timed out on m4max in 1 of 6 runs without this change (`a62f27a5bc`). On mini it passed 4 of 4 runs with and without the change when run with only the other test.
- `gitlinks.test.ts` 4 pass and `revert-compact.test.ts` 17 pass on mini.
- The letter-case and Unicode tests ran on m4max and mini, whose temp folders take two letter cases for one file.
- Undo through a real `opencode serve` from this branch, on scratch copies of real sessions, files right of all files in the undo:

| Machine | Session | Installed build | `943c64ae7f` |
|---|---|---|---|
| m2pro | `ses_d60568af1ffegVpDmHUcSnkpRb` | 171 of 199 | 199 of 199 |
| m2pro | `ses_d60554204ffePY4kJc6A9esVsj` | 259 of 285 | 285 of 285 |
| m2pro | `ses_d5fd8ebe7ffeMTfpBxZXKtEHTY` | 162 of 162 | 162 of 162 |
| mini | `ses_d70fb513bffeqXIsRGELYGzlR6` | 41 of 43 | 43 of 43 |
| mini | `ses_d70964a8bffeAZnghx36pdAlr9` | 3 of 3 | 3 of 3 |
| mini | `ses_d71a11429ffeHFiYw96frIC3lk` | not run | 17 of 17 |
| mini | `ses_d62dc5dbcffe4NT1yWubfKxJjy` | 191 of 191 | 191 of 191 |
| mini | `ses_d5c9230c6ffex3nvkIMjBWedmH` | 111 of 111 | 434 of 434 (the session had grown) |

Checks of `083ea97de1` on m4max, 2026-12-24:

- `bun typecheck` in `packages/opencode`: clean.
- `revert-compact.test.ts`: 48 pass. The undo and backslash cases of `snapshot.test.ts`: 50 pass.
- Case table: 410 runs, no file lost. See the [feature record](../features/2026-12-23-undo-keeps-unclear-files.md#case-table).
- Each of the 20 new guards was switched off in turn; at least one test failed every time.
- The change-time test failed once in a full run. Stored times are whole milliseconds and change times are finer, so a file changed in the same millisecond counted as newer. 400 files made right before a prompt were up to 0.67 ms "newer", about 40% of them. The same millisecond now counts as older, and a test with fixed times covers it.
- Lookup of 300 files over the 12,300 steps of `ses_db3847fb5ffejnoEK26vSvBe4c`: 3.3 s, read-only on the real snapshot store.
- Not run through a running opencode.

Checks of `12652186af`, 2026-12-24:

- `bun typecheck` in `packages/opencode`: clean on m4max.
- `revert-compact.test.ts`: 57 pass. The undo and backslash cases of `snapshot.test.ts`: 63 pass. The same on mini.
- The nested repository and submodule tests failed on `4108dcb3a3` first.
- Case table on mini: two series of 410 runs, with and without renewed change times, no file lost.
- Each guard of both rounds was switched off in turn. Two in the folder rule turned out to be redundant and were removed; for every other one at least one test failed.
- Lookup times on synthetic snapshots, `4108dcb3a3` against this commit:

| Files that look created | Older steps | Before | After |
|---|---|---|---|
| 300 | 12,000 | 6.0 s | 1.2 s |
| 3,000 | 12,000 | 45 s | 2.1 s |
| 3,000, each in its own folder | 12,000 | 52 s | 2.2 s |
| 6,000, in a folder an older step deleted | 11 | 24 s | 1.3 s |

- Not run through a running opencode.

Checks of `288022d5bd`, 2026-12-24:

- `bun typecheck` in `packages/opencode`: clean on m4max.
- On mini: all of `test/snapshot`, `revert-compact.test.ts`, the message history, help and `recover` tests. 145 pass, 1 skip and 60 pass for the first two, all pass for the others.
- Case table on mini: two series of 410 runs, no file lost.
- Each of the 27 new guards was switched off in turn; at least one test failed every time. The one against overwriting a file that appears at the last moment had no test at first; it has one now, added after this commit.
- Through a running opencode from this branch on m4max, on scratch copies of real sessions: undo, `git gc --prune=now` in the snapshot store, then `opencode recover` in a second process.

| Session | Files right after undo | Removed by undo | Back byte for byte |
|---|---|---|---|
| `ses_daa2d4805ffeSBZ2bTcdfWnVvm` | 221 of 221 | 46 | 46 |
| `ses_d60568af1ffegVpDmHUcSnkpRb` | 199 of 199 | 28 | 28 |

- 3,000 files of 4 kB: 0.6 s to save, 0.9 s to bring back.
- Why not a ref on the snapshot: a scratch project with `git add` and `git gc --prune=now` left the protected snapshot's file unreadable.
- Not run on Windows.

Checks of the installed `1.19.6-vt-1330-f5019b302d` (`f9aafa4ddb`), 2026-12-24, in a real terminal with scratch data and a stand-in for the model:

- m4max and hania-arch: one turn brought in a file with mode 600 (moved on m4max, copied on hania-arch), a text file and an executable. `/undo-files` removed all three. After the next prompt and `git gc --prune=now` in the snapshot store, `opencode recover` brought them back identical, with their modes. A taken place was not overwritten.
- The notice was complete in two lines and stayed 9.9 s.

Checks of `754604138a` on mini, 2026-12-24:

- `bun typecheck` in `packages/opencode`: clean.
- `revert-compact.test.ts` 65 pass, `removed.test.ts` 15 pass, the undo, restore and backslash cases of `snapshot.test.ts` 72 pass and 1 skip, `recover.test.ts` and the help snapshots pass.
- `snapshot.test.ts`, `gitlinks.test.ts` and `track-cohorts.test.ts` whole, on `4dcdd42013`: 138 pass, 1 skip, 1 fail. The failure is "an interrupted cleanup removes the partial pack", the 5 s timeout known on mini.
- Case table: two series of 410 runs, no file lost.
- Each of 31 guards was switched off in turn. Two had no test at first and have one now. `--reset` in `read-tree` only saves time, so no test fails without it. For every other one at least one test failed.
- Through a running opencode from this branch, on scratch copies of real sessions: undo, an edit by hand, redo, a second undo, `git gc --prune=now` in the snapshot store, then `opencode recover` in a second process.

| Session | Right after undo | As before after redo | Right after the second undo | Edit saved | Removed files back |
|---|---|---|---|---|---|
| `ses_d70fb513bffeqXIsRGELYGzlR6` | 43 of 43 | 43 of 43 | 43 of 43 | yes | 2 of 2 |
| `ses_d62dc5dbcffe4NT1yWubfKxJjy` | 191 of 191 | 191 of 191 | 191 of 191 | yes | 40 of 40 |

Checks of `43f71109be` to `0f08c8d80d` on the NAS (Linux), 2026-12-29:

- `bun run typecheck` in `packages/opencode`: clean.
- The new tests of each of the first five commits failed without its change.
- Whole files: `revert-compact.test.ts` 74 pass, `snapshot.test.ts` 133 pass, 3 skip and 1 fail, `removed.test.ts` 14 pass and 1 fail, `gitlinks`, `track-cohorts`, `async-snapshot`, `snapshot-tool-race`, `recover`, the help snapshots, `httpapi-session` and the TUI's two revert tests all pass.
  - The failure in `snapshot.test.ts` is the test that `c201357864` fixes, which is not in this base.
  - The one in `removed.test.ts` expected `readdir` to sort. It is fixed on this branch.
- Through a running opencode with scratch data and a stand-in for the model: undo, a change by hand, redo.

| Case | Installed `1.19.6-vt-1569-f5019b302d` | This branch |
|---|---|---|
| Edit to a part that a git filter drops | overwritten, no copy, no message | saved, named in the message |
| Content of the undone version gone from the store | the file is deleted, no message | the file stays, redo says so |
| Session in a subfolder, another folder edited meanwhile | the other folder is set back, with a copy | untouched |
| `opencode recover --delete` | not there | deletes by id, `--project` leaves one under a minute old |

Checks of `9f03bb5de7` on desktop (Linux), 2026-12-29:

- The new test failed without the change: the snapshot with the link and the one of the next step were both empty.
- `bun run typecheck` in `packages/opencode`: clean.
- `snapshot.test.ts` 134 pass, 3 skip and 1 fail, the test that `c201357864` fixes. `removed`, `gitlinks`, `track-cohorts`, `revert-compact`, `async-snapshot`, `snapshot-tool-race` and `recover` all pass.
- Through a running opencode with scratch data: a session changed a file, then the folder was replaced by a link by hand. Undo was refused before and now keeps the link and says so.
- Not run on Windows, where a junction may behave differently.

Checks of `c5cf0542d5` to `0eea7b6a90` on desktop (Linux), 2026-12-29:

- `bun run typecheck` in `packages/opencode`: clean for each commit.
- The new tests failed without the changes.
- `test/snapshot`, `revert-compact`, `async-snapshot`, `snapshot-tool-race` and `snapshot-preflight`: 254 pass, 3 skip and 1 fail, the test that `c201357864` fixes. With that commit's change it passes. `recover.test.ts` passes.
- Through a running opencode with scratch data and a stand-in for the model:

| Case | `ece9e57970` | `0eea7b6a90` |
|---|---|---|
| Session moved to a subfolder between undo and redo | the undone files outside it stay undone, no message | they come back; one edited since stays and is named |
| Redo of one of two prompts while git fails | names the file only | also says that a redo of all tries again |
| Content of one file gone from the store, another name has a line break | the file is deleted | the file stays, redo says so |
| Undone step dropped the `.env` rule and replaced a link by a folder | the undo diff shows the content of `.env` | it does not |

Check of `a96227fc0d` on desktop (Linux), 2026-12-29: its test failed without the change, `bun run typecheck` in `packages/opencode` is clean, `test/snapshot` has 165 pass and 3 skip. Through a running opencode, the session diff no longer shows the old content of a `.env` in a folder that a link replaced; the version before did.

The commits of 2026-12-29 were then moved onto `e90ef71304`, which has the background calls and the moved commands. The checks above ran on their earlier versions.

## Build and install

- Build command: not run
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `e44fcbc0ae` - other spellings of the worktree, quoted names, folders that became links
- `943c64ae7f` - decide for all files first; keep and report unclear ones
- `083ea97de1` - look created files up in all earlier snapshots, the git index and the change time
- `12652186af` - keep the files of a former nested repository; own change time; faster lookup
- `288022d5bd` - save what undo removes, and `opencode recover`
- `f8d61ccbe7` - expiry in two steps
- `4dcdd42013` - save what redo and undo overwrite
- `754604138a` - limit and show the space of the copies
- `43f71109be` - Redo saves an edit that git's filters leave out
- `4101079324` - A redo that does not finish says so and stays open; a file whose earlier content is gone stays
- `116518e338` - Redo stays inside the session's folder
- `90a6e2000c` - Redo compares with the undone part only
- `9c02d58fbc` - `opencode recover --delete`
- `99a031910e` - A failed undo snapshot no longer blocks the next undo
- `2fbab33c2f` - Keep a link that somebody put in place of a folder
- `89cc180807` - Say when a file is still missing or became a folder
- `f8995f5a71` - Leave the content of ignored files out of the undo diff
- `0f08c8d80d` - Keep a file that was once too large for a snapshot
- `9f03bb5de7` - A link in place of a folder no longer stops the snapshots
- `c5cf0542d5` - A line break in one name no longer turns off the check for missing content
- `21167998dd` - A redo of one of several prompts says when git put no file back
- `340c2441f6` - Redo brings back files outside the session's present folder
- `7c1c3aca6c` - The undo diff leaks no ignored content through links or colours
- `e5916a6f69` - `recover --delete --project` leaves an undo that has not finished
- `0eea7b6a90` - A saved undo goes by its folder, not by the id in its record
- `a96227fc0d` - The session diff shows no content of files behind a link
- Required trailer: `AI-Session-ID: ses_d6592fd18ffelC1AL9Kxpn221f`

## Unknowns and blocked verification

- Not run on Windows, nor on a disk that is really full.
- The nested worktree case was tested through the snapshot service in both folders, not through the move command.
