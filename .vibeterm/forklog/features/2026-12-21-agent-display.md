# tui.json `agent_display` chooses how agent names draw

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `agent-display`, `agent-display-followups`
- First local commit: `ddbb8a4924`
- Current local commit(s): `ddbb8a4924`, `35a08b1968`, `07df639a15`, `3fb211c10e`, `9223dfc107`, `d9702fb0c7`, `6aad10fa59`, `1ca386a953`, `485486aa8e`, `aba2b1165b`, `c1d929d13a`, `b6e5fdc8f3`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none. v1 TUI only.

## Original request

Damian, relayed by coordinator [`ses_d696c6f99ffegsLItLaj4RfyVS`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d696c6f99ffegsLItLaj4RfyVS):

> portal already has a setting to shorten display names for omo agents. eg sisyphus - ultraworker => sisyphus. now make it a vt setting, to be used by portal directly, and also respected in opencode tui. so we end up with Sisyphus and Hephaestus, no extras in the name. vt default: shortened.

> for each location where we display agent name, have a setting for full name, shortened name, none, and (where it makes sense) for agent colored square icon to be shown or not. (eg some places may not be accommodating for that square, you decide). bring the vt session loading screen and prompting screen to obey the same configured rules. defaults for vt: square only where it makes sense alone, otherwise shortened name + square (if square offerred in that place).

## Goals

- `agent_display.prompt`, `.footer` and `.notices` each choose the agent's `full`, `shortened` or no (`none`) name; `prompt` and `footer` also choose the coloured square.
- An unset field keeps the look from before the setting: full names, the footer's `▣`, no square in the prompt row.
- Two agents that shorten to the same text both keep their full names.

## Non-goals

- Pickers, `@agent` mentions, `profile()`, `setProfile()`, routing and stored data keep exact agent names.
- Vibeterm's own defaults, its loading and prompting screens, and Portal are in opencode-tools and Portal.

## Rationale and constraints

- Vibeterm writes its policy into tui.json only where the catalog generated from the machine's fork has `agent_display.*`; the loader reads `api.prompt.agentDisplay` from the composer bridge. A label on screen is never proof of which agent runs.
- An invalid value makes the TUI skip that whole tui.json file, as with every key, so only validated values may be projected.
- The instant startup screen has no agent list, so the full TUI caches a collision-checked `agent.short` for it. `util/agent-display.ts` imports nothing, to keep that startup path light.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `ddbb8a4924` | 2026-12-21 | The setting on every surface, `api.prompt.agentDisplay`, docs. The subagent footer now names agents with spaces or dashes, with or without the setting | `AgentDisplay` in `packages/tui/src/util/agent-display.ts`, `config/index.tsx` `AgentDisplay`, `local.agent.label` and `display`, `paintPrompt`, `turnSummaryWriter`, `TuiComposerApi.agentDisplay` |
| `35a08b1968` | 2026-12-21 | Shortening checks hidden agents too | `catalog` in `context/local.tsx` |
| `07df639a15` | 2026-12-21 | The drawn agent matches its own catalog entry ignoring case | `shortenAgentName` |
| `3fb211c10e` | 2026-12-21 | Docs: where the subagent footer gets its agent name | `subagent-footer.tsx`, `tui.mdx` "Agent names" |
| `9223dfc107` | 2026-12-22 | The footer's model stays clickable when neither square nor name is drawn | `openModel` in `routes/session/index.tsx`, `agent-display-footer.test.tsx` |
| `d9702fb0c7` | 2026-12-22 | Test and docs: the after-compaction label follows `notices` | `label` in `UserMessage` (`routes/session/index.tsx`), `compaction-continue.test.tsx` |
| `6aad10fa59` | 2026-12-22 | Test: the instant-screen config test no longer depends on the user's own tui.json | `test/instant/config.test.ts` |
| `1ca386a953` | 2026-12-22 | The `Advanced: next turn` summary and the auto-switch route line follow `notices` | `changedNextTurn` call in `component/prompt/index.tsx`; `routeLabel`, `departure` in `auto-switch.ts` |
| `485486aa8e` | 2026-12-22 | Agents are matched by exact name; `--mini` task cards, permission titles and the open subagent's header follow `notices` | `shortenAgentName`; `createAgentLabel` in `cli/cmd/run/agent-label.ts`, `ToolFrame.agentLabel` |
| `aba2b1165b` | 2026-12-22 | A plugin can send a toast's message in pieces (`parts`) that say where it names an agent, and `notices` applies to them. `message` stays complete | `ToastPart` in `packages/schema/src/tui-event.ts`, `AgentDisplay.text`, the `tui.toast.show` handler in `packages/tui/src/app.tsx` |
| `c1d929d13a`, `b6e5fdc8f3` | 2027-01-01 | `--mini`: a subagent known only by its permission or question is shown without `(@agent subagent)`, and shortened names are full until the agents have loaded | `ensureBlockerTab` in `cli/cmd/run/subagent-data.ts`, `createAgentLabel` |

## Verification

- `bun typecheck` in `packages/tui`, `packages/opencode` and `packages/plugin` - clean.
- `bun test test/config.test.tsx test/instant test/util/agent-display.test.ts` (`packages/tui`) - 96 pass, 0 fail.
- Ten suites that draw footers, notices and task cards, `agent-display-footer`, `compaction-continue`, `automatic-input-view` and `message-actions` among them (`packages/tui`) - 101 pass, 0 fail.
- `bun test test/routes/session/agent-display-footer.test.tsx` - 2 pass; with the click fix of `9223dfc107` removed, the case without a square fails (1 pass, 1 fail).
- `bun test test/cli/run/scrollback.surface.test.ts` (`packages/opencode`) - 18 pass, 0 fail.
- Full `packages/tui` suite, run only before the last rebase (at `77074c2a67`, now `9223dfc107`) - 1525 pass, 1 skip, 7 fail on a host at load 100. Rerun alone, `instant/editor` and `chat-visibility-save` pass; `auto-switch.test.tsx` still times out waiting for a save, and does so on `dev-nowaker` `487692859f` without this change.
- Manual surface: the built binary under scratch XDG directories in a throwaway tmux socket on mini, on a copy of a real session. At 150 and 60 columns, unset, the Vibeterm default, shortened without squares, and nothing shown each drew the footer as configured beside `[ actions ]`; at 150 columns a click on the model and on the button opened its dialog in all four. A subagent reviewed the screenshots. An earlier build (`be0e503fdf`, before the rebases) covered the prompt row, the instant startup frame, task cards, the subagent footer, `opencode --mini`, the agent list by click and key, and two agents that shorten alike.
- Not checked on screen: the after-compaction label under `shortened` and `none`, which has a rendered test. The task permission title and the next-turn override were checked on 2026-12-22, see [the follow-up session](../sessions/2026-12-22-agent-display-followups.md).

## Timeline

- 2026-12-21 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2026-12-21-agent-display.md) - initial build and review fixes.
- 2026-12-22 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2026-12-21-agent-display.md) - rebase over the `[ actions ]` button and automatic input, and the model click fix.
- 2026-12-22 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - landed on `645182ea77`: typecheck clean in `tui`, `opencode` and `plugin`; the seven test files it touches 71 pass, automatic-input-view with message-actions 17 pass, 0 fail.
- 2026-12-22 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2026-12-22-agent-display-followups.md) - follow-ups from the landing review.
- 2026-12-22 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - `53187a123e`, docs only: `tui.mdx` and a code comment no longer promise that two agents never look alike. Names that differ only in letter case still draw the same.
- 2027-01-01 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2027-01-01-agent-names-in-pop-ups.md) - pop-ups of plugins, and two places in `--mini`.

## Current maintenance notes

- In the assistant footer only the `▣` span sits inside `<Show when={local.agent.display("footer").square}>`; the row box, the growing text and `ActionsButton` belong to [message actions](./2026-12-21-message-actions-compaction-cut.md).
- A new place that names an agent should go through `local.agent.label(name, surface)`.
- Release note: without the setting, one thing changes. The subagent footer names agents with spaces or dashes, such as `Metis - Plan Consultant`, where it used to say `Subagent`.
- `shortenAgentName` and `createAgentLabel` take exact agent names; titlecase only when drawing. Names that differ only in case stay apart in the check but still look the same once titlecased, as they do without the setting.
- Deliberately on full names: the advanced options dialog, the `--mini` subagent list, and plain `opencode run`, which reads no tui.json.
- The three gaps from the landing review ([`ses_d6208b3c8ffeYxdkE4MWqHKKGa`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6208b3c8ffeYxdkE4MWqHKKGa)) are closed by `1ca386a953` and `485486aa8e`.
