# tui.json `agent_display` chooses how agent names draw

## Identity

- Workday: 2026-12-21, finished 2026-12-22
- Session: [`ses_d68025cadffeGgP6I9MAZi391s`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d68025cadffeGgP6I9MAZi391s)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-5`, then `anthropic/claude-opus-5-6` / darwin (mini)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `agent-display`; this record on `forklog-agent-display`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `ddbb8a4924`, `35a08b1968`, `07df639a15`, `3fb211c10e`, `9223dfc107`, `d9702fb0c7`
- Forklog commit: this file's introducing commit

## User requests

Damian, relayed by coordinator [`ses_d696c6f99ffegsLItLaj4RfyVS`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d696c6f99ffegsLItLaj4RfyVS):

> portal already has a setting to shorten display names for omo agents. eg sisyphus - ultraworker => sisyphus. now make it a vt setting, to be used by portal directly, and also respected in opencode tui. so we end up with Sisyphus and Hephaestus, no extras in the name. vt default: shortened.

> for each location where we display agent name, have a setting for full name, shortened name, none, and (where it makes sense) for agent colored square icon to be shown or not. (eg some places may not be accommodating for that square, you decide). bring the vt session loading screen and prompting screen to obey the same configured rules. defaults for vt: square only where it makes sense alone, otherwise shortened name + square (if square offerred in that place).

## Goals

- The fork side of the shared agent appearance setting, as a reviewed candidate for fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) to land.

## Constraints and non-goals

- No landing, install, restart or global configuration change by this session.
- The setting's format was agreed with the opencode-tools worker [`ses_d680f0237ffebeG6RribiZsZ19`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d680f0237ffebeG6RribiZsZ19).

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` (origin) | `agent-display` | `abd836e827` | `d9702fb0c7` | rebased onto `dev-nowaker` `22ba1e664d`, then `487692859f`; two new commits |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [tui.json `agent_display` chooses how agent names draw](../features/2026-12-21-agent-display.md) | new | `agent-display.test.ts`, `agent-display-footer.test.tsx` |
| [Message actions button](../features/2026-12-21-message-actions-compaction-cut.md) | preserved | `message-actions.test.tsx`, footer screenshots |

## Verification

- `bun typecheck` in `packages/tui`, `packages/opencode` and `packages/plugin` - clean.
- `bun test test/config.test.tsx test/instant test/util/agent-display.test.ts` (`packages/tui`) - 96 pass, 0 fail.
- Ten suites that draw footers, notices and task cards, `agent-display-footer`, `compaction-continue`, `automatic-input-view` and `message-actions` among them (`packages/tui`) - 101 pass, 0 fail.
- `bun test test/routes/session/agent-display-footer.test.tsx` - 2 pass; with the click fix of `9223dfc107` removed, the case without a square fails (1 pass, 1 fail).
- `bun test test/cli/run/scrollback.surface.test.ts` (`packages/opencode`) - 18 pass, 0 fail.
- Full `packages/tui` suite, run only before the last rebase (at `77074c2a67`, now `9223dfc107`) - 1525 pass, 1 skip, 7 fail on a host at load 100. Rerun alone, `instant/editor` and `chat-visibility-save` pass; `auto-switch.test.tsx` still times out waiting for a save, and does so on `dev-nowaker` `487692859f` without this change.
- Manual surface: the built binary under scratch XDG directories in a throwaway tmux socket on mini, on a copy of a real session. At 150 and 60 columns, unset, the Vibeterm default, shortened without squares, and nothing shown each drew the footer as configured beside `[ actions ]`; at 150 columns a click on the model and on the button opened its dialog in all four. A subagent reviewed the screenshots. An earlier build (`be0e503fdf`, before the rebases) covered the prompt row, the instant startup frame, task cards, the subagent footer, `opencode --mini`, the agent list by click and key, and two agents that shorten alike.
- Not checked on screen: the task permission title, the next-turn override and the after-compaction label under `shortened` and `none`; the last one has a rendered test.

## Build and install

- Build command: `bun run script/build.ts --single --skip-install --skip-embed-web-ui`, for the check on screen only
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `ddbb8a4924` - the setting; rebased from the reviewed `be0e503fdf` through `c8a807b45d`
- `35a08b1968`, `07df639a15`, `3fb211c10e` - review follow-ups, rebased from `1267bef2af`, `af451966b6`, `abd836e827`
- `9223dfc107` - model click fix, added after the review
- `d9702fb0c7` - test and docs for the after-compaction label, added after the review
- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`

## Unknowns and blocked verification

- Installed builds are not checked; that follows landing.
