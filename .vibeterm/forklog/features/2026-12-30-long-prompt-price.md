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

- `gpt-6.2-sol-ultrafast` and `gpt-6.2-astra-ultrafast`, which the catalog lists without a price, cost what OpenAI's page says: 3 times the model's price through February 28, 2027, 6 times from March 1, Pacific time. Before, they cost what the regular model costs.
- A model that a config only renames or adjusts keeps the catalog's rates for long prompts. A price in the config replaces the catalog's as a whole, and its `context_over_200k` now counts. OpenCode v2 does the same (`packages/core/src/config/plugin/provider.ts`).
- A price in the config can have `tiers`, as in the catalog. Before, a config file lost them without a word, and only a plugin that changes the loaded config could set them, as Vibeterm's generated providers do.

## Non-goals

- Costs already stored.
- A mode the catalog gives no price, other than the two ultrafast ones below. It is priced as the regular model.

## Rationale and constraints

- models.dev repeats a model's own tier as `context_over_200k`, whatever size the tier starts at. On 2026-12-30 no model had that field without a tier, 196 had it with a tier at 200,000 and 706 with a tier elsewhere, always at the tier's rates.
- models.dev lists only short-prompt rates for a mode. OpenAI's price page for `gpt-6.2-sol` says fast costs twice Standard "for the same context length", and that above 272,000 input tokens the whole request costs double for input and cache and 1.5 times for output.
- The factor is taken per rate, because fast is not always twice as much (`gpt-5.5`: 2.5 times). If the catalog ever lists a mode's own tiers, those are used as they are.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| "a long prompt is priced by the model's own rates" | 2026-12-30 | `experimentalOver200K` counts only for a model without tiers | `costInfo` in `getUsage`, `packages/opencode/src/session/session.ts`; `cost` in `packages/core/src/plugin/models-dev.ts` |
| the same | 2026-12-30 | A mode's rates for long prompts follow from the model's | `modeCost` in `packages/core/src/models-dev.ts`, used by `fromModelsDevProvider` and the core plugin |

| "ultrafast on GPT-6.2 has OpenAI's price" | 2026-12-30 | The price of the two ultrafast models, until the catalog lists one | `unlistedModeCost` in `packages/core/src/models-dev.ts` |
| "a config that names no price keeps the long-prompt rates" | 2026-12-30 | The config merge keeps or replaces the whole price | `cost` of `parsedModel` in `packages/opencode/src/provider/provider.ts` |
| "a price in the config can have tiers" | 2026-12-30 | `tiers` in the config's price, for v1, its migration to v2 and OpenCode's remote config | `cost` in `packages/core/src/v1/config/provider.ts`; `costs` in `v1/config/migrate.ts`; `remoteCost` in `plugin/provider/opencode.ts` |

## Verification

- `bun test test/session/compaction.test.ts`: 92 pass, 1 skip. `test/provider/provider.test.ts`: 139 pass. `packages/core`: `test/plugin/models-dev.test.ts`: 2 pass. The changed and new expectations failed before the change.
- The catalog of 2026-12-30: all 73 modes of a model with tiers keep their factor in the long-prompt rates.
- Two existing tests expected the old prices and were changed: the 200,000 step for a model with a tier at 500,000, and a mode with the regular model's long-prompt rates.
- Manual surface: none yet. No prompt above 200,000 tokens was sent to a model for this.

- After the two later commits: `packages/core` `test/models.test.ts` 11 pass and `test/plugin/models-dev.test.ts` 2 pass, `test/provider/provider.test.ts` 140 pass, `test/session/compaction.test.ts` 92 pass, 1 skip. The three new tests failed before.
- With `tiers` in the config: `packages/core` `config/config`, `config/provider` and `plugin/provider-opencode` 31 pass, `test/provider/provider.test.ts` 140 pass. The three changed or new expectations failed before. Vibeterm's `openai-unrestricted`, written to a config file by its generator, cost the same as `openai` for 77 of 79 models at 100,000, 250,000 and 300,000 tokens; the two others are ultrafast on GPT-6.2.

## Current maintenance notes

- For the release note: a malformed `tiers` in a model's price now makes the config invalid, for example an entry without `tier.size`. Before, the field was ignored. The error names the field.
- `tiers` in a config's price is a candidate for an upstream PR, noted at the request of `ses_d63d4bd4cffe1wuhnRs1HsBQAu` on 2026-12-30. No PR is open.
- The price of the two ultrafast models is worked out when the catalog is loaded, so a process that runs across March 1, 2027 keeps the old one until it loads it again.
- Remove `unlistedModeCost` once models.dev lists both prices. A listed price already wins.

## Timeline

- 2026-12-30 `ses_d4b719946ffe8C0A0RwZsBsRQc` - built.
