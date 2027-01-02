# Pop-ups of plugins follow `agent_display`

## Identity

- Workday: 2027-01-01; `aba2b1165b` was written on 2026-12-22
- Session: [`ses_d68025cadffeGgP6I9MAZi391s`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d68025cadffeGgP6I9MAZi391s)
- Agent/platform: Sisyphus - ultraworker / macOS (mini), tested on the desktop
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `toast-agent-names`, `toast-agent-names-2`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `aba2b1165b`, `c1d929d13a`, `b6e5fdc8f3`
- Forklog commit: this file's introducing commit

## User requests

Damian, relayed by `ses_d696c6f99ffegsLItLaj4RfyVS`:

> for each location where we display agent name, have a setting for full name, shortened name, none, and (where it makes sense) for agent colored square icon to be shown or not.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [`agent_display`](../features/2026-12-21-agent-display.md) | changed | `agent-display-toast.test.tsx`, `agent-display.test.ts`, `httpapi-sdk.test.ts`, `subagent-data.test.ts`, `scrollback.surface.test.ts` |

## Verification

- OpenCode from source in a sandbox, with a plugin that runs the real `TaskToastManager` of oh-my-openagent (`ef41896ae8`), so the pop-up went through the server and its event. With `full`, `shortened` and `none`, each with a task named by agent, by agent and category, and by model. `Atlas - Plan Executor` and `atlas - Reviewer`, which shorten alike, keep their full names. A subagent read the screenshots: no empty brackets, stray characters or cut text; long lines wrap.
- The same oh-my-openagent on vt-2476, which does not know `parts`: full names, nothing missing.
- `test/cli/run` and `httpapi-sdk.test.ts` (`packages/opencode`) 218 pass; the two new `--mini` cases fail without `c1d929d13a`. Types of `tui` and `opencode` clean.

## Build and install

- Not installed yet. The other half is `ef41896ae8` in oh-my-openagent; either one works without the other.

## Commit provenance

- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`
