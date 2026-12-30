# The Stop series on top of linked resubmission

## Identity

- Workday: 2026-12-30
- Session: `ses_d63614081ffe82fwaUbRl4Y8KI`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/nowaker/opencode`
- Integration branch: `next-build-0101` at `1ee2b793b9`
- Development branch(es): `stop-series-merge`
- Upstream base: `v1.19.6`
- Source result commit(s): merges `45efe5ee49` (up to `9a832b22b3`) and `7041a92023` (up to `9cee1196b6`)
- Forklog commit: this file's introducing commit

## User requests

`ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2026-12-30:

> Bring it onto next-build-0101 [...] Merge or rebase, whichever keeps the reviewed commits recognizable.

> For the held subagent prompts in the second merge: write down in one short table which condition comes from which side, the reviewer reads that first.

## What came in

49 reviewed commits by `ses_d6360f8c4ffeX1UrLr16ngUAVF`, with their own SHAs: `shell-keeps-again`, `writer-hold-followups`, `join-aborted-run`, `stop-marks-followups`, `withdrawn-prompts`, `stop-marks-cut-step`, `unqueue-once`, `stopped-subagents`, `held-subagents`. A person's Stop ends the turn for good, also while a pause, a shell or an aborted run is in the way, and a prompt that was taken back never runs.

## A prompt held for a subagent, when its parent is unpaused

Both sides had built this. `answerHeld` in `packages/opencode/src/session/prompt.ts` decided so after the merge, in this order. The review then changed two rows; see below.

| Condition | Then | From |
|---|---|---|
| Nothing is held, or every held prompt was unqueued | nothing runs | both; the unqueued ones from the series |
| Another living engine waits for this unpause | left to that engine | the series; the check itself (`pauseEngineGone`, by machine ID) from the base |
| A resubmitted input is being handed over or its receipt is open, or the subagent is paused again | left to that run, or to the parent | the base (`reopening`, `awaitsReceipt`) |
| No run here, and the pause does not prove the step over | left to the engine that may still run it | the base (`over`: paused, or the engine it names is gone); the series knew only "paused" |
| A run here that still goes on | joined; it goes again only for a held prompt it has not read | the series; the base left it alone |
| A run here that only finishes its snapshots, also after the pause had stopped its turn | joined, and goes again | the series; the base only did so when no turn had been stopped |
| Anything else | a run of its own; the parent is not told | both |
| A Stop comes before that run exists | it ends before it reads anything | the series (`start`) |

After the review, by commits on the ESC merge (`esc-on-stop-series`):

- `d94502ecd7`: a run that exists here is joined whatever its receipt says; the receipt is asked about only when there is none. A linked run that ends with an error doesn't go again for what waited, so the prompt was left behind.
- `b585a43e70`: only a recovery pause keeps the prompt. An ordinary new pause doesn't list it as held, so its unpause had nothing to run.
- `137b5645a5`: the first caller behind an aborted run only waits, as in the series. The merge had it ask for a second run.

## What else the merge had to decide

- `runner.ts` merged in part without a conflict, and wrong: callers waiting behind a shell or an aborted run were kept as plain checks, while a running run expects one that also says whose result the caller gets. They would have waited forever. All runs use one form now (`Joined`, `join`, `cancelRun`).
- `storeCanceled` keeps the base's rule for a clock that was set back (`canceledUntil`). A Stop that stores marks of its own, as behind a program's abort, takes the newest message as it comes (`canceledNow`), so nothing sent after it is marked. `coveredBy` and the one-minute wait use the Stop's own time.
- An unpause compares and reopens receipts on the pause as stored, and looks for work in the pause without its unqueued prompts.
- A prompt sent again under an ID that a compaction replaced is refused when the prompt was unqueued under its new ID. That worked only until the deletion was through; `657be7e9c4` closes it.
- The run of an unpause gets both the hand-over of its receipt and the mark a Stop can set.

## Verification

- On nas: typecheck of all packages clean; generating the SDK changes nothing. `pause` 262 pass, `runner` 35, `parked-child-resubmission` 238, `prompt` 489 pass, 1 skipped, 3 failed, `history-read-bound` 5, `revert-compact` 73, `httpapi-exact-abort` 7, `prompt-admission` 20, `session-abort` 1, `httpapi-session` 88.
- The 3 failures expected the abort error without `endsTurn`, which the base writes since 2026-12-29. Corrected; the rerun is under "ESC around an automatic compaction" in [the session of the ESC merge](./2026-12-30-esc-compaction-merge.md).
- Two tests of a TUI pause failed in a Vibeterm tab because the tab names its machine (`VIBETERM_MACHINE_NAME`). The test setup removes that now.
- Not installed yet, not tried in a real tab.
