# A prompt whose Enter came before the TUI had loaded is sent again

## Identity

- Workday: 2026-12-22
- Session: [`ses_d68025cadffeGgP6I9MAZi391s`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d68025cadffeGgP6I9MAZi391s)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / darwin (mini)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `home-enter-unsent`; this record on `forklog-home-enter-unsent`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `a1ea31036f`
- Forklog commit: this file's introducing commit

## User requests

Forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), on a finding this session reported during the `agent_display` check:

> P2, first: Enter on the home screen after a slow first start sometimes leaves the prompt unsent. Someone who doesn't notice loses their prompt. Find the cause: is the text still in the composer, was Enter swallowed before the handler was mounted, or did the submit fail silently?

## Goals

- An Enter pressed while OpenCode loads sends the prompt once it has loaded.

## Constraints and non-goals

- With `startup.instant_prompt: false` an Enter during startup is still dropped, as documented.
- No landing, install or restart by this session.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` (origin) | `home-enter-unsent` | `f8770e4435` | `a1ea31036f` | one commit on `dev-nowaker` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Instant home and session prompt](../features/2026-10-06-tui-instant-prompt.md) | fixed | `test/component/prompt-startup-draft.test.ts` |

## Verification

- `bun test test/component/prompt-startup-draft.test.ts` (`packages/tui`) - 4 pass; without the fix the new test fails (3 pass, 1 fail).
- `bun typecheck` in `packages/tui` - clean.
- `bun test test/component test/instant test/prompt test/routes/home-layout.test.tsx src/instant` (`packages/tui`) - 460 pass, 1 fail: the instant config test reads the user's own tui.json, fixed separately by `c825c486e0`.
- Manual surface: real binaries under scratch XDG directories in a throwaway tmux socket on mini, with a mock model. Text and Enter sent 0.3 to 3.0 s after launch on the home screen: installed `1.19.6-vt-1101` sent 0 of 11, the fixed build 11 of 11, then 20 of 20 at 0.1 s steps from 2.6 to 4.5 s. In an existing session, and with `VIBETERM_STARTUP_DRAFT_DIR` set by hand: `vt-1101` 0 of 3 in each combination, the fixed build 3 of 3.

## Build and install

- Build command: `bun run script/build.ts --single --skip-install --skip-embed-web-ui`, for the manual check only
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `a1ea31036f` - record the taken-over text so it does not count as an edit
- Cause: `1fb843478b` (2026-12-20, `ses_d6dd076b5ffeeAyAwaXUKx2Iwk`)
- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`

## Unknowns and blocked verification

- Not tried in a tab opened by Vibeterm itself.
