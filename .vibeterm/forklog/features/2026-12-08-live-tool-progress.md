# A running plugin tool shows its current phase

## Identity

- Status: active
- Integration branch: `dev-nowaker`; separate port on `v2-nowaker`
- Development branch(es): `TBD` for v1; `live-progress-v2` for v2
- First local commit: `975fcd5cdc`
- Current local commit(s): `975fcd5cdc`, `5ed3f9df25`; v2 `b7a7c12a30`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: TBD

## Original request

TBD - the prompt was not looked up for this record. Reconstructed goal: a slow Vibeterm tool call says what it is doing while it runs.

## Goals

- `context.metadata()` in a plugin tool takes effect while the tool is still running.
- A generic tool row shows the current phase, how long it has lasted and up to three detail lines, and drops them once the tool settles.

## Non-goals

- Built-in tools with their own row are unchanged. Only the generic tool row reads the phase.

## Rationale and constraints

- The plugin SDK's `metadata` callback returns nothing, while the host's is an Effect that has to be run. The registry now runs each update through the Effect bridge.
- Updates run in call order without making the plugin wait for each write. Those already issued are finished before the tool's result is returned. Updates after the tool returned or was aborted are ignored, and a failed one is logged as a warning.
- The TUI reads `state.metadata.vibetermProgress`: `current: { label, startedAt }` and `tail`. Each line is cut to 240 characters with control characters replaced by spaces, and only the last three `tail` lines are kept. A malformed value shows nothing.
- The phase shows whether or not the row is set to show finished output.
- opencode-tools writes the field; its shape is in `_lib/tool-progress/wire.ts` there.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `975fcd5cdc` | 2026-12-08 | Plugin tool metadata updates run while the tool runs, in order, and are finished before it returns | `metadata` in `pluginCtx` and `execute` in `packages/opencode/src/tool/registry.ts` |
| `5ed3f9df25` | 2026-12-08 | The generic tool row draws the phase, its elapsed time and the detail lines | `RunningToolProgress` in `packages/tui/src/routes/session/tool-live-progress.tsx`; `GenericTool` and `InlineToolRow` `details` in `packages/tui/src/routes/session/index.tsx` |
| `b7a7c12a30` (v2) | 2026-12-08 | The same row on native v2 sessions, reading the native metadata and the legacy adapter's nested form | `packages/tui/src/routes/session/tool-live-progress.tsx` and `GenericTool` on `v2-nowaker` |

## Verification

The commits state no test results. The tests they add:

- `packages/opencode/test/tool/registry.test.ts`, "runs the plugin's void metadata callback while blocked and drains it before returning".
- `packages/tui/test/routes/session/tool-live-progress.test.tsx`: one running part is repainted twice, and the phase is gone once it completes.
- v2: `packages/tui/test/cli/tui/data.test.tsx`, two live `session.tool.progress` events before a tool settles.

## Timeline

- 2026-12-08 [`ses_db3847fb5ffejnoEK26vSvBe4c`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_db3847fb5ffejnoEK26vSvBe4c) - introduced on v1 and v2. Evidence: the commits above.

## Current maintenance notes

- A change to the `vibetermProgress` shape goes into opencode-tools and both TUI readers together.
- On an upstream bump, check that the plugin SDK's `metadata` callback still returns nothing. If it starts returning a promise, the ordering in `registry.ts` needs another look.
