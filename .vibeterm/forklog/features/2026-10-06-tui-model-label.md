# Show the provider and model id in message footers, the prompt and the model lists

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `tui-model-id` (also the upstream PR head); landing branch `model-id-land`; model lists on `model-list-search` (landed with `3220680687`)
- First local commit: `66ce641060` (cherry-pick of `8c2d0bde91` on `tui-model-id`)
- Current local commit(s): `66ce641060`; picker extension `351a2ef80d`, `5e11b4903f`, `82e87d8bcb`, `80e36c5f33`, `302236ff0e`, `487e9ca214`, `f80c106c62`, `7b0fd8093e`, `7e8edfe521`
- Upstream base when introduced: `ecc4916b5a` (upstream `dev`, `tui-model-id`); `dev-nowaker` stays on `907b3bc518`
- Last checked against upstream: `dfb56f76c7` (upstream `v1`, contains `v1.19.0`)
- Upstream: issue [#53638](https://github.com/anomalyco/opencode/issues/53638), PR [#53639](https://github.com/anomalyco/opencode/pull/53639)

## Original request

Relayed by coordinator `ses_ef8235798ffejGr4sa22eXmVNv`, quoting the user:

> show anthropic/opus-5.5 (whatever the internal name is) instead of nice
> label, so user can actually see the provider used. i have openai/,
> openai-meridian/ and openai2/ for example. default: off, here: on.

Extended to the model lists on 2026-12-28, relayed by coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> second, when i have my prompt and log set to show anthropic-cybersec/claude-opus-5-6 instead of descriptive ones, i want the same in models list. kind of related to what you mentioned.

## Goals

- `model_label: "id"` in `tui.json` shows `providerID/modelID` in every
  assistant message footer and in the prompt's model indicator.
- `"name"` (default) keeps upstream's display names.
- The same setting labels both model lists: `/models`, and the prompt's Ctrl+O **Advanced options** > **Next turn** > **Model**. Landed on 2026-12-28.
- In both lists, models of one provider that share a display name can be told apart, and a refresh of the list does not put another model under the cursor.

## Non-goals

- No runtime toggle or slash command; the setting is read from `tui.json`.
- The `/export` transcript and subagent footer keep display names.

## Rationale and constraints

- The fork serves one model through several provider clones (`openai`,
  `openai-meridian`, `openai2`, `anthropic2`); their footers read
  identically.
- The footer uses the IDs stored on the message, so it names the provider the
  turn ran on, not the current selection.
- In the prompt indicator `id` replaces both the model name and the provider
  name, since the ID already names the provider.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `66ce641060` | 2026-10-06 | `model_label` setting; footer and prompt labels | `ModelLabel` / `Info.model_label` in `packages/tui/src/config/index.tsx`; `label` in `packages/tui/src/util/model.ts`; the `model` memo in `AssistantMessage` in `packages/tui/src/routes/session/index.tsx`; `currentModelID` in `packages/tui/src/component/prompt/index.tsx`; `test/util/model.test.ts` |
| `351a2ef80d`, `5e11b4903f`, `82e87d8bcb` | 2026-12-28 | both model lists follow `model_label`, search model and provider together and highlight the matches | `searchedModel` and `searchModels` in `packages/tui/src/util/model-search.ts`; `createModelLines` in `packages/tui/src/component/model-line.tsx`; `draw` of `DialogSelectOption` in `packages/tui/src/ui/dialog-select.tsx`; `DialogModel`; `ModelSelect` in `packages/tui/src/component/dialog-next-turn.tsx`; `test/routes/session/model-list.test.tsx` |
| `80e36c5f33` | 2026-12-28 | A search word that folds to nothing, such as an accent alone, is ignored. An empty word sent the highlighting into a loop that never ended | `searchWords` and `piece` in `packages/tui/src/util/model-search.ts` |
| `302236ff0e` | 2026-12-28 | When the server lists its models again, the cursor stays on its model. If that model is gone, the cursor goes to the first row and the next Enter takes nothing, as it may have been meant for the row that was there | `selectFirstMatch` and `selectionGone` in `packages/tui/src/ui/dialog-select.tsx` |
| `487e9ca214` | 2026-12-28 | Models of one provider with the same display name also show their model ID, with room for the part that differs | `twinSpans` in `packages/tui/src/component/model-line.tsx`; `differingSpans` and `leastWidth` in `packages/tui/src/util/marked-text.ts` |
| `f80c106c62` | 2026-12-28 | Until someone moves the cursor or types, it follows the model another client sets for the next turn. A model that goes and comes back has the cursor again, and the first Enter takes it | `cursorOwned` and `followed` in `dialog-select.tsx`; `current` of `ModelSelect` in `dialog-next-turn.tsx` |
| `7b0fd8093e` | 2026-12-28 | A long ID of one word that differs in a single character keeps the shortest piece that no other has, where the whole difference does not fit | `ownPiece` and `Telling.least` in `marked-text.ts` |
| `7e8edfe521` | 2026-12-28 | A model that was already set for the next turn but not listed yet when the picker opened gets the cursor once it is listed | `followed` in `dialog-select.tsx` |

## Verification

- `bun typecheck` and `bun test` in `packages/tui` on `model-id-land`:
  277 pass, 1 skip, 0 fail. `test/util/model.test.ts` covers both labels and
  nested model IDs; `test/config.test.tsx` covers decoding.
- Full-repo pre-push typecheck: 30/30 on `tui-model-id` and `dev-nowaker`
  with the ambient `~/node_modules` masked (see the session record).
- Manual surface: isolated `XDG_*` and tool/plugin data dirs, throwaway tmux
  socket `oc-tui-model-id`, two OpenAI-compatible providers `qa-alpha` and
  `qa-beta` serving "QA Model" with streamed reasoning. Vanilla and
  `"name"`: both footers `▣  Build · QA Model`, prompt
  `Build · QA Model QA Beta · high`. `"id"`: footers
  `▣  Build · qa-alpha/qa-model · 4.9s` and `▣  Build · qa-beta/qa-model ·
  148ms`, prompt `Build · qa-beta/qa-model · high`. On `model-id-land` with
  `turn_timing` on: `▣  Build · qa-beta/qa-model · 8:05 PM · 467ms · 507ms
  total`.

- Model lists, 2026-12-28: 170 focused tests and the TUI typecheck passed; see the [session record](../sessions/2026-12-28-model-list-search.md) for real-terminal checks.
- The six follow-ups have no text beyond their titles: the reason is not stated, and neither is a test result. Each adds cases to `test/routes/session/model-list.test.tsx`, or to `test/util/model-search.test.ts` for `80e36c5f33`.

## Timeline

- 2026-12-28 [Model list session record](../sessions/2026-12-28-model-list-search.md) - `5e11b4903f` extends `model_label` to both model lists, with a search across model and provider. Not landed or installed when it was written.
- 2026-12-28 [`ses_d41877f63ffeRrgiWWRj7pWG8w`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d41877f63ffeRrgiWWRj7pWG8w) - `80e36c5f33` to `7e8edfe521`: six follow-ups to the search and the cursor, landed with it in merge `3220680687`.
- 2026-10-07
  [`ses_ee68aab01ffei41gwUGJ5ESj6W`](../sessions/2026-10-07-tui-footer-elements.md)
  - `1ca196f2b2`: tui.mdx gains the missing `model_label` entry; the model is the `model` entry of `details()`. Re-verified with `model_label: "id"` captures.

- 2026-10-06
  [`ses_eec44cf7effeFCqQefM0NkWLaW`](../sessions/2026-10-06-tui-model-label.md)
  - `66ce641060`: introduce; upstream issue #53638 and PR #53639; build and
    install on desktop and m4max, `"id"` set in their `tui.json`.
- 2026-10-11 [`ses_ed5f9f826ffeno6fI51rL96d5Q`](../sessions/2026-10-11-upstream-v1-19.md) -
  rebased unchanged onto upstream `v1` `dfb56f76c7` (`v1.19.0`).
  Evidence: patch-identical in `git range-diff`; that session's gates.
- 2026-10-12 [`ses_ece4671adffe4Y4d8Yv35NSjXh`](../sessions/2026-10-12-v1-v2-patch-rig.md) -
  rig run: `tui-model-id` proved on `v1.19.0` (`model-label-id`); ported to v2 as `v2-model-label` (`session.model_label`), proved, PR #54962. See the [matrix](../README.md#tui-patches-on-v1-and-v2).

## Current maintenance notes

- Drop the fork commit once PR #53639 (or an equivalent) is in upstream `dev`.
- Host setting: `"model_label": "id"` in `~/.config/opencode/tui.json` on
  desktop and m4max.

### Upstream integration checklist

- Confirm the `AssistantMessage` footer and the prompt model indicator still
  go through `Model.label` / `currentModelID`, and look for any new place that
  shows a model's display name.
- Confirm `DialogModel` and the Next turn `ModelSelect` still draw their lines through `createModelLines`.
- Run `test/util/model.test.ts`, `test/util/model-search.test.ts`, `test/component/model-line.test.ts`, `test/routes/session/model-list.test.tsx`, `test/config.test.tsx` and `bun typecheck` in `packages/tui`.
- Build through `.vibeterm/build.sh`; footers read `provider/model`.
- Link a new timeline row to the current session record.

## Supersession or removal

- Not applicable; status is active.
