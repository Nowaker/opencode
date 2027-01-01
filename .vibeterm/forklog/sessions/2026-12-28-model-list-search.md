---
ai_authors:
  - session: ses_d41877f63ffeRrgiWWRj7pWG8w
    model: openai/gpt-6.2-sol
    variant: medium
    agent: Hephaestus - Deep Agent
    machine: nas
    tool: opencode (Vibeterm)
    role: implementation coordination and verification
  - session: ses_d41690491ffeg0cI9fvD6RnrOY
    model: anthropic/claude-opus-5-6
    variant: high
    agent: Sisyphus-Junior
    machine: nas
    tool: opencode (Vibeterm)
    role: picker implementation
  - session: ses_d41842a65ffeP1d5emaN4ZBAAf
    model: anthropic/claude-opus-5-6
    variant: high
    agent: Sisyphus-Junior
    machine: nas
    tool: opencode (Vibeterm)
    role: red-first integration tests
  - session: ses_d4185dfc2ffeWHpEMasjTrMq09
    model: anthropic/claude-opus-5-6
    variant: high
    agent: Sisyphus-Junior
    machine: nas
    tool: opencode (Vibeterm)
    role: terminal QA and measurements
  - session: ses_d4132dfd5ffethokb7pH8AjrTv
    model: anthropic/claude-opus-5-6
    variant: high
    agent: Sisyphus-Junior
    machine: nas
    tool: opencode (Vibeterm)
    role: record draft
    date: 2026-12-28
---

# The model lists search model and provider together

Status when written: the source commits are signed on `model-list-search`. The full suite and deployment are outside this run.

## Identity

- Workday: 2026-12-28
- Session: [`ses_d41877f63ffeRrgiWWRj7pWG8w`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d41877f63ffeRrgiWWRj7pWG8w)
- Source implementation: [`ses_d41690491ffeg0cI9fvD6RnrOY`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d41690491ffeg0cI9fvD6RnrOY)
- Tests: [`ses_d41842a65ffeP1d5emaN4ZBAAf`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d41842a65ffeP1d5emaN4ZBAAf)
- QA: [`ses_d4185dfc2ffeWHpEMasjTrMq09`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d4185dfc2ffeWHpEMasjTrMq09)
- Coordinator: [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu)
- Agent/platform: Hephaestus - Deep Agent / Linux (nas)
- Repository: `~/projects/nowaker/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `model-list-search`, cut from `next-build-tui` at `b2ffb0d2817a7d013d76ccc992a92080e49068a1`
- Feature base: `b2ffb0d2817a7d013d76ccc992a92080e49068a1`
- Source result commits: `351a2ef80d`, `5e11b4903f`, `82e87d8bcb`, `0334ab6b56`, `a84e94fd0e`
- Forklog commit: this file's introducing commit

## User requests

The requests that set the scope, as relayed by the coordinator:

> Search both together - typing words in any order, such as "opus prior", finds Opus on the prioritized provider, and the provider's name stays visible on every line of the result.

> haha maybe it was that; + highlight matches.

> second, when i have my prompt and log set to show anthropic-cybersec/claude-opus-5-6 instead of descriptive ones, i want the same in models list. kind of related to what you mentioned.

## Goals

- Words typed in any order find a model when each word is in its name, its ID, its provider's name or its provider's ID. `5.6` and `5-6` are the same word.
- Every line of a search result says which provider the model is on.
- The matched letters are highlighted and readable in dark and light themes, also on the line under the cursor.
- `model_label: "id"` shows `providerID/modelID` in the model lists, as it already does in the prompt and the message footers.
- On a narrow terminal the model stays readable and its provider is cut first.

## The two lists

Both lists get the same search, highlighting and labels:

- `/models`, titled "Select model".
- **Ctrl+O in the prompt**, which opens **Advanced options**, then **Next turn**, then **Model**. Its title is "Next turn: model".

Ctrl+O inside `/models` is a different action: it opens the session's cybersec preservation choice. This change leaves that action and its key alone.

## Constraints and non-goals

- The work is on `model-list-search` only. It isn't landed, installed or deployed.
- The forklog README says to track forklog changes only on `dev-nowaker`. The coordinator overrode that line for this branch, so this record is written here. The general policy text is unchanged.
- With `model_label: "id"` a line names the provider by its ID, not its display name. A word that matches only the display name still finds the model, but there's nothing on that line to highlight.
- No Vibeterm or Portal code changes here. See [Work for other owners](#work-for-other-owners).

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `nowaker/opencode` | `model-list-search` | `b2ffb0d281` | `a84e94fd0e` before this record | signed search, picker, config help, provider-width and footer commits |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Show the provider and model id](../features/2026-10-06-tui-model-label.md) | extended to both model lists | `test/routes/session/model-list.test.tsx`, including Unicode and narrow widths |
| [Next-turn override](../features/2026-12-19-next-turn-override.md) | its Model list searches and labels like `/models` | `test/routes/session/model-list.test.tsx` and `test/routes/session/next-turn.test.tsx` |
| [Cybersec preservation](../features/2026-11-28-session-cybersec-preservation.md) | Ctrl+O in `/models` still opens the preservation choice and restores the filter and cursor | `test/routes/session/cybersec.test.tsx` |

## Work for other owners

Vibeterm's loading picker:

- It needs a catalog with four fields per model (name, model ID, provider name, provider ID), and the same word search returning the offsets of the matches.
- Its own renderer has to apply the name mode and ID mode, and the truncation that keeps the model before the provider.

Portal's model picker, which this branch does not change:

- It needs the same search contract in its own picker, with the provider inline on every result line.
- Highlighted spans have to be safe in every theme, and the lines need QA at narrow and wide widths.

## Verification

- Baseline, `test/routes/session/model-list.test.tsx` against the old source: 14 failed on assertions, 6 passed.
- First candidate: 157 focused tests passed, and the `packages/tui` typecheck was clean. Review fixes came after this run, so it does not cover the final source.
- Focused checks from `packages/tui`: 170 tests passed across 14 files before the final provider-width patch; 65 focused tests and `bun typecheck` passed after it. Regressions cover long providers sharing one model, Unicode match offsets and typing then immediately selecting.
- Manual surface: OpenCode with OMO in a throwaway tmux and scratch catalog. At 60 columns `prior long` preserves the three provider distinctions in both pickers, both label modes and both themes; no duplicated rows across 528 filtered lines checked. The three requested PNGs are in `/Volumes/projects/nowaker/opencode-tools/.vibeterm/tmp/model-list-pictures/` on mini.
- With 600 models, four alternating baseline/candidate runs at `0334ab6b56`: median key-to-frame 12.00 → 5.90 ms, p95 41.45 → 32.55 ms, CPU/key 32.00 → 19.55 ms. Opening the picker took 39.05 → 52.25 ms; settling after a fast burst took 11.85 → 15.55 ms. The later footer-only patch was not separately benchmarked.
- Footer follow-up: the 60-column regression failed on the old layout and passed after stacking action-shortcut pairs. 49 model-list and cybersec tests and TUI typecheck passed. The 120-column footer remained on one line; the real 60-column capture is `4-narrow-actions.png` in the same folder on mini.
- Not run: the full test suite on nas, and any check with real provider accounts.

## Build and install

- Build command: not run
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `351a2ef80d` - cross-field search and ranking.
- `5e11b4903f` - both pickers, narrow fitting, theme-safe marks and integration tests.
- `82e87d8bcb` - config help and user documentation.
- `0334ab6b56` - keep recognizable and distinguishing provider text when the row is too narrow.
- `a84e94fd0e` - stack complete model-list footer actions and shortcuts when space runs out.
- After this record: `80e36c5f33`, `302236ff0e`, `487e9ca214`, `f80c106c62`, `7b0fd8093e` and `7e8edfe521`, each described in [the feature](../features/2026-10-06-tui-model-label.md#changes). The branch landed with merge `3220680687`.
- Required trailer: `AI-Session-ID: ses_d41877f63ffeRrgiWWRj7pWG8w`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-28-model-list-search.md
```

## Unknowns and blocked verification

- Extremely narrow rows may still hide the tail of long model IDs. Real-terminal QA used a seeded catalog and did not cover a provider-scoped picker or a disconnected catalog.
