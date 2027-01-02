# A Claude fast mode step shows and costs the speed it really ran at

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/fast-mode-effective-speed`
- First local commit: `3998d7335f`
- Current local commit(s): `3998d7335f`, `977e2b4dab`, `e3b605c511`
- Upstream base when introduced: `dev-nowaker` `e351c93275`
- Last checked against upstream: `e351c93275`

## Original request

Relayed by `ses_fe8a27c6effe6KEx3TRNvOLgUo`:

> must not silently drop -fast for opencode's output - must show requested fast and picked up as regular.

## Goals

- A Claude `-fast` model whose answer says regular speed keeps `-fast` as the model asked for, names the regular one as the model that ran, and pays the regular price.
- The footer and the exported transcript read `Claude Opus 5.5 Fast (ran as Claude Opus 5.5)`.

## Non-goals

- ChatGPT's `-fast` models. Their answers carry no `usage.speed`; they keep their name and price.
- Rewriting stored messages. A past fast message keeps its stored price and is put right when shown (see below). What still shows the stored price is listed under Rationale.

## Rationale and constraints

- Meridian dropped `speed: "fast"` until 2026-12-26, and accounts without usage credits are answered at regular speed, while opencode priced every such step at the fast rate, double.
- Only the answer's `usage.speed` proves fast. A missing one is priced as regular, the likelier truth, but `ran as` is never shown for it: opencode records a model only when the answer named a speed. An older Meridian leaves it out of JSON (non-streaming) answers; an answer cut off before `message_start` has none either, and usually has no finished step.
- A step whose answer says fast records the fast model itself, so a reader can tell proven fast from unknown.
- The regular model is paired after the config is applied and before models are filtered: a config can define both models itself, as Vibeterm's `anthropic-prioritized` and `anthropic-unrestricted` do, or change the regular price. The one of the same name without `-fast` comes first, then the one whose own id is the api id, then any with the same api id if all of them cost the same. Otherwise the catalog's pair stays, so the order of a config never decides a price.
- The native LLM route (off by default) neither sends `speed` nor reports the answer's, so a request whose prepared options say `speed: "fast"`, by model or variant, stays on the AI SDK.
- `modelID` stays the model asked for, because auto-switch and pins compare it.
- Every step is priced on its own. The message's `cost` is their sum, and its `effectiveModelID` names the latest step's model, as `tokens` holds the latest step's.
- Titles, compaction and subtasks go through the same `getUsage`; a title stores no cost.
- Past messages: `messageAsItRan` in `packages/core/src/session/past-fast.ts` recognizes a Claude `-fast` message without the field, created before 2026-12-26 23:00 UTC on provider `anthropic`, that was charged exactly double the regular price of its time. That date lies before the first Meridian code that could pass the fast speed on (written 23:06 UTC) and before any opencode that prices a step by its real speed. An exact double price alone proves nothing: a message that really ran fast, or two rightly priced steps, can look the same. Later messages without the field stay as stored. The same message at exactly the regular price had its stored cost corrected since (`vibeterm-cost-backfill correct` in opencode-tools): it keeps the price and is still named as the regular model.
- The footer and the transcript use the rule for `ran as`; `opencode stats` uses it for the model usage. It sits in the display code, not where messages are read, so opencode never saves the corrected values back.
- In `opencode stats` the total and the average per day stay as stored: nobody knows which messages a stored total counted, and a copied session has messages it never paid for. A line under the model usage says by how much the models were corrected.
- Still at the stored price: the total and average in `opencode stats`, the session total in the sidebar, prompt line and subagent footer, the usage line and the asked model's name in the summary of `opencode run`, the Web App's context totals, the API and the JSON export.
- Normally not recognized, so shown as stored: messages of several steps (the price is compared with the last step's tokens), messages at a long-context or changed rate, other providers and model ids, messages with a missing or invalid creation time or token count, and messages that cost nothing, such as the copies in a fork.
- A message whose steps ran at different speeds counts in `opencode stats` with its whole cost under the latest step's model.
- The same rule is in opencode-tools, `_lib/effective-model/past-fast.ts`. Both run the same `past-fast-cases.json`, kept byte for byte equal, so don't format it here. `PAST_FAST_BEFORE_MS` is the same in both. `0` switches the rule off; the steps are in `_lib/effective-model/README.md` there.
- Older readers ignore the field: v1 rebuilds a message from the fields it knows. Session fork and whole-row copies keep it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `3998d7335f` | 2026-12-26 | `standard` (regular model id and price) on Claude fast mode models; optional `effectiveModelID` on the assistant message and `step-finish`; both prices chosen in `getUsage`; footer and transcript text | `Provider.Model.standard`, `pairFastModels` and `fromModelsDevProvider` in `provider/provider.ts`; the `experimentalNativeLlm` condition in `session/llm.ts`; `getUsage` in `session/session.ts`; `step-finish` in `session/processor.ts`; `buildAssistantInfo` and `buildPart` in `session/message-v2.ts`; `StepFinishPart` and `Assistant` in `packages/schema/src/v1/session.ts`; `ranAs` in `packages/tui/src/util/model.ts`; SDK v2 `types.gen.ts` and `packages/sdk/openapi.json` |
| `977e2b4dab` (branch `feat/fast-mode-past-messages`) | 2026-12-27 | past fast messages shown at the speed they ran at | `packages/core/src/session/past-fast.ts`; `ranAs` in `packages/tui/src/util/model.ts`; `packages/opencode/src/cli/cmd/stats.ts` |
| `e3b605c511` | 2026-12-28 | a past fast message whose stored cost was corrected to the regular price is still shown as run by the regular model | `packages/core/src/session/past-fast.ts` |

## Verification

- `packages/opencode`: `processor-meridian.test.ts` 52 pass, `compaction.test.ts` 87 pass and 1 existing skip, `provider.test.ts` 138 pass, `llm.test.ts` 33 pass. `packages/tui`: `machine-footer.test.tsx` 3 pass, `transcript.test.ts` 20 pass, `model.test.ts` 2 pass.
- With `session.ts` from `e351c93275` the price tests in `processor-meridian.test.ts` and `compaction.test.ts` fail.
- Typechecks pass in `schema`, `opencode`, `core`, `client`, `sdk/js` and `tui`. `packages/client` generation changes nothing.
- Not run: a built binary, because m1pro was short of disk space.
- Past messages: `packages/core` `session-past-fast.test.ts` 34 pass; `packages/tui` `transcript.test.ts` 21 pass, `model.test.ts` 2 pass, `machine-footer.test.tsx` 3 pass. `opencode stats --models` has no test; run by hand on a scratch database with six messages it showed the expected total and model costs.

## Timeline

- 2026-12-26 `ses_d4b719946ffe8C0A0RwZsBsRQc` - initial build.
- 2026-12-27 `ses_d4b719946ffe8C0A0RwZsBsRQc` - past messages.

## Current maintenance notes

- Known limit: a whitelist that allows only the fast model makes Vibeterm's `loaner-tiers.ts` leave the regular one out, so the pair is missing. No machine had a whitelist on an `anthropic*` provider on 2026-12-26 (all five machines).
- Known limit, older than this change: a config entry that only renames a model loses its price tiers over 200k, regular models included.

- After changing the schema run `./packages/sdk/js/script/build.ts`, then `bun dev generate > ../sdk/openapi.json` from `packages/opencode`.
- A fast mode model is one on an Anthropic package whose options say `speed: "fast"`, from the catalog (`experimental.modes.fast.provider.body`) or a config. One without a regular model in its provider or the catalog keeps its own name and price.
