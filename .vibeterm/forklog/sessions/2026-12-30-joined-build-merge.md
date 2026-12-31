# Stop, ESC and compaction joined with the background set, stop by name and the undo

## Identity

- Workday: 2026-12-30
- Session: `ses_d63614081ffe82fwaUbRl4Y8KI`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/nowaker/opencode`
- Integration branch: `next-build-0101` at `1ee2b793b9`
- Development branch(es): `stop-esc-background`, then `join-0102-final` on the coordinator's `join-0102` `4e18b5be3f`
- Upstream base: `v1.19.6`
- Source result commit(s): `783336cc8b` (`d0261a0005` into `44bac48f2e`), `c36b60a823` (`be91b1bf79` into that), `265e76cf4b` (`42e0e03535`), `5c4d100d0a` (`fad1da6a86`), `f413fa4df5` (`67453988ac`)
- Forklog commit: this file's introducing commit

## User requests

`ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2026-12-30:

> merge d0261a0005 into 44bac48f2e5ddf8276b8bac9fc1324910bad01c1 [...]. One merge commit, a branch of its own. When the undo is cleared [...], merge that in as well.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Work a person ended stays ended](../features/2026-12-23-ended-and-cut-turns.md) | holds for a stop by name too | tests below |

## What the first merge decided

`prompt.ts` had twelve conflicts, `revert.ts` and `run-state.ts` one each. The undo merged without one, and changes the same lines as on its own branch.

- Stop by name. The background set cancels one named run (`cancelRun`) and stored what it ended with a helper of its own. The Stop series stores marks at the Stop's own time, makes the next run wait for them, and tells the run's subagents that a person stopped them. Both now go through `beginCancel`, `markCanceled` and `endCancel`. `beginCancel` runs under the runner's lock, where the named run is known to be the current one. A run that is over by then is left alone.
- A prompt whose run has not begun stays when another run is stopped by name. The merge missed that for a prompt that waits behind an aborted run or a shell command: the runner canceled both. The review found it, `34a630c552` keeps the waiting one.
- What the next request reads. The background set moved that into `unreadHistory`, which also decides whether a message waits for a running call. The marks of ended turns (`withEndedSteps`, `withoutEnded`) went in there, so both ask the same. A step that is settled is still taken from the history without them, or the mark would be stored with it.
- What was read. The background set keeps what a summary holds apart (`summarizing`), the Stop series asks the last run of a session after it ended (`latestRun`). Each of the places that ask now looks at both.
- A note asked for by name. Its run ends without reading when the note was unqueued before it began, as for a prompt. Without that it found the aborted turn as the newest one and started it again.
- A run for a note waits for the marks of a Stop before it looks whether the note still needs an answer.
- Making an undo permanent reads only IDs, as the Stop series does under the write lock, and leaves out what the undo keeps.
- Both sides had taken `VIBETERM_MACHINE_NAME` out of the tests' environment; one of the two lines stayed.

## Looked at, and nothing to change

- A call that moved to the background keeps running after a Stop or ESC, and its end starts no turn. What says so is the call's own note (`leftByStop`), not a mark in the history, and the notice is an ordinary note: no rule about ended work leaves one out.
- A run that a program ended with an ordinary abort a moment before cannot be stopped by name: the session is free by then. One ended by an exact abort keeps its name until it is over, so it can.
- An undo right after a Stop can come before the marks are stored. They are written to the step as it is by then, or not at all once it is gone.

## Resubmission of a paused subagent

- `a1f95d4c2c`, which came with the background set, registers a subagent's waiter before its pause is stored. That was not enough: an accepted resubmission could stay unanswered. `42e0e03535` replaces it; its `waitForUnpause` is taken whole.

## The rest of the undo work

The coordinator's list named `afc3fc4217` first and then only `be91b1bf79`, so the candidate `9d54ab71f0` lacked 21 commits of `undo-on-background-0101`. `715bd2be49` merges them on the branch `undo-keeps-files`. One conflict, a comment beside `withoutContent` in `snapshot/index.ts`. Read for what merges without one:

- `revert.ts`. `be91b1bf79` took the publication lease before the write lock (`inTransaction`) and stores the revert with the notes that came in meanwhile (`updateRevert`). The undo work changes what is computed before that: which patches count as undone, and what is reported. Notes beside an undo have no patches, so `undonePatches` and `kept` don't meet.
- An empty snapshot. `revertMessages` keeps a snapshot only when it isn't empty, and the undo takes a new one when it is (`||`). Both read the failed one as none.
- `diffFull`. The bounded diffs rebuilt how a patch is made, the undo work marks files behind a link as binary before that. They kept their line counts, which the web app takes for a diff that is too large. `a63e7a5a7e` sets them to 0.

## The Stop change on the undo work

`4bb956b4e2` merges `31d0931676` on the branch `undo-and-stop`, without a conflict; the two touch no code file in common. Where they meet in time:

- An undo right after a Stop. `/undo` in the terminal stops a busy session first. A prompt, a /compact or a `!` command that had not begun does not run any more, so it works on no files that the undo puts back.
- A Stop during an undo or a redo ends neither: they are no run, and files half put back would be worse. What waits for them, such as a /compact, sees the Stop when they are done.
- A /compact made an open undo permanent before it read the session, and a Stop in that time left neither an undo nor a compaction. It does that last now, and not at all when a Stop came. Only the two tests show it. In a real terminal a /compact of a small session has begun after 20 ms, ends the undo as every /compact does, and is canceled by the ESC.
- An unpause, or any other start, while an undo is at work. The undo asks whether the session is busy before it puts files back, and not again when it stores itself. A run that began in between didn't see the undo and went on with the turn, whose prompt the undo then hid. It was so on `9d54ab71f0`, too. A run and a `!` command now wait for the undo, as a slash command does.

## Verification

- On nas at `c36b60a823`: typecheck of all packages clean. `prompt` 646 pass and 1 skipped (the undo's cases among them), `pause` 267, `runner` 37, `parked-child-resubmission` 244, `compaction` 91 and 1 skipped, `compaction-stop` 8, `compaction-stop-http` 2, `compaction-completion` 5, `summary-request` 44, `message-v2` 100, `revert-compact` 73, `history-read-bound` 5, `background-notice` 50, `async-snapshot` 9, `fork` 13, `live-events` 10, `processor-meridian` 58, `activity` 31, `background` 4, `shell-background` 36, `shell-ordinary` 5, `shell-survival` 28, `session-abort` 1, `httpapi-exact-abort` 7, `httpapi-experimental` 7, `httpapi-session` 88, `prompt-admission` 20, `workspace-routing` 19; 0 fail. TUI: the session routes, the keymap and the prompt's left-running line 778 pass.
- New cases: a stop by name whose marks are still being stored, or that ends a turn resting in a pause; a note after a person ended an automatic compaction, by ESC or by name, asked for or not; a note asked for by name and unqueued before its run. Without the shared cancel's beginning, without its marks, and without the names of the notes for the run, one or two of them fail each.
- Not installed yet, not tried in a real tab.

## Known faults of `de8c800ac8` (1.19.6-vt-2469)

Found by [`ses_d922831f2ffe4BWvYBNEomy1aK`](https://portal.vibeterm.m1pro.ts.nowaker.net/session/ses_d922831f2ffe4BWvYBNEomy1aK) in the trials of 2026-12-31. The coordinator decided the same day that the first one does not hold this version up.

- **New in it:** a Stop meant for a short `!` command or a `/compact` in a paused session drops the tool calls the pause kept and ends the paused turn. In Portal the same happens when the pause takes hold just before the Stop arrives. The cause is `b90f2a8ca8`: since then a person's Stop that finds nothing running ends the turn that rests in the pause. `14e0bfb7b7` and `42e0e03535` keep the calls. Repaired by [a Stop beside a paused turn](../features/2026-12-31-stop-beside-paused-turn.md).
- **Older, the same in `14e0bfb7b7` and `42e0e03535`:** an ESC before the turn or the `!` command shows as running is lost. After `/unpause` that was about 0.5 s on a quiet Mac and up to about 2.5 s with subagents or under load. Repaired by [an ESC while a turn is still on its way](../features/2026-12-30-early-stop.md), which does not cover `/compact` yet.
- **Older as well:** `ctrl+x m` right after the start types an "m", for about 2.5 s on a Mac and 4 to 7 s on a loaded Linux machine. Repaired on the branch `leader-key-while-loading`.
