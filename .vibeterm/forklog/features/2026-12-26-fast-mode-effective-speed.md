# A Claude fast mode step shows and costs the speed it really ran at

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/fast-mode-effective-speed`
- First local commit: resolve with `git log --format=%H -- .vibeterm/forklog/features/2026-12-26-fast-mode-effective-speed.md`
- Current local commit(s): same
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
- Rewriting stored messages. Past costs are corrected by Vibeterm's cost backfill in opencode-tools. A message without the field looks as it did.

## Rationale and constraints

- Meridian dropped `speed: "fast"` until 2026-12-26, and accounts without usage credits are answered at regular speed, while opencode priced every such step at the fast rate, double.
- Only the answer's `usage.speed` proves fast. A missing one is priced as regular, the likelier truth, but `ran as` is never shown for it: opencode records a model only when the answer named a speed. An older Meridian leaves it out of JSON (non-streaming) answers; an answer cut off before `message_start` has none either, and usually has no finished step.
- A step whose answer says fast records the fast model itself, so a reader can tell proven fast from unknown.
- The regular model is paired after the config is applied and before models are filtered: a config can define both models itself, as Vibeterm's `anthropic-prioritized` and `anthropic-unrestricted` do, or change the regular price. The one of the same name without `-fast` comes first, then the one whose own id is the api id, then any with the same api id if all of them cost the same. Otherwise the catalog's pair stays, so the order of a config never decides a price.
- The native LLM route (off by default) neither sends `speed` nor reports the answer's, so a request whose prepared options say `speed: "fast"`, by model or variant, stays on the AI SDK.
- `modelID` stays the model asked for, because auto-switch and pins compare it.
- Every step is priced on its own. The message's `cost` is their sum, and its `effectiveModelID` names the latest step's model, as `tokens` holds the latest step's.
- Titles, compaction and subtasks go through the same `getUsage`; a title stores no cost.
- Older readers ignore the field: v1 rebuilds a message from the fields it knows. Session fork and whole-row copies keep it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| this file's first commit | 2026-12-26 | `standard` (regular model id and price) on Claude fast mode models; optional `effectiveModelID` on the assistant message and `step-finish`; both prices chosen in `getUsage`; footer and transcript text | `Provider.Model.standard`, `pairFastModels` and `fromModelsDevProvider` in `provider/provider.ts`; the `experimentalNativeLlm` condition in `session/llm.ts`; `getUsage` in `session/session.ts`; `step-finish` in `session/processor.ts`; `buildAssistantInfo` and `buildPart` in `session/message-v2.ts`; `StepFinishPart` and `Assistant` in `packages/schema/src/v1/session.ts`; `ranAs` in `packages/tui/src/util/model.ts`; SDK v2 `types.gen.ts` and `packages/sdk/openapi.json` |

## Verification

- `packages/opencode`: `processor-meridian.test.ts` 52 pass, `compaction.test.ts` 87 pass and 1 existing skip, `provider.test.ts` 138 pass, `llm.test.ts` 33 pass. `packages/tui`: `machine-footer.test.tsx` 3 pass, `transcript.test.ts` 20 pass, `model.test.ts` 2 pass.
- With `session.ts` from `e351c93275` the price tests in `processor-meridian.test.ts` and `compaction.test.ts` fail.
- Typechecks pass in `schema`, `opencode`, `core`, `client`, `sdk/js` and `tui`. `packages/client` generation changes nothing.
- Not run: a built binary, because m1pro was short of disk space.

## Timeline

- 2026-12-26 `ses_d4b719946ffe8C0A0RwZsBsRQc` - initial build.

## Current maintenance notes

- Known limit: a whitelist that allows only the fast model makes Vibeterm's `loaner-tiers.ts` leave the regular one out, so the pair is missing. No machine had a whitelist on an `anthropic*` provider on 2026-12-26 (all five machines).
- Known limit, older than this change: a config entry that only renames a model loses its price tiers over 200k, regular models included.

- After changing the schema run `./packages/sdk/js/script/build.ts`, then `bun dev generate > ../sdk/openapi.json` from `packages/opencode`.
- A fast mode model is one on an Anthropic package whose options say `speed: "fast"`, from the catalog (`experimental.modes.fast.provider.body`) or a config. One without a regular model in its provider or the catalog keeps its own name and price.
