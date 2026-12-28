# Subagent screen with the session prompt and sidebar, runtime and state badge

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/subagent-view-parity` (on `0976097edf`), then `subagent-screen` (on `6b432bee62`)
- First local commit: `0730b7acdc`
- Current local commit(s): `7d0a3bdb35`, `3501896327`, `01b5f41b74`, `1d3001c557`, `2bdc15a3b1`; the first two rebased from `0730b7acdc`, `c20c1839b8`
- Upstream base when introduced: `0976097edf` (`dev-nowaker`)
- Last checked against upstream: `f5019b302d`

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
- The total counts a step up to now only when it is the newest one since the run in progress started (`Busy.since(session, "session.turn")`). A step a crash left unfinished in an earlier turn used to count all the idle time after it.
- MCP access follows `Permission.disabled`, but the TUI does not know a server's tools: it says `No access` only when a rule names all of them (`*` or `<server>_*`) and no later rule could allow one.
- A person's prompt or command unpauses the session it goes to, except on the screen of a subagent under the same pause as its parent: there Enter keeps the text, for prompts, `/` commands of the server and `!` lines, until either is unpaused. This lives in the TUI only. A first version held such prompts on the server and was taken out again on 2026-12-28: an accepted prompt could stay unanswered once the parent was unpaused, a command had already worked before it was held, and a retry was stored twice. When the TUI's status is a moment old and a prompt goes out after all, it unpauses the subagent as before. A pause a parent left behind after it went on is the subagent's own.

- opencode's parent and previous/next keys are plain arrows, for a screen without a prompt, and the session's keys beat the text field's. So with a prompt on that screen, left, right and up left the subagent in the middle of a word. An empty prompt gives the arrows to the subagents, before the prompt history, as the row under it says; a prompt with text keeps them.
- Oh My OpenAgent replaces the `session_prompt` slot with opencode's own prompt, so what the session's screen passes to its prompt never arrived there: no `Subagent 1 of 3`, no arrows. The place among the subagents is a context (`SubagentPlace`) that reaches either prompt.
- A subagent paused with its parent says why its prompts wait before the row gives room to keys.
- The row under the prompt needs up to 85 columns with all keys. When it is narrower it leaves out previous and next, then commands, then parent, and never cuts the badge or the usage.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `7d0a3bdb35` | 2026-12-15 | Session runtime endpoint and SDK | `SessionRuntime` (`packages/opencode/src/session/runtime.ts`), `session.runtime` route |
| `2bdc15a3b1` | 2026-12-28 | Enter keeps the text while a subagent is paused with its parent, in the TUI only; `No access` only for a rule that names the whole server | `pausedWithParent` in `component/prompt/index.tsx`; `mcpDenied` in `util/session.ts` |
| `01b5f41b74` | 2026-12-28 | unfinished old steps count no idle time; its holding of prompts on the server is out again with `2bdc15a3b1` | `Running` in `runtime.ts` |
| `1d3001c557` | 2026-12-28 | the subagent's place reaches a prompt a plugin puts there; the reason of an inherited pause is whole | `SubagentPlace` and `pausedAbove` in `component/prompt/index.tsx` |
| `3501896327` | 2026-12-15 | Subagent screen options, runtime, state badge, MCP access | `TuiConfig.Subagent`, `Prompt.runtime`/`state_badge`, `Sidebar.mcp_access`, `subagentOrder`/`subagentEntry`, `sessionOutcome`/`mcpDenied` (`packages/tui/src/util/session.ts`), `local.agent` subagent inclusion; `statusKeys` and the two subagent bindings in `component/prompt/index.tsx` |

## Verification

- `bun test test/session/runtime.test.ts` (packages/opencode) - 6 pass, including a 150-turn session read from the database.
- `bun test` (packages/tui) - 1177 pass, 0 fail; includes `test/routes/session/subagent-screen.test.tsx` (7) and `subagent.test.ts`.
- `bun typecheck` in `packages/tui`, `packages/opencode`, `packages/sdk/js` - clean.
- Manual surface: TUI from source in scratch XDG dirs on a throwaway tmux socket, Haiku through the local Meridian; two subagents (explore, noweb with `docs_*` denied). With the options set: `Subagent 1 of 2 · Explore · Claude Haiku 5.5`, `FINISHED`, `11s total · 13.7K (1%) · $0.00  up parent  left prev  right next  ctrl+p commands`, sidebar with `docs No access`; a prompt sent to the noweb subagent ran under Noweb, showed `4s total` beside `esc interrupt`, then `FINISHED 5s total`. With `{}`: stock header row `Noweb (2 of 2) 12.8K (1%) · $0.00 … Parent up  Prev left  Next right` and the parent's project path.

- 2026-12-28, after the rebase: `bun test test/session/runtime.test.ts` 6 pass; `subagent-screen.test.tsx` 9 pass, with the arrow keys and the 60-column row new; `bun typecheck` clean in both packages. The SDK and `packages/sdk/openapi.json` were generated again.
- Manual surface 2026-12-28, from source on the NAS in a throwaway tmux at 160, 120 and 60 columns with a made-up model: before the arrow fix, typing `abc`, left, `X` changed to another subagent; after it the prompt read `abXc`. The total ticked from 1m 32s to 1m 33s during the turn, the badge came back as FINISHED, and up on the empty prompt went to the parent.

## Timeline

- 2026-12-28 [`ses_d43c188a8ffenV6GHXnJLYDvMh`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d43c188a8ffenV6GHXnJLYDvMh) - rebase, arrow keys, narrow row.
- 2026-12-15 [`ses_d842b74c7ffe7ZjyvFAkPRk0Rh`](../sessions/2026-12-15-subagent-screen.md) - initial build.

## Current maintenance notes

- The parts of a review on 2026-12-28 are in `01b5f41b74`; each has a test that failed before it.
- `mcpDenied` copies `McpCatalog.toolName`'s sanitizing; change both together.
- `subagent-footer.tsx` now takes its position from the session route's `subagentOrder`, so the header and the keys always agree.
