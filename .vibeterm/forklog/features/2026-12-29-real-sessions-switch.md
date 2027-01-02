# Real sessions move to the other provider when an account pool runs out

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/auto-switch-last-account-moves` (on `3220680687`; holds `feat/auto-switch-early-move` and `switch-own-steps`)
- First local commit: `ae627b1a14`
- Current local commit(s): `ae627b1a14`, `0f19453e0a`, `de8f935de6`, `f6ec388322`; on `fix/task-while-switched`: a session away starts subtasks, the size check counts the system text once, and a subtask on its caller's model (`f21fffa605`); `4af24d9e0d`
- Upstream base when introduced: fork only, the automatic switch is ours

## Original request

A live test of the automatic switch on 2026-12-29 parked the session that had used up the last account. A measurement over 120 real sessions then showed that hardly any could move: 2 of 65 Claude sessions and coordinators. The coordinators `ses_d63d4bd4cffe1wuhnRs1HsBQAu` and `ses_fe8a27c6effe6KEx3TRNvOLgUo` asked for it before the strategies are switched on.

## Release note

- The session whose own request used up the last account switches in the same turn instead of pausing.
- Sessions with pictures, lazily loaded tools or a step left over from a killed OpenCode can switch.
- A prompt waiting for the same model no longer keeps the one before it from switching.
- If the other provider is only busy at the first request, the turn goes on there after a retry instead of ending with an error.
- A session on the other provider can start subtasks, and a subtask switches by itself whatever model it was started on.

## Rationale and constraints

- An account did take the request that used it up, so Meridian can't prove that nothing was sent. The step is sent once more, never after output or a tool call and never on a pinned account. Meridian then refuses before any account sees it, with proof.
- Meridian also says no for the other side when its reading is only old, and being asked makes it read again. It is asked a second time after two seconds where a session would leave: a move that was refused and an early one. The way home asks once, since the session works on where it is.
- `latestInputIsCurrent` lets a newer prompt for the same model wait. Before, a parked session that got another prompt could never move, and with `queued_prompts: "turn_end"` a session away paused at its next step.
- `cannotCross` refuses a picture or PDF only when the model takes none. The provider's own tool search stays behind, as it only loaded definitions there; other hosted tools still block. A provider's own steps go back to it unchecked.
- The size check counts a picture as 4,096 tokens, also inside a tool result, and a PDF by its bytes. It recognizes a picture by its media type, not by its key. A deferred tool counts by name and description. The 4,096 tokens are an estimate made for pictures of 512 pixels; what large ones cost either provider is not measured.
- Away, `task` is offered when both agents and the session may start one outright, the rule every other tool has. A subtask gets its power from its own agent, at home too, so nothing more is possible away. `execute` and `plan_exit` stay out.
- Meridian `07a14fc4` proves `managed_pool_blocked` for ChatGPT as well: no account is out of capacity for certain, but its routing keeps all of them out. It moves a session as the other two reasons do. Every proof from ChatGPT needs the response marker.
- Away, the same input is sent again only while nothing came of it: text or thinking that had begun ends the turn with the provider's error instead of being said twice. A step whose tools ran goes on in a new step, as at home, except in the first request after a move, there or back. That one is sent once (`singleDispatch`), so a connection lost after a tool ran ends the turn with the provider's error.
- A session whose account is pinned never leaves early and is not asked again for proof. The pin is the header `x-meridian-profile`, whether the model, the provider or a plugin sets it (`homePinned`). The policy sees only names.
- Whatever changes sides keeps to what its own agent may do outright, also when only the model changes, as for a subtask. Where a rule says "ask", the tool is missing or the call is denied, and the turn goes on.
- A subtask keeps its agent and may switch although its model is not the one its agent registers: the model was its caller's choice. OMO's categories nearly always give Sisyphus-Junior another one. For a main agent the rule stays.
- A main agent may leave Claude from any effort of the model it registers, or from none. It may leave GPT-6.2 Sol from medium, high, xhigh or max; at low or without an effort it stays (`QUALIFIED_SOL_EFFORTS` in the policy, `REVERSE_SOL_VARIANTS` in OMO). It lands on exactly the registered pair of the other side. At home nothing changes: the session comes back to the model and effort it had. OMO's `prepare` hook has the same rule from its branch `fix/auto-switch-any-effort`; until that is installed it still refuses.
- A finished answer from the other side turns a move that failed at first into a good one. Before, such a session never came home.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `ae627b1a14` | 2026-12-29 | The last account, the second question, waiting prompts | `askedForProof` and `latestInputIsCurrent` in `packages/opencode/src/session/prompt.ts`; `probeAgain` in `packages/opencode/src/provider/meridian-routing.ts` |
| `0f19453e0a` | 2026-12-29 | Pictures, deferred tools, leftovers of a killed engine | `cannotCross`, `checkBudget`, `withoutForeignReasoning` in `auto-switch-transcript.ts`; `auto-switch-image.ts` is gone |
| `de8f935de6` | 2026-12-29 | A move that failed at first can come home | end of the run in `prompt.ts` |
| `f6ec388322` | 2026-12-29 | A busy provider at the first request away | `attempt.outcome === "unavailable"` in `prompt.ts` |
| `c87864463b`, `d6fefddd05`, `f21fffa605` | 2026-12-29 | Subtasks away; the system text counted once; subtasks on a model of their caller's choice | `exposed` in `packages/opencode/src/session/tools.ts`; `checkBudget`; `authorizeAgent` in `auto-switch.ts` |
| `b71f9fb399` | 2026-12-29 | ChatGPT's pool can be kept out by its routing too, as Claude's | `reason` in `packages/opencode/src/provider/meridian-refusal.ts` |
| `3f796fec69` | 2026-12-29 | What the outside review found: no answer twice, pins, the ceiling for the same agent | `away` in `processor.ts`; `homePinned` and `sourcePermission` in `prompt.ts` |
| `4af24d9e0d` (branch `fix/auto-switch-any-effort`) | 2026-12-29 | Any effort of the registered model may move | `authorizeAgent` in `auto-switch.ts` |

## Verification

- `auto-switch-v1-matrix.test.ts` 125, `auto-switch-transcript` and `auto-switch-budget` 52, all pass. The new cases run for both providers and fail without their change.
- The same 120 sessions, by the engine's own check at the start of their newest turn: all 11 coordinators and 58 of 60 other Claude sessions can move with OpenCode's limit for GPT-6.2 Sol (922k input). That limit is the real one: ChatGPT served requests of up to 920,178 input tokens. The 500k window Meridian names comes from Codex's model list.
- Against the real Claude and ChatGPT through mini's Meridian, in real tabs with Oh My OpenAgent, on copies of a coordinator (with a summary, 361k tokens on Claude), a worker (summary, 6 pictures from tools) and a subtask (26 shortened outputs). Claude's refusal came from a gate in front of it. Away: two and four tool calls in one turn, a tool found by search. Mid-turn: Claude's first call and ChatGPT's next three in one answer. Home: Claude named the numbers ChatGPT had drawn. `/compact` away went home and ran there. A busy answer was injected once. Away, the coordinator started a subtask; Claude refused it, it moved by itself, and its number came back. Sisyphus without an effort and at medium, and Hephaestus at high, went over and came home to what they had.
- The refusal of the last account itself: real Meridian with a stand-in for Anthropic, same day.

## Timeline

- 2026-12-29 [`ses_d4b714b1cffeSeSjHxXuOKHhQg`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d4b714b1cffeSeSjHxXuOKHhQg) - written.

## Current maintenance notes

- Away, every tool whose rule isn't a plain allow is left out (`ceiling` in `packages/opencode/src/session/tools.ts`).
- `latestInputIsCurrent` compares only the newest waiting prompt, and of it only provider and model. One in between that names another model, or another agent or effort, does not hold the move back.
- A history too long for the other side waits at home. It can't be compacted while its own provider is closed.
- A ChatGPT session at low, or without a set effort, still can't leave. Without one Meridian proves no refusal; low is not among the efforts the policy lets go.
