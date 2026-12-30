# What runs in the background is listed above the prompt

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `running-section` (on `stage1-with-calls`: the surviving background commands and the background calls; it carries `queued-note-waits`)
- First local commit: `f13ac4cc78`
- Current local commit(s): `f13ac4cc78`, `92dc515422`, `a6ebf02c66`, `003445004f`, `a61cca0f53`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Original request

Damian, relayed verbatim by `ses_d63d4bd4cffe1wuhnRs1HsBQAu`:

> above prompt section and below the chat log, we should have an optional status progress section that shows various things that are currently running in background, outside of the turn.
>
> in there, we would show up that bash bg run. has the same in-progress animated glyph, shows tool name, and some basic information. only one line, ever. shows the timer (how long it ran, and timestamp it started). and it has toggles on the right for whether it will start a turn, or be a no wake queue.

## Release note

- Background commands, subagents and monitors of the session in view are listed between the chat and the prompt, one line each, with their running time and start time.
- Click **starts turn** or **queued** on the right to choose whether the result starts a turn or waits for your next message. `<leader>j` or `/background` opens the whole list for the keyboard.
- `background_activity` in `tui.json` turns the section off (`show`) or sets how many rows it has (`max_rows`, 4 by default).

## Goals

- A row never takes more than one line, and nothing running takes no space. On a narrow screen the start time goes first, then the description, never the glyph, the running time or the mark of the toggle; its label goes last.
- The toggle shows what will really happen. The choice is fixed when the result is handed over: from then on the toggle is dim, a switch is answered as too late, and every resend keeps the choice of the first offer. The one exception is a queued result that is stored in the session, which can still be made to start a turn.
- Running rows come before finished ones, the oldest first in each group. A finished, queued row stays until the model has read its result.
- A background command that is followed again after a restart keeps its start time and what was chosen for its result.
- The timer repaints only this section, at most once a second. The glyph moves at the chat's speed while a turn runs, and with the timer in an idle session.

## Non-goals

- ESC changes no toggle of what was put in the background on purpose.
- A subagent's own background items show when you look at the subagent.

## Rationale and constraints

- OpenCode keeps no state for an item. Its owner does, so a plugin can list and switch what it runs without the TUI knowing the plugin.
- An item without `wake` says "not reported" in place of a toggle: nobody delivers its result. That is what stock OpenCode's own commands look like.
- Every background job of the session is listed: commands, calls of other tools that moved by themselves (`ToolBackground.JOB_TYPE`), and subagents of the engine's own `task` tool. Those last ones always report with a turn, so their choice is fixed. A plugin's item for the same session replaces them.
- A call that moved by itself in a turn a person then stopped starts no turn as it ends (`turnStopped`), until the next turn begins. `background.list` names those calls in `leftByStop`, so their row says "queued" from the stop on. The plugin decides, because it alone knows whether a person chose; a choice wins over the stop. Viewers are told by comparing `ToolBackground.leftIn` at each event of a listed session, since neither a stop nor the start of a turn has an event of its own.
- A background command that may outlive its opencode also has the choice in its `job.json` (`ShellJobRecord.setWake`), so whoever follows it next announces it. Any other command has no record, and Vibeterm's plugin alone keeps the choice. The start time comes from the record too: the job of a command followed again began with the restart.
- Once a result is stored, its item names the message (`resultMessageID`). OpenCode drops the item once `MessageV2.isRead` says so: the rule of the queued prompts, without summaries that failed or are not written yet, and without records no model wrote, such as a `!` shell command. It starts the turn itself when a person switches a stored, queued result.
- `wakeFixed` marks a choice that no longer changes. A command's is fixed when it ends (or is told to stop), a subagent's when its notice enters OMO's queue, a monitor's with each batch, some milliseconds before that is first offered, so a switch applies from the next batch on.
- `sendNow(sessionID, messageID)` decides under the owner guard and the write lock, together with the write, whether the session is paused and the note is still unread. Its run starts, or goes again, only while that note needs an answer. The history is read before the lock is taken; under it only `MessageV2.revisionFrom` is compared, one indexed query over the messages from the note on. When that changed it reads again, and after three tries it answers `busy`.
- A command's record is switched before its owner is asked, so the record and the exit notice cannot disagree.
- Viewers list again on `session.background.changed` alone, which a live view of the session carries too (`session/live-events.ts`), so Portal needs no other event. `BackgroundActivity` publishes it when a command starts or ends, when a step begins or finishes that may have read a listed result, and when an undo or a compaction moves one. It goes out from a fiber of its own: inside the publication it reacts to, the session's fence is held.
- A subagent's item names its session (`childSessionID`). The stop route (`/experimental/session/:sessionID/background/stop`, from the background calls) hands every named ID it finds no running job for to `BackgroundActivity.stop`: a command that nobody follows yet after a restart is stopped through its record, anything else through the plugins' `background.stop`, such as a monitor or a subagent that waits in a queue.
- An item a person stops by name, through the stop route or the Stop button of a command, starts no turn as it ends, unless they had switched it to start one. `BackgroundActivity.quiet` tells its owner before the stop (`background.wake` with `stop: true`), which alone knows whether `turn` was chosen or is the default. A stop that names an earlier run changes nothing. What ends by itself, or is stopped by an agent or a time limit, does what its switch says. The exception is a subagent of the engine's own `task` tool: it reports with a turn also after such a stop, because nobody can switch it. An owner that fails as it is told does not hold up the stop. One that fails as it stops an item leaves that item as not ended, and the others named keep their answers.
- An ID nobody knows is answered with `ended: false, unknown: true`, because not known is not ended. Viewers list again and say nothing.
- `/background/running` ends with what plugins list as running or paused. A subagent OpenCode found itself is not repeated, compared by ID and by session.
- The checked-in knob catalog of opencode-tools comes from a newer line of the fork and is refreshed once this ships.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `f13ac4cc78` | 2026-12-24 | Plugin hooks, routes, event and SDK | `background.list`, `background.wake` in `packages/plugin/src/index.ts`; `BackgroundActivity` in `packages/opencode/src/background/activity.ts`; `/experimental/session/:sessionID/background`; `session.background.changed` |
| `92dc515422` | 2026-12-24 | Rows, section, dialog, setting, docs | `packages/tui/src/routes/session/background-{rows,activity,section}`; `background_activity` in `packages/tui/src/config/index.tsx`; keybind `background_activity` |
| `a6ebf02c66` | 2026-12-24 | An ended item stays until its result is read | `list` in `BackgroundActivity` |
| `003445004f` | 2026-12-24 | Test of the glyph's two speeds | `background-section.test.tsx` |
| `a61cca0f53` | 2026-12-24 | The type of the `background.wake` answer | `setWake` in `BackgroundActivity` |
| `331fe3f87c` | 2026-12-25 | The choice is fixed at the handover | `wakeFixed`; `sendNow(sessionID, messageID)` in `session/prompt.ts` |
| `3637220072` | 2026-12-25 | Dim toggle, mark-only layout, one list at a time | `background-{rows,activity,section}` |
| `d965cd42c7` | 2026-12-25 | A requested note is decided under the lock; read marks are bounded | `sendNow`, `requestsMet` in `session/prompt.ts`; `MessageV2.isRead`; `reads` in `BackgroundActivity` |
| `fix(session): a shell command does not read a note` | 2026-12-25 | Records no model wrote read nothing; no history is read under the write lock | `MessageV2.isRead`, `MessageV2.revisionFrom`; `askForTurn` in `session/prompt.ts` |
| `feat(opencode): one event for every change of the background list` | 2026-12-29 | One event for viewers, the subagent's session, a stop hook for plugins; for Portal | `alters` in `BackgroundActivity`; `childSessionID`; `background.stop` in `packages/plugin/src/index.ts` |
| `feat(opencode): a stop by name reaches what plugins run` | 2026-12-30 | The stop route and the list of running work ask the plugins; review blocker | `stop`, `running` in `BackgroundActivity`; `ShellJobRecord.stopByID`; `handlers/experimental.ts` |
| `feat(opencode): an item a person stops by name starts no turn as it ends` | 2026-12-30 | A stopped turn no longer starts again with the notice of a stop | `quiet` in `BackgroundActivity`; `ShellJobRecord.keepQuiet`; `stop` in `background.wake` |
| `feat(opencode): everything that runs in the background is listed, and a call a stop left running shows as queued` | 2026-12-30 | A moved webfetch had no row; a row said "starts turn" for a result that was queued | `leftIn` in `ToolBackground`; `subagentOf`, `leaves` in `BackgroundActivity`; `leftByStop` in `background.list`; `wakeMark` in `background-rows.ts` |
| `fix(opencode): a call in the background counts from its start and is named by what it was asked` | 2026-12-30 | A moved webfetch showed 0s and its arguments as JSON; a failing owner could keep a stop from stopping | `titleOf` in `ToolBackground`; `quiet` in `BackgroundActivity` |

- Regenerated: `packages/sdk/js/src/v2/gen`, `packages/sdk/openapi.json`.
- The owners are OMO (subagents, monitors) and Vibeterm's spawn plugin (background commands), each on its branch `running-section-wake`.

## Verification

- `test/background/activity.test.ts` in `packages/opencode`, `test/routes/session/background-rows.test.ts` and `background-section.test.tsx` in `packages/tui` pass.
- The TUI from source in a scratch tab with a fake provider: a command, a subagent and a monitor at once, each switched both ways, finished while idle, while working and after ESC. 12 of 12 checks pass together with `queued-note-waits`; without it, a queued result that lands in a turn's last step is answered once more.
- With the three `bash-survives-restart` branches underneath, in the same scratch tab: a command queued before a TERM or a KILL of its tab stays queued, keeps its start time and starts no turn; one switched after the restart does what was chosen last; one that ended with no tab open is listed when the session opens. 19 of 19 checks pass, and 7 of 7 with survival off. The 12 checks with a command, a subagent and a monitor pass on the same base. That a cancelled command stays listed while something of it runs is covered by `activity.test.ts` only.
- The typecheck of all 30 packages passed on `225398eb89`, before the rebase onto `bash-survives-restart`.
- CPU of the whole OpenCode process on m1pro, in % of one core over 40 s, `225398eb89` against `e351c93275`. Idle with three commands, two rounds: 1.50 / 1.25 before the section, 1.27 / 0.97 hidden, 1.67 / 1.20 shown; the idle glyph at chat speed would take 3.60 / 3.49. During a turn with three commands, rounds 1, 3 and 4: 4.77 / 4.92 / 6.02 before, 4.92 / 4.87 / 6.52 hidden, 5.87 / 5.88 / 5.59 shown. That is about one point more in two rounds and less in the third, on a machine that was never quiet; round 2 is left out because the load passed 50.
- The scratch-tab checks above were run before the choice became fixed at the handover, and the generated SDK types and `openapi.json` got `wakeFixed` by hand.
- Not run when this was written: those checks again, the SDK generator, the typecheck after the rebase, a real tab.

## Timeline

- 2026-12-24 `ses_d55739a80ffewHRDJjj1csKK4G` - written.

## Current maintenance notes

- Commands outlive a restart only with `tools.keepOnRestart` on in Vibeterm's settings (off by default) and all three `bash-survives-restart` branches (OpenCode, opencode-tools, OMO). Without that the command ends with its tab and is reported lost.
- A cancelled command stays listed until its record says that nothing of it runs.
- A compaction gives input it holds back a new message ID, so the row of a queued result it holds back goes then. The result itself is kept and read later. A result the summary takes in counts as read, also when somebody asked for a turn while the summary was being written.
- With survival off, a queued command that ends with its tab is reported lost by OMO, and that notice starts a turn.
- OMO keeps a person's choice for a subagent in the run record's own field `resultWake`. An OMO from before that field cannot read such a record: see OMO's `.vibeterm/forklog/background-activity.md` before going back.
