# Subagent screen with the session prompt and sidebar, runtime and state badge

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/subagent-view-parity`
- First local commit: `0730b7acdc`
- Current local commit(s): `0730b7acdc`, `c20c1839b8`
- Upstream base when introduced: `0976097edf` (`dev-nowaker`)
- Last checked against upstream: `0976097edf`

## Original request

> low priprity now, for oc tui improvements: subagents under ^x down should have the same prompt field as the main session - prompt, agent. same interript, sending prompt behavior, etc. the row with "Subagent(65 of 65)305.4K (29%) · $4.67 + shortcuts on the right" get deleted. main session screen already has a good place for contex, cost, and shortcuts, place them where they normally belong. that row should also have a timer, ticking forward, if this session hasn't finished yet; or static if done (should show time it took to process - if the session had multiple turns, e.g. it finished but later was reprompted, it continues from the previous timer, not from zero - its a total runtime indicator) - shows as 1m 28s total together wwith the context and cost [also add to main session]. if it's finished then a badge similar to INBOX or QUEUED, saying FINISHED in green (meaning it's chiil) or IDLE so it's easy to recognize - should be where esc interrupt shows when session in progress, or where project path shows when idle (remove it from there, path is in sidebar also) [to it on main session screen too]. sub agents have the wor 'Subagent 1 of 14' before agent selector, e.g. Subagent . Sisyphus - Ultraworker . antrhopic/claude-opus-5-5 - ....;
> subs should be sorted by whether they are still active - and within that group, more recently spawned is last (since opencode opens the last one first); and then sorted by most recently finished / last activity.
> subagents should show right sidebar. it's a complete sidebar, code reuse, don't recrate (e.g. ours also has sesid below sestitle), the exact same one as in main session. remember that some subs may not get mcp access, so those that don't should have MCPs normally in green marked in grey.
> all of these changes should be tui.conf configurable, with defaults (non-vibeterm) looking like normal opencode does, and with vibeterm enforcing all what i said by default.

(Damian, 2026-12-15, relayed by fork coordinator `ses_ef8235798ffejGr4sa22eXmVNv`.)

## Goals

- `subagent.prompt`: a subagent's screen gets the session prompt in place of its header row; `Subagent N of M ·` before the agent; parent/previous/next keys beside context and cost; the subagent's own agent stays selectable so a prompt keeps it.
- `subagent.sidebar`: the same `Sidebar` component as the parent's.
- `subagent.order`: `activity` walks running subagents first (newest last), then finished ones by last activity; ctrl+x down opens the newest running one.
- `prompt.runtime`: `1m 28s total` before context and cost on every session screen, accumulating across turns, ticking while a turn runs.
- `prompt.state_badge`: green FINISHED or grey IDLE in place of the project path once idle.
- `sidebar.mcp_access`: grey MCP servers the session's agent and permissions deny, reading `No access`.

## Non-goals

- Changing stock opencode's look: every option defaults off. Vibeterm enforces them through `opencodeTui.*`.

## Rationale and constraints

- The TUI keeps only `transcript.max_messages` (100) messages per session, so a total runtime computed from loaded messages undercounts long subagents. `GET /session/:sessionID/runtime` computes it from every stored message's timing fields; the TUI adds the wall time since its reply while a turn runs.
- MCP access mirrors `Permission.disabled`: a server is denied when the last rule matching `<server>_*` denies pattern `*`. A rule naming one tool leaves the server available.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `0730b7acdc` | 2026-12-15 | Session runtime endpoint and SDK | `SessionRuntime` (`packages/opencode/src/session/runtime.ts`), `session.runtime` route |
| `c20c1839b8` | 2026-12-15 | Subagent screen options, runtime, state badge, MCP access | `TuiConfig.Subagent`, `Prompt.runtime`/`state_badge`, `Sidebar.mcp_access`, `subagentOrder`/`subagentEntry`, `sessionOutcome`/`mcpDenied` (`packages/tui/src/util/session.ts`), `local.agent` subagent inclusion |

## Verification

- `bun test test/session/runtime.test.ts` (packages/opencode) - 6 pass, including a 150-turn session read from the database.
- `bun test` (packages/tui) - 1177 pass, 0 fail; includes `test/routes/session/subagent-screen.test.tsx` (7) and `subagent.test.ts`.
- `bun typecheck` in `packages/tui`, `packages/opencode`, `packages/sdk/js` - clean.
- Manual surface: TUI from source in scratch XDG dirs on a throwaway tmux socket, Haiku through the local Meridian; two subagents (explore, noweb with `docs_*` denied). With the options set: `Subagent 1 of 2 · Explore · Claude Haiku 5.5`, `FINISHED`, `11s total · 13.7K (1%) · $0.00  up parent  left prev  right next  ctrl+p commands`, sidebar with `docs No access`; a prompt sent to the noweb subagent ran under Noweb, showed `4s total` beside `esc interrupt`, then `FINISHED 5s total`. With `{}`: stock header row `Noweb (2 of 2) 12.8K (1%) · $0.00 … Parent up  Prev left  Next right` and the parent's project path.

## Timeline

- 2026-12-15 [`ses_d842b74c7ffe7ZjyvFAkPRk0Rh`](../sessions/2026-12-15-subagent-screen.md) - initial build.

## Current maintenance notes

- `mcpDenied` copies `McpCatalog.toolName`'s sanitizing; change both together.
- `subagent-footer.tsx` now takes its position from the session route's `subagentOrder`, so the header and the keys always agree.
