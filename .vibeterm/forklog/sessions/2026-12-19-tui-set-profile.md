# A TUI plugin sets the composer's agent, model and variant

## Identity

- Workday: 2026-12-19
- Session: [`ses_d71ca1954ffedZzhSVJ2S6IdlL`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d71ca1954ffedZzhSVJ2S6IdlL)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-5` / darwin (mini), heavy steps on hania-arch
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `tui-set-profile`
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `34abf7d68b`
- Forklog commit: this file's introducing commit

## User requests

Fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv), quoting Damian through the TUI-plumbing coordinator [`ses_d887e9c9affebQndlW8hi6e2s4`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d887e9c9affebQndlW8hi6e2s4):

> session loading screen takes a very long time to let me see the agent the session will use. and switching it is impossible (i think). speed it up. make it show up as fast as possible ... and make tab/shift-tab switch agents. make it FAST. it can use cached values. it doesn't have to be PERFECT. agent/model/variant changeable.

> a TUI plugin API that sets agent, model and variant directly, for example `api.prompt.replace({ text, agent, model, variant })` or a sibling `api.prompt.setProfile(...)`, so the loader can apply any model, not only the ones on the recent list, without driving keys.

## Goals

- `api.prompt.setProfile` sets any subset of agent, model and variant as the pickers do, refuses invalid input with a typed reason, and `api.prompt.setsProfile` advertises it.

## Constraints and non-goals

- No opencode-tools edits; the composer bridge route belongs to the loader worker [`ses_d72245304ffel5065MrPgatEIa`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d72245304ffel5065MrPgatEIa).
- No overlap with `next-turn-admission` (per-turn `replace({ promptOptions })`); its worker [`ses_d71ec0aeeffey7ILFyfdD3I4Q5`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d71ec0aeeffey7ILFyfdD3I4Q5) was told what changed.
- Heavy runs on hania-arch through its heavy-run queue; no QA on a live socket or the live database.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` (origin, nowaker-github) | `dev-nowaker` | `482805e2b4` | `34abf7d68b` | fast-forward with one feature commit |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A TUI plugin sets the composer's agent, model and variant](../features/2026-12-19-tui-set-profile.md) | new | `test/routes/session/set-profile.test.tsx` |

## Verification

- `bun test test/routes/session/set-profile.test.tsx test/routes/session/adopt-latest-selection.test.tsx test/prompt-control.test.ts` (packages/tui, hania-arch) - 48 pass, 0 fail.
- `bun typecheck` in packages/tui and packages/plugin (hania-arch) - clean.

## Build and install

- Build command: `bun heavy-run.ts --priority high -- bash .vibeterm/build.sh` on hania-arch, m4max and mini; mini also with `OPENCODE_INSTALL=/Volumes/projects/nowaker/opencode-build/bin/opencode` (54 GiB free afterwards).
- Installed artifact: `1.19.5-vt-887-006d837c50` on hania-arch, m4max and mini (both paths); each binary contains `setsProfile`.
- Running services: none restarted; existing tabs keep their binary until their own restart.

## Commit provenance

- `34abf7d68b` - `api.prompt.profile`, `setProfile`, `setsProfile`
- Required trailer: `AI-Session-ID: ses_d71ca1954ffedZzhSVJ2S6IdlL`

## Unknowns and blocked verification

- No live Vibeterm check: the opencode-tools bridge route that calls it does not exist yet.
