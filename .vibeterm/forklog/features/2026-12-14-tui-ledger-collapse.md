# Collapse the Vibeterm ledger in compaction summaries

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/tui-ui-batch`; opencode-tools `tui-ledger-setting`
- First local commit: `2aafa488a5`
- Current local commit(s): `2aafa488a5`
- Upstream base when introduced: `dev-nowaker` at `0976097edf`, upstream `v1` merge-base `006d837c50` (v1.19.5)
- Last checked against upstream: `006d837c50`

## Original request

> tui: `<!--vibeterm-ledger-end-->` thingie - it should be click to expand/collapse. it's massive, not needed to be seen by default. settable by vibeterm settings, default: true (collapse).

## Goals

- A compaction summary whose text holds `<!-- vibeterm-ledger:begin -->`...`<!-- vibeterm-ledger:end -->` (marker lines, opencode-tools `_lib/compaction-ledger/text.ts`) shows the narrative as before and the ledger as one line, `▸ Vibeterm ledger · N records · click to expand`, that a click expands and collapses.
- `tui.json` `transcript.collapse_ledger` (default `true`); `false` starts it expanded. Vibeterm setting `opencodeTui.transcript.collapse_ledger`.

## Non-goals

- Display only: the stored summary, and what the model reads, keep the whole ledger.

## Rationale and constraints

- Only assistant messages with `summary` are split; an unterminated ledger (still streaming) runs to the end of the text; a marker inside a line is not a ledger. `N` counts the ledger's `### ` record headings.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `2aafa488a5` | 2026-12-14 | Split and collapsed block, knob, docs, unit test | `routes/session/ledger.ts` `splitLedger`; `index.tsx` `TextPart`, `LedgerBlock`; `Transcript.collapse_ledger` |
| opencode-tools `04a230947` | 2026-12-14 | Catalog regenerated, Focus override decision, FEATURES.md | `_lib/opencode-tui-knobs/catalog.json`, `settings-focus-policy.ts` |

## Verification

- `bun test test/routes/session/ledger.test.ts` - 4 pass.
- Manual surface: source TUI, fake provider answering `/compact` with a narrative plus a 3-record ledger: collapsed line under the narrative; click expanded it (User Prompts, Session Interactions, ...); click collapsed it again. The rig database still held the whole ledger in the summary part (`count = 1`).
- opencode-tools: `tuiKnobSpec("opencodeTui.transcript.collapse_ledger")` resolves; `writeSetting(..., { action: "enforce", value: false })` against scratch settings wrote `"transcript": { "collapse_ledger": false }` to the scratch `tui.json`.

## Timeline

- 2026-12-14 [`ses_d883f096effe4iXcrVTCtGFo2k`](../sessions/2026-12-14-tui-ui-batch.md) - initial build. Evidence: `2aafa488a5`, opencode-tools `04a230947`.

## Current maintenance notes

- Keep `LEDGER_BEGIN`/`LEDGER_END` in `routes/session/ledger.ts` equal to opencode-tools `_lib/compaction-ledger/text.ts`.
