# One-turn agent, model and variant in prompt options

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `one-turn-profile` (stacked on `feat/composer-lists-and-options`, which holds `per-turn-options`)
- First local commit: `bab9d83403`
- Current local commit(s): `bab9d83403`, `09763b4713`, `327ee6300b`, `4edceaa57b`
- Upstream base when introduced: TBD
- Last checked against upstream: TBD

## Original request

Damian, relayed by coordinator `ses_d887e9c9affebQndlW8hi6e2s4`:

> Portal's composer gets an advanced-options button (priority, auto-switch, auto-return, model/agent for this one prompt).

## Goals

- A prompt can name an agent, model and variant for its own turn only, in `promptOptions`.
- The session's own agent and model are unchanged afterwards, for every client: a second tab, Portal on another device, after a transfer, a compaction, a resend or a successor.

## Non-goals

- A TUI control to pick a one-turn model. The TUI only skips one-turn messages when it follows the session's selection.

## Rationale and constraints

- A prompt's top-level `agent`/`model`/`variant` are the session's choice: the engine writes them to the session row (`setAgentModel`) and clients adopt the newest user message's. Portal's client-side marking failed 9 oracle rounds because the mark did not survive other clients, transfers, compaction, resend or successors.
- The mark is the stored user message's `promptOptions`, so it travels with the message. No parallel field.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `bab9d83403` | 2026-12-15 | `promptOptions.agent/model/variant` run the turn; selection readers skip one-turn messages | `SessionV1.PromptOptions`, `MessageV2.isOneTurn`, `SessionPrompt.createUserMessage`, `currentModel`, `applyResumeSelection`, TUI `lastSelectionMessage`, ACP `restoreFromMessages` |
| `09763b4713` | 2026-12-30 | An unpause that moves a one-turn prompt OMO gave a child saves the choice for the session | `applyResumeSelection` |
| `327ee6300b` | 2026-12-30 | OMO's continuation of a background task (`omoInternal` in its part's metadata) is machine input, not derived input | `isMachineInput` in `packages/core/src/v1/derived-input.ts` |
| `4edceaa57b` | 2026-12-30 | The same continuation is nobody's words, so it no longer puts off an optional compaction; a summary still keeps it whole | `senderOf` in `sender.ts` |

## Verification

- `bun test test/session/auto-switch-v1-matrix.test.ts test/session/compaction.test.ts` (packages/opencode) - 79 pass, 0 fail; the new matrix case runs a one-turn GPT prompt in a Claude session, checks the session row stays on Claude, and the next plain prompt answers on Claude.
- `bun test test/session/prompt.test.ts test/acp` (packages/opencode) - 259 pass, 1 fail ("concurrent loop callers get same result", 107 s under load); the same test alone passes on this branch (7 s) and on the base 976f19842a (9 s).
- `bun test test/routes/session/adopt-latest-selection.test.tsx test/prompt-control.test.ts` (packages/tui) - 48 pass, 0 fail; the new case fails with the skip disabled.
- `bun typecheck` in packages/opencode and packages/tui - clean.
- 2026-12-30, on `9d54ab71f0`, packages/opencode: with only its own fix taken out, each fix has a new test that fails; the cases for a person's one-turn prompt, a person's answer and the uncut summary text are controls and pass either way. With the fixes, `pause` 273 pass, `prompt` 651 pass and 1 skip, `compaction` 93 pass, `auto-switch-v1-matrix` and `next-turn` 158 pass, `summary-request` and `background-notice` 96 pass, 0 fail; `bun typecheck` in packages/core, packages/opencode and packages/tui - clean.

## Timeline

- 2026-12-15 `ses_d8872c791ffehsT555OVZ9EzO3` - initial build.
- 2026-12-19 [`ses_d704963e6ffeyPsW2cERRgHmTq`](../sessions/2026-12-19-next-turn-landing.md) - landed on `dev-nowaker` inside `next-turn-admission`; the plugin `TuiPromptOptions` type narrowed to what the composer keeps (`26ea86eb47`).
- 2026-12-19 [`ses_d71ec0aeeffey7ILFyfdD3I4Q5`](../sessions/2026-12-19-next-turn-override.md) - a one-turn turn on another route neither takes nor ends the standing auto-switch alternate (`668590b0fe`); a one-turn input never counts as the input that wrote the session row (`e3cec4d1ec`); a pending next-turn override is stored as the input's one-turn `promptOptions`.
- 2026-12-25 and 2026-12-30 [`ses_d5c9230c6ffex3nvkIMjBWedmH`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d5c9230c6ffex3nvkIMjBWedmH) - `09763b4713`, `327ee6300b` and `4edceaa57b`, written for OMO's subagents on loaner tiers as `33f188efd9`, `7c92c56bb8` and `83e7141747` on branch `one-turn-delegated-work`, then carried onto `stop-before-run`, where the machine-input question had moved to `derived-input.ts`.

## Current maintenance notes

- The log line `applying one-turn prompt profile` in `createUserMessage` is a contract: Vibeterm's `_lib/opencode-binary/one-turn-profile.ts` scans the binary for it to advertise `prompts.options` version 2. Keep the text when moving it.
- Regenerate the SDK with `bun run build` in `packages/sdk/js` after a schema change.
- OMO (branch `subagents-follow-tier`) continues a child with one-turn `promptOptions`. It needs `09763b4713`, `327ee6300b` and `4edceaa57b` live first: it reads the stored model as somebody's choice, and it marks a background continuation only in the part's metadata. Without that OMO half they change nothing visible; OMO's marked background notices are another case.
- Open, P3: a manual compaction that interrupts a background continuation goes on with the profile of the newest input that is no machine's (`continueAs` in `compaction.ts`), which can be older than the interrupted turn's one-turn route. Found in review; not changed.
