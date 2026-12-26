# A tool result can end the turn

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/wind-down-word`
- First local commit: `cac5ad1cfe`
- Current local commit(s): `cac5ad1cfe`
- Upstream base when introduced: `e351c93275` (`dev-nowaker`; upstream `v1` as merged there)
- Last checked against upstream: TBD
- Upstream: not filed.

## Original request

From the user's review of the [slot handover plan](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/research/2026-12-22-slot-handover.md), as relayed by coordinator [`ses_d6467fdc0ffeY32nimoecUgT9m`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d6467fdc0ffeY32nimoecUgT9m):

> the tool can internally abort the turn (which opencode would mark as incompelte/aborted), but we can fix it (or even introduce a new function in opencode where a turn can be ended successfully from inside a tool call in a plugin asking for it). i think vt restart tab tool could use those improvements

## Goals

- A tool returns `endTurn: true` with its result, and the turn is over: the result is stored, the model isn't called again, and the message counts as completed, not aborted.
- Any plugin or project tool can use it. Nothing in it is about Vibeterm.

## Non-goals

- MCP tools and calls inside a code mode script can't end the turn.
- No tool uses it yet.

## Rationale and constraints

- It counts only when the call is the only one in its step, because the model has to see every other result. Calls the provider ran itself don't count as calls here.
- It is ignored in a turn that owes structured output, whose caller would get none.
- The step's message finishes with `stop`, as readers of the history expect of an ended turn. A `stop` with a tool call otherwise still owes the model the result, so the ending call is marked in `metadata.engine.endedTurn`. Without the mark the loop would go on, also after a restart.
- The request is stored with the result itself (`metadata.engine.endTurn`), and the mark together with the step's finish. An engine that dies in between leaves enough for the next one: the loop ends such a turn before it asks the model again. If the engine died before the step was complete, the call counts as the step's only one, since nobody can know what the model still wanted to ask for.
- `metadata.engine` is the engine's own. A tool or a plugin that puts `endTurn` or `endedTurn` there ends nothing: both keys are taken out of what they supply (`TurnEnd.toolMetadata`).
- It is not `endsTurn` of an abort, nor the `ended` that abort or a rejection leaves on the step ([ended and cut turns](./2026-12-23-ended-and-cut-turns.md)). Those say that a person stopped work which must not come back; this turn finished, so its step has `finish: "stop"` and no `ended`. A rejection in the same step is looked at first.
- It is also decided before the retry in a new step and before the pause of a refused one. If the stream breaks after the ending call, that step has nothing left to ask the model.
- It is decided before the compaction that a full step asks for: that would be another model request, and the next prompt compacts first anyway.
- A subagent whose turn a tool result ended often says nothing itself. Its caller then gets that result as the answer (`BackgroundTask.outcome`), not an empty one.
- A prompt that arrived while the call ran is newer than the ended turn, so the loop answers it as a turn of its own.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `cac5ad1cfe` | 2026-12-26 | `endTurn` on a tool result, honored for a step's only call, also for a call that unpause runs and after a crash; a subagent's caller gets the ending tool's result when the turn has no text | `ToolResult.endTurn` in `packages/plugin/src/tool.ts`; `TurnEnd` in `packages/opencode/src/session/turn-end.ts`; `hasOutstandingTurn`, `turnAt`, `turnEndedBy` in `prompt.ts`; the end of `process` in `processor.ts`; `fromPlugin` in `registry.ts`; `outcome` in `background-task.ts`; `test/session/turn-end.test.ts` |

## Verification

- On m4max on 2026-12-26: `turn-end` 14 pass. The three crash tests put the rows back as they were when the result was stored, or let the second write fail; no process was killed.
- Against a scratch Meridian (`5e3b6332`) with its real session resume and a fake provider: the turn ended with `stop` after the tool's result, and the next prompt resumed the session. A replay from scratch after such a turn worked too.
- Not run yet on this base: type checks and the larger suites. Not shown: real Claude.

## Timeline

- 2026-12-26 rebuilt as one commit, `cac5ad1cfe`, from the unlanded `feat/session-wind-down`.
- 2026-12-22 built by `ses_d61397930ffeCRDTK1d1Eim3W8` for coordinator [`ses_d6467fdc0ffeY32nimoecUgT9m`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d6467fdc0ffeY32nimoecUgT9m).
