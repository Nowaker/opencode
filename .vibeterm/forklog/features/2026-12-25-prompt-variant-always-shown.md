# The prompt always names the variant it runs with

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `prompt-info-line`
- First local commit: `df4a209149`
- Current local commit(s): `df4a209149`, `731ce1ee78`, `0512d5fa9d`
- Upstream base when introduced: `e351c93275` (`dev-nowaker`, vt-1398)
- Last checked against upstream: `e351c93275`

## Original request

> also, i noticed that sometimes, when session or new prompt loaded, i don't see the selector for variant. maybe if variant is set to default, it won't show up? it's a bug. (it shows only after i do ctrl-alt-shift-v and select variant explicitly)

(Damian, 2026-12-25 00:08Z.)

## Goals

- A model with variants always has one named under the prompt, and a click on it opens the picker.
- It is the one the next prompt runs with: the picked one, else the agent's own when the agent is pinned to this model, else `default`.
- Dimmed when nobody picked it, highlighted as before when somebody did.
- The line names the session's own agent, model and variant, which is what a click on them edits. A waiting next-turn override is named by Advanced alone, which keeps `≡ …` when there is no room for more. Painting the override on the line was built and taken back (`da985996fd`): the pickers then edited another model than the one shown, and Vibeterm's loader could take the override for the session's choice.
- An Enter pressed on the instant screen is not sent on another default variant than the screen named: it gets the existing "Not submitted: agent/model/variant changed".

## Non-goals

- Showing it is not picking it: `model.json`, the prompt request, `api.prompt.profile()` and the startup selection carry a variant only when one was picked, as before.

## Rationale and constraints

- The line showed only `local.model.variant.current()`, which is empty until somebody picks a variant.
- The engine applies the agent's own variant to a prompt that names none only when the agent's model is the prompt's (`createUserMessage` in `opencode/src/session/prompt.ts`); `shown()` follows that rule.
- After a turn that ran on the agent's own variant, the engine stores that variant on the message and the TUI follows it, so from then on the line shows it highlighted. Nothing records whether a person chose it.
- `model.json` is read synchronously, before the first frame, unless it is over 1 MB or not a regular file; then it is read later, as before, and the line names no variant until it is. A pick made during such a late read can be overwritten by the file, as it always could. Always read asynchronously, the line was drawn for a frame without the picked variant when the instant screen handed over (2 of 3 warm starts).
- The line's parts no longer shrink into each other: in a terminal too narrow for them it is cut at its end, on the instant screen too. Squeezed, it read `Claude Opus 5.6 Anthr·phigh` at 44 columns.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `df4a209149` | 2026-12-25 | the shown variant, its startup cache field and the instant frame | `local.model.variant.shown()` in `context/local.tsx`; `shownVariant` and `sameDefaultVariant` in `component/prompt/index.tsx`; `Selected.defaultVariant` in `instant/cache.ts`; `paintPrompt` in `instant/frame.ts`; `readSmallJsonSync` in `util/persistence.ts` |
| `731ce1ee78` | 2026-12-25 | The line names the session's own agent, model and variant again, not a waiting next-turn override, whose parts opened the pickers of the session's choice | the prompt's info line in `component/prompt/index.tsx` |
| `0512d5fa9d` | 2026-12-25 | A `model.json` that is read late (over 1 MB, or not a regular file) is loaded as before, with its known race. Merging picks into it, as `731ce1ee78` did, could throw on a damaged entry and leave the model state unready | `context/local.tsx` |

## Limits

- Auto-switch picks another route only once the turn starts, so the line names the preferred one.
- The early-Enter comparison does not cover a waiting next-turn override.

## Verification

- `packages/tui`: `test/component/prompt-variant.test.tsx`, `test/instant` - failed before the change, pass after it. `test/routes/home-layout.test.tsx` compares the line with the instant screen's from 100 down to 24 columns.
- Real terminal (scratch homes, throwaway tmux socket, screen sampled every 15 ms from launch): an agent pinned to its model at `high` shows no variant on the old build and a dimmed `high` from the first frame on the new one, unchanged through the handover on the home screen and in a session.

## Timeline

- 2026-12-25 `ses_d8364b730ffe2xuuSleKn2rg0g` - built on `prompt-info-line`.

## Current maintenance notes

- Install opencode-tools `feat/prompt-info-line` first, or together with this. Its loaders cut the `≡ Advanced …` end off the line they copy from the hidden OpenCode; older loaders show it twice. The new loaders read an older OpenCode's line as well.
- `8ee3cce551` (`advanced-control-model-defaults-r3`, not on `dev-nowaker`) sends a picked "Default" as `"default"`, which keeps the agent's own variant from applying. On that merge `local.model.variant.shown()` must name `default` whenever `variant.submitted()` is `"default"`, before it looks at the agent.
