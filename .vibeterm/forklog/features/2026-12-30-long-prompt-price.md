# A long prompt is priced by the model's own rates, and a fast one by fast rates

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/long-prompt-price`
- First local commit: "a long prompt is priced by the model's own rates", the commit below this entry
- Current local commit(s): the same
- Upstream base when introduced: `9d54ab71f0` (fork)
- Last checked against upstream: TBD

## Original request

From `ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2026-12-30:

> so that the generic step at 200,000 tokens never applies to a model whose own tiers start elsewhere, with a red test. If the catalog's fast rate is wrong, say where it comes from.

## Goals

- A model whose own tier starts at 272,000 tokens keeps its short-prompt rates up to there. Before, the rates for long prompts applied from 200,000.
- `-fast`, `-flex` and `-ultrafast` cost as much more or less than the model for a long prompt as for a short one. Before, all of them cost what the regular model costs there.

## Non-goals

- Costs already stored.
- A mode the catalog gives no price at all (`gpt-6.2-sol-ultrafast`, `gpt-6.2-astra-ultrafast` on 2026-12-30). It is still priced as the regular model.
- Tiers of a model that a config defines or changes. The config merge in `provider.ts` keeps only its short-prompt rates.

## Rationale and constraints

- models.dev repeats a model's own tier as `context_over_200k`, whatever size the tier starts at. On 2026-12-30 no model had that field without a tier, 196 had it with a tier at 200,000 and 706 with a tier elsewhere, always at the tier's rates.
- models.dev lists only short-prompt rates for a mode. OpenAI's price page for `gpt-6.2-sol` says fast costs twice Standard "for the same context length", and that above 272,000 input tokens the whole request costs double for input and cache and 1.5 times for output.
- The factor is taken per rate, because fast is not always twice as much (`gpt-5.5`: 2.5 times). If the catalog ever lists a mode's own tiers, those are used as they are.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| "a long prompt is priced by the model's own rates" | 2026-12-30 | `experimentalOver200K` counts only for a model without tiers | `costInfo` in `getUsage`, `packages/opencode/src/session/session.ts`; `cost` in `packages/core/src/plugin/models-dev.ts` |
| the same | 2026-12-30 | A mode's rates for long prompts follow from the model's | `modeCost` in `packages/core/src/models-dev.ts`, used by `fromModelsDevProvider` and the core plugin |

## Verification

- `bun test test/session/compaction.test.ts`: 92 pass, 1 skip. `test/provider/provider.test.ts`: 139 pass. `packages/core`: `test/plugin/models-dev.test.ts`: 2 pass. The changed and new expectations failed before the change.
- The catalog of 2026-12-30: all 73 modes of a model with tiers keep their factor in the long-prompt rates.
- Two existing tests expected the old prices and were changed: the 200,000 step for a model with a tier at 500,000, and a mode with the regular model's long-prompt rates.
- Manual surface: none yet. No prompt above 200,000 tokens was sent to a model for this.

## Timeline

- 2026-12-30 `ses_d4b719946ffe8C0A0RwZsBsRQc` - built.
