# Work a person ended stays ended, and work a pause cut goes on

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `canceled-work-followups` (on `adde38c8a4`)
- First local commit: `095c6b0edf`
- Current local commit(s): `095c6b0edf`, `a557bc9144`, `4aa860bab2`, `a55914554e`, `4d6066c237`, `5a5539009f`, `826cbbf56a`, `96b4b87c69`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

TBD - no request of the user names this. It came out of the reviews of [the match rule](./2026-12-22-queued-prompt-match.md) and [the takeover](./2026-12-22-compaction-prompt-takeover.md); the forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) approved the two stored fields.

## Release note

- After you reject a permission, a prompt for another model goes there at once. Before, the old model first got a request to go on with the rejected work, without your prompt.
- Work you rejected or interrupted no longer comes back by itself through a compaction that a later message needs.
- A turn that `/compact` and a pause cut together goes on after the unpause.
- A prompt is no longer lost when it is held while an ended turn saves its snapshots, or when opencode is killed during the summary of canceled work.
- A `/compact` sent right after ESC always runs.
- API: `POST /session/{id}/abort?endsTurn=true` says that a person wants the turn to end.

## Rationale and constraints

- A finished step of tool calls without an error is what a running turn, a rejected one, a canceled one and a killed one all leave behind. So each fact is stored where it happens, and a missing field means "not known" and changes nothing: sessions stored before this behave as before.
- `ended` on the assistant message: "reject" from the processor and from a deferred call rejected after an unpause, "cancel" from the end of a canceled run whose last step has no error. On the message it survives forks and compactions.
- `ended: "cancel"` needs proof that somebody wanted the turn to end. A shutdown, a tab restart that ends the process and a moved session have the cause `dispose`; a pause interrupts nothing. The TUI's interrupt and revert count. An API abort counts only with `endsTurn=true`, as a forced restart and the stuck-session recovery use the same route to go on with the turn. The exact-abort route refuses unknown fields on older engines, so it never marks. An ESC that Vibeterm types into a pane cannot be told from a person's; a wrong mark there costs only the automatic "Continue".
- `cutTurn` on the pause: `stoppedAt` is also set by a run that only found the pause, as `/compact` on a paused idle session does.
- Input that cannot move behind a summary, an approved action's outcome, still gets a continuation: nothing else would have it answered.
- Neither field is sent to the model, so no cached prefix changes.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `095c6b0edf`, `4d6066c237` | 2026-12-22 | A cancel marks the compactions it covers | `pendingCompactions` in `packages/opencode/src/session/compaction-continuation.ts`; `markCanceled` in `abort.ts` |
| `a557bc9144`, `a55914554e` | 2026-12-22 | A prompt behind an unread continuation stays out of the summary after a kill | `behind` in `runLoop`, `packages/opencode/src/session/prompt.ts` |
| `4aa860bab2` | 2026-12-23 | An unpause has an ended run go again | `unpause` in `prompt.ts` |
| `5a5539009f` | 2026-12-23 | `ended` and `cutTurn` | `Assistant` in `packages/schema/src/v1/session.ts`; `Info` in `packages/schema/src/session-pause-event.ts`; `hasOutstandingTurn`, `turnAt`, `stopForPause` in `prompt.ts` |
| `826cbbf56a` | 2026-12-23 | OpenAPI snapshot | `packages/sdk/openapi.json` |
| `96b4b87c69` | 2026-12-23 | An unpause's mark ends with a canceled run | `dropTakingUp` in `prompt.ts` |

## Verification

- On m4max: `prompt.test.ts` 243 pass; compaction and message-v2 127; pause and approved-action 97; run-state and exact-owner-fence 47 (all on `96b4b87c69`). On `5a5539009f`: pause-refusal and async-snapshot 14, processor-effect and live-events-processor 23, httpapi-session and httpapi-exact-abort 84. `bun typecheck` clean in `packages/opencode`.
- Seven rules of `5a5539009f` were taken out one at a time; each made the test for it fail.
- Older readers, run: the installed `1.19.6-vt-1066` opened a database with both fields, listed the messages, kept the session paused, held a prompt and answered it after the unpause. Vibeterm's `_lib/session-pause/record.ts` reads such a pause as paused.
- Manual surface: not yet tried in a real tab.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - built.

## Current maintenance notes

- Portal's stop button and `vibeterm_abort_turn` should send `endsTurn=true` when a person asked. Until then their aborts between two steps stay unmarked.
