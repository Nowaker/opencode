# `agent_display` follow-ups from the landing review

## Identity

- Workday: 2026-12-22
- Session: [`ses_d68025cadffeGgP6I9MAZi391s`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d68025cadffeGgP6I9MAZi391s)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / darwin (mini)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `agent-display-followups`; this record on `forklog-agent-display-followups`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `6aad10fa59`, `1ca386a953`, `485486aa8e`
- Forklog commit: this file's introducing commit

## User requests

Forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), relayed by [`ses_d696c6f99ffegsLItLaj4RfyVS`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d696c6f99ffegsLItLaj4RfyVS):

> 1. Compare agent names exactly in the shortening check. `Foo - A` and `foo - a` both end up as `Foo` today. `--mini` passes titlecased names, so it needs the original name.
> 2. The `Advanced: next turn ...` row and the auto-switch route labels always use full names, so with `notices: none` the notice hides an agent that the row below still names. Apply the setting there.
> 3. `--mini` task cards and permission titles ignore `notices` (`run/tool.ts:367, 572, 782, 982`). Apply it, or say so in the docs table.

## Goals

- Close the three gaps, and check on screen what the landing left unchecked.

## Constraints and non-goals

- No landing, install or restart by this session.
- `runTask` (`run/tool.ts:367`) keeps full names: only plain `opencode run` prints it, which reads no tui.json. The docs say so.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` (origin) | `agent-display-followups` | `f8770e4435` | `cf860936ce` | three commits on `dev-nowaker` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [tui.json `agent_display` chooses how agent names draw](../features/2026-12-21-agent-display.md) | changed | tests and screenshots below |
| [Next-turn override](../features/2026-12-19-next-turn-override.md) | summary row follows `notices` | `next-turn.test.tsx` |

## Verification

- `bun typecheck` in `packages/tui`, `packages/opencode` and `packages/plugin` - clean.
- Sixteen `packages/tui` test files (config, instant, agent-display, next-turn, auto-switch, footer, compaction-continue) - 158 pass, 0 fail.
- `bun test test/cli/run` (`packages/opencode`) - 197 pass, 5 skip, 0 fail.
- Manual surface: the built binary of these commits before their last, content-identical rebase, under scratch XDG directories in a throwaway tmux socket on mini, against a mock model that made a real `task` call. Unset, the Vibeterm default and `none` each drew the permission title, task card, waiting and used next-turn notice, `Advanced` row, and the `--mini` permission title, card and subagent header as configured; the dialog and the `--mini` subagent list kept full names. A subagent reviewed the 27 screenshots.
- The auto-switch route line was not produced in the binary; it has a rendered test under `shortened` and `none`.

## Build and install

- Build command: `bun run script/build.ts --single --skip-install --skip-embed-web-ui`, for the check on screen only
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `6aad10fa59`, `1ca386a953`, `485486aa8e` - see the feature record
- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`

## Unknowns and blocked verification

- Installed builds are not checked; that follows landing.
- Seen, not changed: an override to Hephaestus on a non-GPT model runs on Sisyphus (`AutoSwitch.claudeCounterpart`, by design), but the "Next turn override used" notice names Hephaestus, because it draws the requested profile.
