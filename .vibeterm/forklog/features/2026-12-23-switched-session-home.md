# A session back from an automatic switch is ordinary again

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `switch-home-again` (on `5b04f34737`, after `retry-followups`)
- First local commit: `eec48aa52b`
- Current local commit(s): `eec48aa52b`, `4aa2563663`, `a2e023a176` (the last two were `303bfa714e` and `6dbc2e9fdd` on the branch)
- Upstream base when introduced: fork only, the automatic switch is ours

## Original request

Follow-up of [failed calls and the automatic switch](./2026-12-23-auto-switch-failed-calls.md): a session that switched once could never be compacted on its own route again. A probe showed more: it also paused at nearly every tool call, for good. The forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` made it a P1.

## Release note

- After an automatic switch and back, a session runs tools and compacts as if it had never switched.

## Rationale and constraints

- `projectHistory` followed the switch record, whatever its state, and nothing deletes that record. The portable history leaves out all reasoning and refuses an open tool chain that may need it. Back home, a Claude session paused after each tool call, a GPT session after each one it had reasoned for.
- The portable history is now sent only while the other provider serves the session (`sticky`). Back home, and for the return itself, the ordinary history goes out. The other provider's reasoning is left out of it, its text and calls stay.
- The request is the one the session would have sent without a switch, but for the steps made away. A test compares the two.
- Compaction pauses the session only while the other provider serves it.
- The return no longer needs the budget check of a portable request. If the history does not fit, the size check before the return still pauses the session, as before.
- The switch record stays after the return: `turnID` keeps a turn from switching twice, `autoReturnedTurnID` delays the next return after one that failed, and its presence tells that the history can hold steps of the other provider. A later turn can switch again.
- A prompt behind a compaction request paused at every turn while away, since only a turn without tasks could return. Now one whose only tasks are compactions can. The return is recorded before the compaction starts. A plain `/compact` names no effort, which already ended the switch.
- A return while a tool runs is recorded at once, so it can't wait for the turn to end. A Claude model with manual thinking refuses to go on from a tool call without it. If the tool calls the turn goes on from include one of the other provider, requests go out without the `thinking` field until a step has reasoning again. Adaptive thinking is not touched.
- Whether to leave reasoning out is read from the session's record. `AutoSwitch.inspect` answers nothing in an engine that doesn't own the session.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `eec48aa52b` | 2026-12-23 | Ordinary history and compaction back home | `projectHistory`, `requestMessages` and the two `sticky` checks in `runLoop` in `packages/opencode/src/session/prompt.ts`; `withoutForeignReasoning` in `auto-switch-transcript.ts`; `preferredReturn` in `llm.ts` |
| `4aa2563663` | 2026-12-23 | Review follow-ups: compaction behind a prompt, manual thinking, record from the session, models outside the switch, summary request | `hasSwitched`, `recordReturn` and `returnRoute` in `runLoop` |
| `a2e023a176` | 2026-12-23 | Manual thinking left out only after a tool call of the other provider | `continuesForeignCalls` in `auto-switch-transcript.ts`, `withoutManualThinking` in `llm/request.ts` |

## Verification

- `auto-switch-v1-matrix.test.ts` (`back from a switch`), each for a Claude and a GPT session: a tool call with reasoning, a compaction, the comparison with a session that never switched, and a second switch.
- Taking out a rule makes a test for it fail.
- The older test of the return to Claude asserted that Claude's own reasoning was missing and its call ID replaced. It now expects both as they were.
- On m4max after the rebase: with both commits: `auto-switch-v1-matrix` and `pause` 156 pass, `prompt` and `compaction` 367, `message-v2` and `processor-effect` 88, `processor-meridian` and `auto-switch-transcript` 82, `auto-switch-inheritance` and `llm` 41; `bun typecheck` clean. Fake providers only.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.

## Current maintenance notes

- Since [a switched turn goes on after its own tool calls](./2026-12-25-switched-turn-goes-on.md), a session sends the same form of history away and at home. The portable history described above is gone.
