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
- A newer message replaces the whole pick; without a variant, none is chosen. Only the message a `!command` leaves behind is skipped.
- A one-turn agent, and a command with an agent or model of its own, keep their own variant when the sender is at Default.

## Non-goals

- Neither the session's row nor `model.json` tells that Default was picked: both say `default` without a pick too. After a restart only the session's newest message tells.
- An agent nobody set a model for in a session follows the model last picked for it anywhere, as before.

## Rationale and constraints

- Two attempts on `spawn-default-by-name-draft` (`2f0a0c1750`) kept Default in a set beside the prompt, and could send it for a prompt nobody chose it for.
- The forks coordinator approved the eight points of this shape on 2026-12-25.
- Home keeps its pick only if it was changed there and not yet sent. Otherwise it goes on with what the last session was on, as before.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| the commit that added this file | 2026-12-25 | a pick per screen, Default by name, the engine's two rules, a mark on the message of a `!command` | `enter`, `capture`, `start`, `unsend`, `adopted` and `model.variant.submitted()` in `packages/tui/src/context/local.tsx`; the adopting effect and `submitInner` in `component/prompt/index.tsx`; `isShellInput` in `packages/core/src/v1/derived-input.ts`; `createUserMessage`, `command` and `shellImpl` in `packages/opencode/src/session/prompt.ts` |

## Verification

- Written, not typechecked or tested yet when this was written. Tests: `packages/tui/test/routes/session/adopt-latest-selection.test.tsx`, `test/component/prompt-variant.test.tsx`; `packages/opencode/test/session/{prompt,next-turn}.test.ts`.

## Timeline

- 2026-12-25 `ses_d8364b730ffe2xuuSleKn2rg0g` - built on `default-by-name`.

## Current maintenance notes

- `local.enter()` runs at the top of the prompt's adopting effect, before anything there reads the pick.
- A turn at Default does not auto-switch, like one without a variant.
