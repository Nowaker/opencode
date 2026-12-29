# Pause a session after its current step and unpause it later

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `session-pause`
- First local commit: `d634b67a9be`
- Current local commit(s): `d634b67a9be`, `e60728ae6eb`, `05d3e55825c`, `3cdb14afd61`, `f2c0ed3b578`, `caeb46d320`, `2ef919ec85`, `cae7051a7d`, `f4ee781369`, `011a1a68f7`, `306c8eaa07`, `3dba6797e2`, `3dd53c7e74`, `af5d9eee21`, `384f8d0d1f`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50` (upstream `v1`, `v1.19.5`)
- Upstream: not filed; see [pr-queue entry 09](../pr-queue/09-session-pause.md). Answers [#27511](https://github.com/anomalyco/opencode/issues/27511); the v2 shape is [#63875](https://github.com/anomalyco/opencode/issues/63875) `soft`.

## Original request

The user's ask, verbatim from the proposal `~/projects/nowaker/opencode-tools/docs/research/2026-11-14-opencode-pause-resume.md`:

> research if opencode has a feature where we could ask opencode to finish existing tool call, existing thinking + response turn, and stop right after, and then, something like /resume could just let the thing continue from where it left off, eg AI responded with text, and asked for 3 tool calls, we stop right there, and on /resume, we perform those tool calls and everything continues as normal.

The user approved "build all, as recommended", and coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv) relayed the user's decisions: `/pause`, `/unpause`, `/discard`; keybind `session_pause`; a second pause never aborts; deferred calls run before a new user message; automated input is held until unpause.

## Goals

- A pause lets the running tool finish and the current response stream to its end, then stops the loop at the step boundary. The assistant message ends cleanly, keeping the provider's `tool-calls` finish.
- Tool calls requested after the pause keep their full input as `status: "pending"` with `metadata.deferred = { reason: "paused", at }` and are not run.
- Unpause runs the deferred calls in order through the normal tool wrappers (permission asks, timeouts, plugin hooks), then continues the loop with no new user message.
- The pause and the deferred calls survive an opencode restart. Automated input is stored but starts no turn until unpause.
- Every pause, unpause and discard leaves a user-only notice naming who did it, from which machine, and when.

## Non-goals

- No `hard` pause (moving running tools to the background); that is a possible later v2 mode.
- `/resume` keeps its upstream meaning (switch session).
- A second pause does not escalate to abort; `/abort` and `session_abort` do that.

## Rationale and constraints

- The pause lives in `session.metadata.pause`, not a new column, so session sync, forks of the row and backups carry it without a migration. A fork never inherits it (`forkMetadata`).
- Status stays `idle`/`busy`/`retry` with a separate optional `paused` field, so older SDK clients and Portal keep working.
- A deferred call stays `pending` instead of using a new status, because the status enum is a public wire shape.
- The model never sees the deferral sentinel: every step rebuilds its request from stored history, and a deferred part is settled (unpause or discard) before the next model call.
- The AI SDK merges tool results from their own stream, so an instant deferral can reach the processor before its own `tool-call` event. `deferToolCall` handles both orders.
- `MessageV2` caches parts and infos by `(id, time_updated)` in milliseconds. A deferral written within the millisecond of the doom_loop check's read was served stale, so every local write now drops its row from the cache (`forgetPart`, `forgetInfo`).
- Which prompts are held is decided in one swappable place, `heldWhilePaused` in `prompt.ts`: everything without `unpause: true`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `d634b67a9be` | 2026-11-14 | Pause state, loop gate, deferral, unpause runner, discard, held prompts, subagent wait, routes, SDK, TUI commands, keybind, footer and deferred-part rendering, docs; Send now refuses `paused` | `SessionPause` in `packages/opencode/src/session/pause.ts`; `SessionPrompt.pause`/`unpause`/`discard`, `heldWhilePaused`, `runDeferred`, the paused gate in `runLoop` and the execute wrapper in `packages/opencode/src/session/prompt.ts`; `deferToolCall` in `processor.ts`; `SessionStatus.setPaused` in `status.ts`; `forgetPart`/`forgetInfo` in `message-v2.ts`; `SessionPauseEvent` in `packages/schema/src/session-pause-event.ts`; `ToolStatePending.metadata` in `packages/schema/src/v1/session.ts`; `paused` on `SessionStatusEvent.Info`; `POST /session/:sessionID/pause`, `/unpause`, `/discard` in `httpapi/groups/session.ts`; `session_pause` keybind; `DeferredTool` in `packages/tui/src/routes/session/index.tsx` |
| `e60728ae6eb` | 2026-11-14 | Model and pin state writes log a failure instead of rejecting unhandled | `packages/tui/src/context/local.tsx` `save` |
| `05d3e55825c` | 2026-11-14 | Drop the `@ts-expect-error` that `ToolStatePending.metadata` made unused | `packages/session-ui/src/components/message-part.tsx` `partMetadata` |
| `3cdb14afd61` | 2026-11-14 | A cleared pause is stored as `pause: null` instead of a deleted key, so session sync's add-missing-key merge cannot bring back a peer's stale pause; the TUI reconciles `session.status` so an unpause clears the footer | `SessionPause.write` in `pause.ts`; `session.status` case in `packages/tui/src/context/sync.tsx` |
| `f2c0ed3b578` | 2026-11-16 | Optional expected timestamp and exact source on v1 unpause/discard; identity check and durable mutation share an immediate SQLite transaction; changed or missing pause returns 409 without side effects | `SessionPause.mutate` in `pause.ts`; `SessionPrompt.release`/`discard`; `PauseChangedError` route mapping; generated legacy SDK and `server.mdx` |
| `caeb46d320` | 2026-11-24 | The paused footer is one line, cut off at the right edge with a gap before the key hints: `paused · /unpause`, then `· N deferred, /discard`, then `· <reason>`. The most important part comes first, so a narrow terminal loses the end of the reason, not the command. Before, three boxes sat side by side and wrapped into misaligned columns under the prompt | the `paused()` `Match` in `packages/tui/src/component/prompt/index.tsx` (`wrapMode="none"`, `paddingRight={TuiLayout.Prompt.statusGap}`); `packages/tui/test/component/prompt-paused.test.tsx` |
| `2ef919ec85` | 2026-12-01 | A replacement engine resumes background subagents stopped by the inherited pause and reports their results to the parent without repeating an already delivered result | `SessionPause.Info.waiter`; `waitForUnpause`, `release`, `resumeOrphan` in `prompt.ts`; `session.metadata.backgroundTask`; `backgroundTaskResult` part marker |
| `cae7051a7d` | 2026-12-08 | A pause is marked `paused` only after the step's background snapshot work has written the step-finish snapshot and the patch part, at the step boundary, at a turn's own end (which now reads the pause after that wait) and when an idle session is paused; the wait is bounded by the tool preflight's 2-minute snapshot limit | `settleForPause`, `stopForPause`, the turn-end block of `runLoop` and `SessionPrompt.pause` in `prompt.ts`; `SessionTools.SNAPSHOT_WAIT_LIMIT` in `tools.ts`; `processor.settle` |
| `f4ee781369` | 2026-12-09 | Unpausing a root whose own pause is already gone (mirrored in by session sync, taken off by a move) clears the descendants still inheriting it (`pause.root`), instead of returning before looking at them; unpause resumes those of them a stopped loop no engine holds | `inheritedFrom` and the `!current` branch of `SessionPrompt.release`, `SessionPrompt.unpause` in `prompt.ts`; test `unpausing a root whose own pause is already gone ...` in `test/session/pause.test.ts` |
| `3db07e471e` | 2026-12-17 | `SessionPause.list` (every `GET /session/status`) answers from its last result while a probe of `data_version`, `total_changes()` and the partial index's definition is unchanged; a re-read selects only `$.pause` through Vibeterm's `vt_session_paused_idx` when its definition matches (project index otherwise) and decodes only changed pauses | `list` and `PAUSED`/`PAUSED_INDEX_DEFINITION` in `pause.ts` (must equal opencode-tools `SESSION_PAUSE_DEFINITION`); `test/session/pause-list-bound.test.ts` |
| `306c8eaa07` | 2026-12-24 | A person's pause (TUI, Portal, or Vibeterm's pause command outside a session) takes over one a program or another session set, so that program's release no longer lifts it. Held prompts, the cut turn and a park's refused step stay; only the refused route goes | `byPerson`, `handOver` in `pause.ts`; `pause` in `prompt.ts` |
| `3dba6797e2` | 2026-12-24 | The root's record names the pause it replaced (`replaced`), and the release of the subagents accepts either, so a takeover cut off halfway leaves none paused | `releaseInherited` in `prompt.ts` |
| `3dd53c7e74` | 2026-12-24 | A pause given by voice (`tool: "voice"`) counts as a person's | `byPerson` in `pause.ts` |
| `af5d9eee21`, `384f8d0d1f` | 2026-12-24 | A Stop while a pause is being lifted ends the turn that pause had cut, and the next prompt is answered | `cancel`, `releasedInput` in `prompt.ts` |

The wire contract (paths, bodies, events, field names) is in the [session record](../sessions/2026-11-14-session-pause.md#contract-draft-2-fixed-2026-11-14).

## Verification

Session [`ses_e26c25ca4ffeYUicqdusaViOJa`](../sessions/2026-11-14-session-pause.md) reported:

- `bun run test test/session/pause.test.ts` (packages/opencode) - 9 pass, repeated 3 times.
- `test/session/prompt.test.ts` 106 pass, 1 skip; processor, message-v2, tools, async-snapshot, run-state, fork and compaction suites 158 pass, 1 skip; `test/server/httpapi-session.test.ts` with the new pause route test pass.
- Real TUI on a throwaway tmux socket with a scripted fake provider, against both the worktree and the installed `1.19.5-vt-486-006d837c50`: 13 of 13 checks.
- 2026-12-09 [`ses_da68dd812ffehONKsx2weCsnSp`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_da68dd812ffehONKsx2weCsnSp) - `46d13677a4`, test only: the case where a subagent is paused through its parent waits for each exact state, and a wait that runs out reports parent and child. Reported by the commit on hania-arch: 10 of 10 runs, then the whole file 60 of 60.
- 2026-12-09 [`ses_da68dd812ffehONKsx2weCsnSp`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_da68dd812ffehONKsx2weCsnSp) - `c85df0a6f1`, test only: four `pause.test.ts` cases wait for the exact state instead of racing the engine, and a wait that runs out reports the session's status, pause and messages (`settledWithin`). `1bb2412d6a` (2026-12-10) gives the six cases built on `pausedWithThreeCalls` 240 s, so that report prints before the test times out.

## Timeline

- 2026-12-28 [A paused session shows its pause whatever project it is filed under](../sessions/2026-12-28-paused-footer-other-project.md) - [`ses_d447e4b30ffeFTfT1bGTN6ZwN7`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d447e4b30ffeFTfT1bGTN6ZwN7): `GET /session/status` names only the pauses of its directory's project, so `6abfc3989b` takes the pause from the open session's own metadata when no status names it (`storedPause`, `sync.session.reported`).
- 2026-12-24 [A person's pause wins](../sessions/2026-12-24-pauses-picks-status-row.md) - [`ses_d6360f8c4ffeX1UrLr16ngUAVF`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6360f8c4ffeX1UrLr16ngUAVF) wrote `306c8eaa07` to `384f8d0d1f`. Known limits: with no engine running, the pause command takes over only restart pauses; a Stop during a plain `/unpause` works only through the stored marks.
- 2026-12-23 [Only a button unpauses, and a cut-off status message opens whole](../sessions/2026-12-23-status-row-messages.md) - [`ses_d5b131486ffeyEx1m2VCU5V2Gn`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d5b131486ffeyEx1m2VCU5V2Gn): the one-line footer of `caeb46d320` was the unpause control as a whole; `a267ba1298` leaves that to a `/unpause` button ([feature](./2026-12-23-status-row-messages.md)).
- 2026-12-17 [Unpause held the shared write lock for up to 78 s](../sessions/2026-12-17-unpause-write-lock.md) - [`ses_d793f6b2fffekdondqy2SVSZv2`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d793f6b2fffekdondqy2SVSZv2): `e013116e27` clears only the root's pause under the lock and releases inherited pauses afterwards, one short transaction each; a selection's history is read before the lock ([feature](./2026-12-17-pause-write-lock-bound.md)). Evidence: `pause.test.ts` 82 pass.
- 2026-12-14 [Refuse guarded inbox admission while paused](../sessions/2026-12-14-unpaused-admission-guard.md) - a trusted `unpaused` receipt guard refuses admission atomically under the writer lock while any pause or route park is set, so an answer can neither wake a paused session nor auto-lift a route park; advertised as `inbox.admission.unpaused-guard.v1` on `/global/health`.
- 2026-12-11 [Fence inherited pauses and their notices](../sessions/2026-12-11-pause-child-fence.md): `011a1a68f7` prevents a late child write or transcript notice after release or replacement, while leaving independent child holds alone.
- 2026-12-09 [Paused copies on m4max: orphaned inherited pauses, slim refusal](../sessions/2026-12-09-pause-orphans-slim-refusal.md) - [`ses_da68dd812ffehONKsx2weCsnSp`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_da68dd812ffehONKsx2weCsnSp): 14 subagents on m4max kept a pause inherited from roots no longer paused, and the root's unpause could not clear them; `f4ee781369` releases them. Evidence: `pause.test.ts` + `pause-refusal.test.ts` 66 pass, 2 fail (the same two transfer-home tests fail on the base).
- 2026-12-08 [Pause reported before its step's snapshot parts](../sessions/2026-12-08-pause-after-step-parts.md) - [`ses_dabb83922ffe7YZsKOQIzcMY2Q`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_dabb83922ffe7YZsKOQIzcMY2Q): a session transfer waiting for `paused` read the step before its step-finish snapshot and patch landed; `markPaused` now waits for the step's snapshot work, bounded at 2 minutes. Evidence: `cae7051a7d`, red/green `pause.test.ts`, vt-755 live check on m4max.
- 2026-12-01 [Paused background subagents survive engine replacement](../sessions/2026-12-01-parked-subagent-resume.md) - `2ef919ec85` separates parked waiters from active work and resumes the stopped children after replacement. Isolated two-engine evidence and the original vt-745 installs are in the session record.
- 2026-11-24 [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv) - one-line paused footer, `caeb46d320`. Damian pasted a footer that took three lines and asked: "it's not aligned well. shorten it, and then make it align well." opencode-tools `ee166e5fa` shortened the restart reasons for the same row. Evidence: `prompt-paused.test.tsx` 1 pass, tui typecheck clean; installed on desktop by vt-609, and Damian answered "Looks right" on 2026-11-26 (`qst_21467f4d5001WMU6k72r8klWUz`). The test renders a long reason at 80 columns, without deferred calls. No run of it against the old layout is recorded.
- 2026-11-19 [Manual unpause uses the composer selection](../sessions/2026-11-19-unpause-composer.md) - rewrite only the resuming prompt, with no extra turn or prompt. An omitted selection preserves automated behavior. The owning v1 engine advertises support via `sessionUnpauseSelection: true` on `/global/health`.
- 2026-11-18 [Atomic prompt admission and pause handoff](../sessions/2026-11-18-atomic-prompt-admission.md) - commit the hold with the prompt before acknowledging it. The regression runs unpause at acknowledgement while the admitting fiber is still blocked on its activity update.
- 2026-11-14 [`ses_e26c25ca4ffeYUicqdusaViOJa`](../sessions/2026-11-14-session-pause.md) - initial build of P1 and P2; installed on m4max as vt-486 together with the title fix.
- 2026-11-16 [`ses_e1c57d050ffe4t64XczrGAzjqs`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_e1c57d050ffe4t64XczrGAzjqs) - [pause identity guard](../sessions/2026-11-14-session-pause.md#follow-up-pause-identity-guard): 14 deterministic red reproductions, 73 green engine/HTTP tests, engine/SDK typechecks; source only, build/install handed to the parent.
- 2026-11-16 [`ses_e1ace8d28ffeR2WGjY311j34E8`](../sessions/2026-11-16-held-delivery-badges.md) - prompts held by a pause read PAUSED in the transcript ([feature](./2026-11-16-held-delivery-badges.md)). Evidence: `f2cd6fe8e3`, vt-514 on both hosts.
- 2026-11-16 [`ses_e19b13eecffe6sjiKlzQOQXiNl`](../sessions/2026-11-16-park-no-routable-account.md) - `Info.error` and the parked notice text for [no-routable-account parks](./2026-11-16-park-no-routable-account.md). Evidence: `54423dac1b`.
- 2026-12-17 [`ses_d776daa89ffeZOpD6q3Pw5bKdg`](../sessions/2026-12-17-status-block.md) - `GET /session/status` stopped reading every paused row's metadata per call (m4max: 66,464 calls in 7.1 h, 175 ms median, 553 event-loop blocks totalling 1,617 s).

## Current maintenance notes

- Fork-only seams an upstream bump must check: `runs` (unqueue), `drive`/`SessionRunState.ensureRunning`, `OwnerQuiescence`, the Send now refusal, and Vibeterm's metadata-block notice format.
- Regenerate the SDK with `./packages/sdk/js/script/build.ts`; never edit `packages/sdk/js/src/v2/gen`.
- The fork default `alt+p` is in `keybind-definitions.ts`; an upstream PR should default to `none`.
- Vibeterm counterparts: [pause-vt] [`ses_e26c2309cffe1Yhw092QXA2WWI`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_e26c2309cffe1Yhw092QXA2WWI) in opencode-tools, [pause-portal] [`ses_e26c1d3f0ffeBskpNm6KAvzMCq`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_e26c1d3f0ffeBskpNm6KAvzMCq) in Portal.
- The one-line footer (`caeb46d320`) belongs to the pause feature: keep or drop them together. `a267ba1298` made its `/unpause` a button and its reason a message that opens whole. [pr-queue entry 09](../pr-queue/09-session-pause.md) does not name it, so an upstream port should start from the current footer, not from `d634b67a9be`.
- Needs a v2 port (proposal phase P3), shaped by #63875 `soft`.
- Session sync (opencode-tools `mergeIncomingSessionMeta`) keeps the local value of every non-`vibeterm` key, so a machine that synced a pause before it was cleared keeps that stale copy; the owning machine is protected by the `null` tombstone. Propagating the clear needs a recency rule for `pause` in session sync.
