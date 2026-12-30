# Default picked in the prompt is the model's default

## Identity

- Status: in review, not landed
- Integration branch: `dev-nowaker`
- Development branch(es): `default-by-name`, on `spawn-row-restart-hint` merged with `open-keeps-bump`
- First local commit: the commit that added this file
- Current local commit(s): the same
- Upstream base when introduced: `e351c93275` (`dev-nowaker`, vt-1398)
- Last checked against upstream: not checked

## Release note

- Picking Default for the variant now runs the model at its own default, also with an agent that is set to another one. Each session keeps its own agent, model and variant while you look at another.

## Goals

- A prompt without a variant gets the agent's own, so Default picked in the prompt meant the agent's effort. A picked Default is now sent by name, as `"default"`, and never for a prompt nobody picked it for.
- A pick is one value: agent, model and variant. Each session has its own, and the home screen has one; it survives a switch to another session, an unsent draft and a refused send.
- The pick is copied once, when the prompt is sent. The session a home prompt starts goes on with exactly that copy, whatever is picked meanwhile.
- A newer message replaces the whole pick; without a variant, none is chosen. The message a `!command` leaves behind is skipped, and so is a machine's message that repeats the choice before it: whether a message chose something is the engine's own rule (`choseProfile`).
- A one-turn agent, and a command with an agent or model of its own, keep their own variant when the sender is at Default.

## Non-goals

- Neither the session's row nor `model.json` tells that Default was picked: both say `default` without a pick too. After a restart only the session's newest message tells.
- An agent nobody set a model for in a session follows the model last picked for it anywhere, as before. An unsent pick is the exception: it keeps the model it showed when its screen was left.

## Rationale and constraints

- Two attempts on `spawn-default-by-name-draft` (`2f0a0c1750`) kept Default in a set beside the prompt, and could send it for a prompt nobody chose it for.
- The forks coordinator approved the eight points of this shape on 2026-12-25.
- Home keeps its pick only if it was changed there and not yet sent, however often it is left. Otherwise it goes on with what the last session was on, as before.
- Only history that loads for the first time can be older than the row. A session started from home has none, so its first message from elsewhere already counts.
- Picks of deleted sessions are dropped, and of the others the 100 opened last are kept, besides every unsent one.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| the commit after it | 2026-12-25 | first load of a history told from a new message, home's unsent pick across visits, the engine's rule for what chose something, old entries dropped | `Adopted.loaded`, `opened` and `unsent`; `lastSelectionMessage`; `isMachineInput` and `sameStamp`, moved to `packages/core/src/v1/derived-input.ts` |
| the commit that added this file | 2026-12-25 | a pick per screen, Default by name, the engine's two rules, a mark on the message of a `!command` | `enter`, `capture`, `start`, `unsend`, `adopted` and `model.variant.submitted()` in `packages/tui/src/context/local.tsx`; the adopting effect and `submitInner` in `component/prompt/index.tsx`; `isShellInput` in `packages/core/src/v1/derived-input.ts`; `createUserMessage`, `command` and `shellImpl` in `packages/opencode/src/session/prompt.ts` |

## Verification

- 2026-12-25, one file at a time on mini: `adopt-latest-selection` 60, `prompt-variant` 5, `set-profile` 4 and the TUI's `next-turn` 11 pass. The full typecheck and the wide run had not run when this was written. Tests: `packages/tui/test/routes/session/adopt-latest-selection.test.tsx`, `test/component/prompt-variant.test.tsx`; `packages/opencode/test/session/{prompt,next-turn}.test.ts`.

## Timeline

- 2026-12-25 `ses_d8364b730ffe2xuuSleKn2rg0g` - built on `default-by-name`.
- 2026-12-25 `ses_d8364b730ffe2xuuSleKn2rg0g` - moved onto `open-keeps-bump` at `a4557800b1`, whose rule for a missing agent or model now also covers a picked Default.

## Current maintenance notes

- `local.enter()` runs at the top of the prompt's adopting effect, before anything there reads the pick.
- A turn at Default does not auto-switch, like one without a variant.
