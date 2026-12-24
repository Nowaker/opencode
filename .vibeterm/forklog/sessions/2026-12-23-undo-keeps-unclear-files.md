# Undo finds files under any spelling and keeps what it cannot place

## Identity

- Workday: 2026-12-23
- Session: `ses_d6592fd18ffelC1AL9Kxpn221f`
- Agent/platform: `anthropic/claude-opus-5-6` / macOS
- Repository: `vibeterm/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `undo-symlinked-paths`, `undo-hidden-files`
- Upstream base: `f5019b302d`
- Source result commit(s): `e44fcbc0ae`, `943c64ae7f`, `dc3a2cc9de`, `24169c9510`, `6c5e40a399`, `083ea97de1`, `12652186af`, `288022d5bd`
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
- Not seen: the message in a real terminal, and what Portal shows. Not run on Windows.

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
- Required trailer: `AI-Session-ID: ses_d6592fd18ffelC1AL9Kxpn221f`

## Unknowns and blocked verification

- Not run on Linux or Windows.
- The nested worktree case was tested through the snapshot service in both folders, not through the move command.
