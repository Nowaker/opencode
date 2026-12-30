# A capture model is never stored in recents

## Identity

- Workday: 2026-12-30 (America/Chicago)
- Session: [`ses_d634c17e0fferRhd91KgXTAE6Z`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d634c17e0fferRhd91KgXTAE6Z)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-5` / opencode `1.19.6-vt-1034-f5019b302d`, linux (desktop)
- Repository: `Nowaker/opencode` (GitLab `origin`, GitHub `nowaker-github`)
- Integration branch: `dev-nowaker`
- Development branch(es): `debug-not-recent` (source), `debug-not-recent-forklog` (this record, on top of it)
- Upstream base: `f5019b302d` (`v1.19.6` line)
- Source result commit(s): `ff4af67679`
- Forklog commit: this file's introducing commit

## User requests

From the Meridian coordinator ([`ses_fe8a27c6effe6KEx3TRNvOLgUo`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_fe8a27c6effe6KEx3TRNvOLgUo)), 2026-12-30:

> Please write the fork part yourself (P3, the session transfer goes first): in the OpenCode fork, a debug pick must never become the default for a session or agent that names no model, neither in the TUI (packages/tui/src/context/local.tsx) nor on the server (Provider.defaultModel). Keep it visible in the picker's recent list if that is easy, and skip it only where the list is read as a default. Then Vibeterm's readers that mirror that rule (agents-models-ls, the loader, the delivery catalog) and the FEATURES sentence follow in one opencode-tools commit on b7057cab3e. Test: one debug turn, then a new session without a model starts on the model used before it.

From the fork coordinator ([`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu)), the same day:

> My wish for the fork half: a debug model is never stored in recent at all, instead of being skipped when it is read.

> Please do write the forklog session record and the feature entry, on a branch of their own on top of it, and send the SHA to ses_d63614081ffe and me by then.

## Goals

- One debug pick, then a new session without a model starts on the model used before it.

## Constraints and non-goals

- No landing, build or install from this session: `ff4af67679` goes into the OpenCode version after `fc47228218`, which the fork coordinator orders.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `Nowaker/opencode` | `debug-not-recent` | `6b432bee62` (`dev-nowaker`) | `ff4af67679` | commit, pushed to both remotes |
| `Nowaker/opencode` | `debug-not-recent-forklog` | `ff4af67679` | this record's commit | commit |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A Meridian capture model never becomes the model a new session starts on](../features/2026-12-30-capture-model-not-recent.md) | new | `local.test.ts`, the TUI run below |

## Other delivered work

- `opencode-tools` `d9c1ca6f1d` on `feat/meridian-debug-providers` (on `b7057cab3e`): FEATURES.md and the `meridian-profile-models` README say a debug pick never becomes a session's default model. It lands together with `b7057cab3e`, only once a fork build holding `ff4af67679` is installed on every machine that gets them.

## Verification

- `bun test test/context/local.test.ts` in `packages/tui` - 3 pass.
- `bun typecheck` in `packages/tui` - clean.
- Manual surface: a TUI from the branch with scratch XDG directories and a throwaway tmux socket. Picking the capture model left `recent` unchanged; a new TUI on the same state started on the plain model used before it. The control run on unchanged `dev-nowaker` started the new TUI on the capture model.

## Build and install

- Build command: not run
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `ff4af67679` - `fix(tui): never store a capture model in recents`
- Required trailer: `AI-Session-ID: ses_d634c17e0fferRhd91KgXTAE6Z`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-30-capture-model-not-recent.md
```

## Unknowns and blocked verification

- Not run on an installed build: that waits for the version after `fc47228218`.
