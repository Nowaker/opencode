# A prompt whose Enter came before the TUI had loaded is sent again

## Identity

- Workday: 2026-12-22
- Session: [`ses_d68025cadffeGgP6I9MAZi391s`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d68025cadffeGgP6I9MAZi391s)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / darwin (mini)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `home-enter-unsent` (landed as `51bdd23f73`), `home-enter-popup`; this record on `forklog-home-enter-unsent`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `51bdd23f73` (written as `a1ea31036f`), `4f69319ce3`
- Forklog commit: this file's introducing commit

## User requests

Forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), on a finding this session reported during the `agent_display` check:

> P2, first: Enter on the home screen after a slow first start sometimes leaves the prompt unsent. Someone who doesn't notice loses their prompt. Find the cause: is the text still in the composer, was Enter swallowed before the handler was mounted, or did the submit fail silently?

The same coordinator, after reviewing the first version of the follow-up (`f18f82697a`):

> BLOCKER: a second Enter sends the literal `/models` or `/compact` to the model.

[`ses_d696c6f99ffegsLItLaj4RfyVS`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d696c6f99ffegsLItLaj4RfyVS), on the same version:

> Drafts handed over by Vibeterm can still get stuck behind the popup.

> Whatever the branch does, it must end in a sent prompt, an open popup or a visible message.

The forks coordinator again, on the second version (`b7322ae189`):

> BLOCKER: an impatient Enter can start `/review`. [...] FIX: a message instead of the popup.

## Goals

- An Enter pressed while OpenCode loads sends the prompt once it has loaded.

## Constraints and non-goals

- With `startup.instant_prompt: false` an Enter during startup is still dropped, as documented.
- No landing, install or restart by this session.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` (origin) | `home-enter-unsent` | `f8770e4435` | `a1ea31036f` | one commit on `dev-nowaker` |
| `webapps/opencode` (origin) | `home-enter-popup` | `51bdd23f73` | `4f69319ce3` | one commit on `dev-nowaker` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Instant home and session prompt](../features/2026-10-06-tui-instant-prompt.md) | fixed | `test/component/prompt-startup-draft.test.ts` |

## Verification

- `bun test test/component/prompt-startup-draft.test.ts` (`packages/tui`) - 4 pass; without the fix the new test fails (3 pass, 1 fail).
- `bun typecheck` in `packages/tui` - clean.
- `bun test test/component test/instant test/prompt test/routes/home-layout.test.tsx src/instant` (`packages/tui`) - 460 pass, 1 fail: the instant config test reads the user's own tui.json, fixed separately by `c825c486e0`.
- Manual surface: real binaries under scratch XDG directories in a throwaway tmux socket on mini, with a mock model. Text and Enter sent 0.3 to 3.0 s after launch on the home screen: installed `1.19.6-vt-1101` sent 0 of 11, the fixed build 11 of 11, then 20 of 20 at 0.1 s steps from 2.6 to 4.5 s. In an existing session, and with `VIBETERM_STARTUP_DRAFT_DIR` set by hand: `vt-1101` 0 of 3 in each combination, the fixed build 3 of 3.
- `4f69319ce3`: `prompt-startup-draft.test.ts` - 27 pass, 0 fail; `bun test test/component test/instant test/prompt test/routes/home-layout.test.tsx src/instant` - 484 pass, 0 fail; `bun typecheck` in `packages/tui` - clean. The handover, trailing-space, cursor and stale-popup tests failed before the change.
- Manual surface for `4f69319ce3`: a real binary under scratch XDG directories on mini with a mock model. Home screen: `see @foo`, `/tmp/foo ` and `/unknown thing` were sent, `/init` ran, `/models` opened its dialog, also with a second Enter; `/compact`, `/undo` and `/tmp/foo` showed "Not run: no such command here", also after up to three more Enters, and the first edit opened the popup. Existing session: `/nothing` showed the same message; on the version before the last review, `/models`, `/compact` (also with a second Enter) and `see @foo`. Plain text with Enter 0.3 to 3.0 s after launch, also on that version: 11 of 11 sent.

## Build and install

- Build command: `bun run script/build.ts --single --skip-install --skip-embed-web-ui`, for the manual check only
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `51bdd23f73` - record the taken-over text so it does not count as an edit
- `4f69319ce3` - answer a queued Enter on mentions, slash text and handed-over drafts
- Cause: `1fb843478b` (2026-12-20, `ses_d6dd076b5ffeeAyAwaXUKx2Iwk`)
- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`

## Unknowns and blocked verification

- A permission or question pending when the session opens removes the prompt, and with it a waiting Enter: the text comes back unsent and without a message. Not fixed here.
- Escape does not compete with a pending permission: the prompt is not mounted then. One Escape sent one rejection, with and without a waiting Enter.
- Neither commit was tried in a tab opened by Vibeterm itself. The two-step handover is covered by tests that write the request files.
