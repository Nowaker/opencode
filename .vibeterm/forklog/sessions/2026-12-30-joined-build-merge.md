# Stop, ESC and compaction joined with the background set, stop by name and the undo

## Identity

- Workday: 2026-12-30
- Session: `ses_d63614081ffe82fwaUbRl4Y8KI`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/nowaker/opencode`
- Integration branch: `next-build-0101` at `1ee2b793b9`
- Development branch(es): `stop-esc-background`
- Upstream base: `v1.19.6`
- Source result commit(s): `783336cc8b` (`d0261a0005` into `44bac48f2e`), `c36b60a823` (`be91b1bf79` into that)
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

- Stop by name. The background set cancels one named run (`cancelRun`) and stored what it ended with a helper of its own. The Stop series stores marks at the Stop's own time, makes the next run wait for them, and tells the run's subagents that a person stopped them. Both now go through `beginCancel`, `markCanceled` and `endCancel`. `beginCancel` runs under the runner's lock, where the named run is known to be the current one. A run that is over by then is left alone, and prompts whose run has not begun stay.
- What the next request reads. The background set moved that into `unreadHistory`, which also decides whether a message waits for a running call. The marks of ended turns (`withEndedSteps`, `withoutEnded`) went in there, so both ask the same. A step that is settled is still taken from the history without them, or the mark would be stored with it.
- What was read. The background set keeps what a summary holds apart (`summarizing`), the Stop series asks the last run of a session after it ended (`latestRun`). Each of the places that ask now looks at both.
- A note asked for by name. Its run ends without reading when the note was unqueued before it began, as for a prompt. Without that it found the aborted turn as the newest one and started it again.
- A run for a note waits for the marks of a Stop before it looks whether the note still needs an answer.
- Making an undo permanent reads only IDs, as the Stop series does under the write lock, and leaves out what the undo keeps.
- Both sides had taken `VIBETERM_MACHINE_NAME` out of the tests' environment; one of the two lines stayed.

## Looked at, and nothing to change

- A call that moved to the background keeps running after a Stop or ESC, and its end starts no turn. What says so is the call's own note (`leftByStop`), not a mark in the history, and the notice is an ordinary note: no rule about ended work leaves one out.
- A Stop of a run that a program aborted a moment before cannot be given by name: the session is free by then, so there is no run of that name.
- An undo right after a Stop can come before the marks are stored. They are written to the step as it is by then, or not at all once it is gone.

## Open

- `a1f95d4c2c` (in the background set) registers a subagent's waiter before its pause is stored. `ses_d695bbd88ffe` tests whether that is enough and replaces it; nothing was changed there.

## Verification

- On nas at `c36b60a823`: typecheck of all packages clean. `prompt` 646 pass and 1 skipped (the undo's cases among them), `pause` 267, `runner` 37, `parked-child-resubmission` 244, `compaction` 91 and 1 skipped, `compaction-stop` 8, `compaction-stop-http` 2, `compaction-completion` 5, `summary-request` 44, `message-v2` 100, `revert-compact` 73, `history-read-bound` 5, `background-notice` 50, `async-snapshot` 9, `fork` 13, `live-events` 10, `processor-meridian` 58, `activity` 31, `background` 4, `shell-background` 36, `shell-ordinary` 5, `shell-survival` 28, `session-abort` 1, `httpapi-exact-abort` 7, `httpapi-experimental` 7, `httpapi-session` 88, `prompt-admission` 20, `workspace-routing` 19; 0 fail. TUI: the session routes, the keymap and the prompt's left-running line 778 pass.
- New cases: a stop by name whose marks are still being stored, or that ends a turn resting in a pause; a note after a person ended an automatic compaction, by ESC or by name, asked for or not; a note asked for by name and unqueued before its run. Without the shared cancel's beginning, without its marks, and without the names of the notes for the run, one or two of them fail each.
- Not installed yet, not tried in a real tab.
