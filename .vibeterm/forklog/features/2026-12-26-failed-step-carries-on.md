# A session carries on by itself after a failed step

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `carry-on` (on `c3d5302847`, `linked-resubmission-next`), `carry-on-timer-asks` (on `5b3adb046b`), `carry-on-on-eight` (merged onto `0e35059fd7` and then `de8c800ac8`, `after-build-eight`)
- First local commit: `79f2833699`
- Current local commit(s): see Changes
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked. Upstream has no such hook.

## Original request

Damian, passed on by the forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu`:

> in general yes, but need some reasonable timeout so the cpu doesn't get pegged when nothing can continue. or is it idle then, and nothing really happens? actually it should be that way so if cpu pegged, memory drained, then something is wrong, and this is where the fixs is needed. so i agree, keep trying.

> nah, just switch to the right model. heph -> never anthropic, always openai / sis -> the opposite

## Release note

- When the connection, the provider or the database fails, a session tries the step again by itself instead of stopping. A model that cannot run is replaced by the right one, and Hephaestus and Sisyphus stay on their own company's models.
- If a program aborts a waiting session that holds prompts, the session stays paused with those prompts until someone unpauses it. The pause explains why.
- Before installing this version anywhere, verify that every machine has Meridian `94a150a3` and the opencode-tools carry-on commits `a1bdb5a789`, `64a3229bf9`, `8417318b54`, `7a10cb694e`, `75b0711027`, and `2c049df552`.

## Rationale and constraints

- opencode only asks and carries out. What an error means, how long to wait and which model comes next is decided in opencode-tools (`_lib/carry-on`), through the plugin hook `experimental.session.step.failed`. Without a plugin, or without a usable answer, the turn ends with its error as before.
- The hook comes after opencode's own retries and before the error is stored or published, so OMO's fallback, finish notices and waiting parents never see a failure that is being retried.
- A wait is a session pause with the source client `step_failed` and an optional `resumeAt`. The engine that owns the session has one timer for it. A waiting subagent reads its pause every five seconds, any other paused one every two.
- A step that called a tool is kept and the turn goes on from its results. Any other failed step is dropped and asked again.
- A Stop ends the wait and its turn. Prompts held in the wait stay held, in a pause of whoever stopped (`afterWait`) that has nothing else of the wait; an unpause answers them. That also holds for a Stop just after the wait ended, before its run is there; a pause set in between keeps them then. A run that waited in another engine finds the aborted reply to its own input (`Run.waitedFor`), also when a held prompt has been answered since. Any other pause takes the wait over, which then no longer ends by itself. A prompt that does not unpause is held whatever model it names.
- The step of a waited-out input is sent once per try (`waitedOut`): the five quick retries would have made six requests of each. After an engine restart one round of them can come again.
- At most four reroutes in a row, and none for a turn an automatic switch moved.
- `error.recovery` is Meridian's field. The SDKs read a stream's error by a fixed list of fields, so both patches name it.
- The agent and not the model stays when a session is still set to the other company's model (`ownModel`). A prompt names a model only when it differs from the session's own: every client sends the session's model along. Such a named model wins, and the agent changes, as since `aff13c832e`.
- The dropped step and its wait are one write, and so are a Stop's end of the wait and the reply that marks the turn aborted. Between two writes a Stop left an input the next prompt took up again.
- A prompt that comes again under its ID (the inbox sends one twice) still names the model it first came with. `correctedBefore` keeps the stored one.
- A root session that waits has no run. Its timer looks at the pause every 15 minutes, which is its only database read before its time. Once the session is archived it ends at its next due time; whoever takes that one out again unpauses it. While a prompt is undone it tries nothing, and an undo made after the wait ended but before its run is there stays open (`endedWhole`, kept by session): no run that comes of that end answers anything, however many there are, also when a redo follows: a redo alone does not bring the try back, though it still answers what waited beside the undo. A prompt or a note sent now that joins such a run is answered in a pass of its own (`finishBeforeRerun`). A mere `loop` leaves the undo open as well, also later on, until a person's prompt, a note sent now or an unpause ends it. A prompt that had ended the wait itself comes back as a held one does. This holds for a subagent that another engine takes up as well, whose parent then hears that the work was undone. A note a person sends now still ends the undo, as without a wait.
- A Stop between the end of a wait and the start of its run finds no pause and no run. Whoever ends a wait (its time, an unpause, a prompt) therefore names it in `starting` as its pause goes (`Starting.lifted`), and the Stop stores the turn's end before it returns. A subagent that wakes from its pause waits for a Stop on its way to it (`stopping`).
- Known: outside a wait, a prompt stopped before its first step gets no reply, as before this branch.
- Known: a Stop whose write fails after the long wait for the database only logs that, as every Stop does. The session then still shows its wait.
- A subagent whose run waits in another living engine is not run here when it is unpaused here: the unpause only makes the wait due (`resumeAt`), and that engine notices at its next look, up to five seconds later, and ends it. Should the session be written to at that moment, it tries again a minute later, or at the next unpause. Until then the pause holds every prompt, also one that asks to go on, and a Stop here ends the wait. Once that engine has ended the wait, the session runs there like any other: no Stop and no prompt sent here reaches a run in another engine, with or without this feature. An undo here of the input it waits with is refused as busy. Under any other pause a subagent in another engine still has the short gap it had before. The pause names that engine from its first write.
- A failure on the other provider after an automatic switch goes back to the session's own provider first. The plugin is asked only when the step fails there as well, or for an error no retry would help with. Its wait then stands: no switch, no way home and no second request to prove a refusal (`waitsOut`).
- The announced start of an unpause (`Starting.lifting`) means nothing to a Stop until its pause is gone, because the Stop ends the turn that rests there. After that it is a start like any other; only one that ended a wait keeps the Stop that came before.
- Right before a wait's time ends it, the plugin is asked whether to put that off (`experimental.session.step.retry`). opencode-tools does so while the session is being moved to another machine, which opencode cannot see. A plugin that breaks or hangs puts nothing off, or a wait could last for good. Once its 15 seconds are over it does not hold the owner either, so the process can still be sealed for a move or a replacement.
- Known: a prompt that is queued and not held when the wait begins stays queued after a Stop, and the next prompt reads it along, as after a Stop without any wait. That is a prompt sent while the step still ran, and one held in an earlier wait once that wait's try has begun.
- The guarantee for an undo starts once a run has seen it: when an undo and a redo are both over before the resume looks, the input is sent after all.
- Known: when an engine dies between storing a subagent's wait and storing `stoppedAt`, the parent is not told the result. Other parks have the same gap.
- Changed without the plugin too: a refusal of Meridian's with `recovery.kind: retry` and a `retry_at` more than 30 seconds away gets no quick retries. Without the plugin, or with `carryOn.enabled: false` in opencode-tools, the turn then ends with that error at once, so opencode-tools must have the plugin on every machine before this build. Also, Sisyphus on a stored GPT model goes back to Claude, even when the prompt names that same model with another effort.
- Rejected: ending the turn after six hours. A subagent's parent would take the failure for its answer.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `79f2833699` | 2026-12-26 | The hook, the wait, another model | `step-failure.ts`; `takeFailure` in `processor.ts`; `decideFailure`, `reroute`, `park`, `startWait`, `endWait`, `waitForUnpause`, `failureNotice` in `prompt.ts`; `waitsOutFailure` in `pause.ts` |
| `a0eb076f6f` | 2026-12-26 | Meridian's `error.recovery`, one request per try | `recovery`, `retryable` in `retry.ts`; `waitedOut` in `prompt.ts`; `patches/@ai-sdk%2Fanthropic@3.0.111.patch`, `patches/@ai-sdk%2Fopenai@3.0.88.patch` |
| `fe29b05dc9` | 2026-12-26 | A Stop while the plugin decides | `interrupted` in `process` in `processor.ts` |
| `533749951e` | 2026-12-26 | Hephaestus and Sisyphus go back to their own model | `ownModel`, `ACCOUNT_CLASSES` in `prompt.ts`; `wrongCompany` in `auto-switch.ts` |
| `5af1b59a78` | 2026-12-26 | Findings of the review: Esc and `/abort`, a Stop between two writes, a prompt sent twice, a plugin that breaks or hangs | `stoppable` in `packages/tui/src/component/prompt/index.tsx`; `endWait`, `park`, `stopTimer`, `correctedBefore` in `prompt.ts`; `ask` in `step-failure.ts`; `trigger` in `plugin/index.ts` |
| `b9715ce4b1` | 2026-12-26 | Second review: a Stop just as a wait ends, a wait in another engine, a wait begun during a release | `Start`, `cancel`, `startWait`, `endWait`, `finishRelease`, `unpause`, `reroute` in `prompt.ts`; `halt` in `processor.ts` |
| `3e7bba12e7`, `f8cf404d6e`, `f80924765a`, `cc4af20af0`, `77058eb375`, `9c090d5657`, `e04e9b586b` | 2026-12-26 | Third to ninth review: a Stop against every way a wait ends, the waiting engine named with the pause | `Start`, `stopping`, `cancel`, `endWait`, `endPause`, `unpause`, `liftPause`, `admit`, `park`, `waitForUnpause` in `prompt.ts` |
| `29c3e7a85c`, `8ac068a987` | 2026-12-30 | Exact types in a test | `stream-recovery.test.ts` |
| `9aeba4268b` | 2026-12-31 | Merged onto the new Stop, the background calls and the two-way switch | `Starting`, `lifts`, `stoppingNow`, `beginCancel`, `markCanceled`, `cancelRun`, `liftPause`, `prepareResume` in `prompt.ts`; `away` in `processor.ts` |
| `10c25c7535` | 2026-12-31 | A waiting subagent notices another engine within seconds | `waitForUnpause`, `startWait` in `prompt.ts` |
| `ca25a6f1ee` | 2026-12-31 | A stopped wait is marked as ended by a person | `endWait`, `errorReply` in `prompt.ts` |
| `a206f850d2` | 2026-12-31 | The timer ends with its session's archiving | `startWait` in `prompt.ts` |
| `5e2a7590bc` | 2026-12-31 | The plugin gets a copy; the docs say what it never sees | `ask` in `step-failure.ts` |
| `3fb2246677` | 2026-12-31 | alt+escape stops a wait | the `session.abort` binding in `packages/tui/src/component/prompt/index.tsx` |
| `e3e3d4ba53` | 2026-12-31 | A wait in another engine is made due, not ended | `leaveToWaiter`, `liftPause`, `waitForUnpause`, `answerHeld`, `createUserMessage`, `retryMoved` in `prompt.ts` |
| `39afc4413f` | 2026-12-31 | A plugin's wait stands against an automatic switch | `waitsOut` in `prompt.ts` |
| `667c41ba5c` | 2026-12-31 | OpenAPI snapshot | `packages/sdk/openapi.json` |
| `a5c0308fed` | 2026-12-31 | An unpause or an undo cannot take a wait from under another engine | `clearPause`, `leaveToWaiter` in `prompt.ts`; `waitsElsewhere` in `parked-child-recovery.ts`; `revert` in `revert.ts` |
| `b8f3d2d265` | 2026-12-31 | An undo right after a wait ended stays open; the same check for a guarded unpause | `endPause`, `runLoop`, `beganElsewhere` in `prompt.ts` |
| `368df65dcd` | 2026-12-31 | The same undo in a subagent taken up by another engine | `runLoop`, `resumeOrphan` in `prompt.ts` |
| `14f261bd80` | 2026-12-31 | That run records why it answered nothing; a note sent now comes first | `runLoop`, `resumeOrphan` in `prompt.ts` |
| `008694a85e` | 2026-12-31 | The mark is kept by session, for every run that comes of the end of a wait | `endedWhole`, `dropTakingUp`, `endPause`, `runLoop` in `prompt.ts` |
| `c6f65927c5` | 2026-12-31 | The start of the resume carries that outcome | `Starting.undone`, `runLoop`, `resumeOrphan` in `prompt.ts` |
| `40e2911a89` | 2026-12-31 | It holds back only the resume itself | `drive`, `runAdmitted` in `prompt.ts` |
| `74ebe21dc3` | 2026-12-31 | Each caller gets the result of its own pass | `drive`, `runLoop`, `runAdmitted` in `prompt.ts` |
| `9a58869fac` | 2026-12-31 | A request too large on another route stays with the switch | `taken` in `halt` in `processor.ts` |
| `aed9232d10` | 2026-12-31 | An undo left open outlives the resume that found it | `endedWhole`, `dropTakingUp` in `prompt.ts` |
| `d6088ff4c5` | 2026-12-31 | A plugin can put off a try whose time has come | `postponed` in `step-failure.ts`; `startWait` in `prompt.ts` |
| `82c929cd9c` | 2026-12-31 | A plugin that never answers about a due try no longer holds the owner | `trigger` in `plugin/index.ts`; test in `trigger.test.ts` |
| `3a23ba0ba6` | 2026-12-31 | A Stop that ends a wait keeps the prompts held in it | `afterWait` in `pause.ts`; `endWait`, `waitForUnpause` in `prompt.ts` |
| `b90eda63f6` | 2026-12-31 | The same around the end of a wait, and in a subagent stopped from another engine | `endWait`, `waitForUnpause`, `runLoop`, `handOn` in `prompt.ts` |
| `e3975a4db1` | 2026-12-31 | The same with a pause set in between; the reply is no older than the wait | `endWait` in `prompt.ts` |

## Verification

- `step-failed.test.ts`, `own-company.test.ts`, `stream-recovery.test.ts` and `retry.test.ts`, on mini.
- On `b9715ce4b1`: `parked-child-resubmission` 207, `processor-effect` 20, `pause` 143, `step-failed` with `own-company` 33 pass, on mini.
- `pause` and `pause-refusal` 153 pass, `prompt` and `tier-park-wire` 347 pass and 1 skip, `gpt-primary` and `gpt-primary-http` 21 pass, on mini.
- What waiting costs, measured before `10c25c7535` had subagents look every five seconds, on hania-arch under strace, 60 seconds each: ten waiting sessions, five of them subagents, took no database lock and 480 ms CPU. The same server with those ten deleted took 490 and 450 ms. Five subagents under a person's pause, which still polls, took 895 locks.
- On `35c96fc36f`, 2026-12-30 on the NAS: the 17 test files around the change, 1,064 pass, 2 skip, none fail. Everything in the table but the two test-only commits is in it.
- On `8ac068a987`, 2026-12-30: the whole suite on [GitHub](https://github.com/Nowaker/opencode/actions/runs/52655321982). The type check of all packages is green. Red are the files that are red on the base `c3d5302847` too, and two known unstable ones: `prompt-origin.test.ts` (60 s after 19 checks, as without the branch) and `auto-switch.test.tsx` (once, green when repeated).
- On `5b3adb046b`, 2026-12-31: the whole suite on [GitHub](https://github.com/Nowaker/opencode/actions/runs/52970734325), no file red that is not red on `de8c800ac8` too.
- On `a5c0308fed`, 2026-12-31 on the desktop: types of all packages green, and 15 test files around the change, 947 pass, none fail.
- On `e3975a4db1`, 2026-12-31 on the desktop: `step-failed` 69, `pause` 310 and `parked-child-resubmission` 256 pass, none fail. `trigger` 13 pass on mini, before the last fixes.
- `bun check` reports `core/src/plugin/internal.ts(105)` with and without the branch; `tsgo`, which the fork uses, does not.
- Meridian's `error.recovery` was read from a real refusal by opencode-tools only, on 2026-12-29. opencode itself has seen it from test servers alone.

## Timeline

- 2026-12-26 `ses_d4efd2e0bffeWG20iHBbwPauwr` - written.
- 2026-12-30 `ses_d4efd2e0bffeWG20iHBbwPauwr` - tested on the final code.
- 2026-12-31 `ses_d4efd2e0bffeWG20iHBbwPauwr` - merged onto `after-build-eight`, with the follow-ups of the review.
- 2026-12-31 `ses_d4efd2e0bffeWG20iHBbwPauwr` - a try can be put off, and a Stop keeps held prompts; both go into the same version.

## Current maintenance notes

- An SDK bump needs both patches again: in the error chunk of a stream, `recovery` must survive the schema. `stream-recovery.test.ts` fails without it.
- `recovery` in `retry.ts` sits between the hunks of `retry-header-delay-cap.patch`, which still applies.
- The collector in opencode-tools ends waits whose engine is gone, and those that wait for an account.
