# A prompt whose Enter came before the TUI had loaded is sent again

## Identity

- Workday: 2026-12-22
- Session: [`ses_d68025cadffeGgP6I9MAZi391s`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d68025cadffeGgP6I9MAZi391s)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / darwin (mini)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `home-enter-unsent` (landed as `51bdd23f73`), `home-enter-popup`, `waiting-enter-permission`, `undo-restored-enter`, `startup-enter-checks`; this record on `forklog-home-enter-unsent` and `forklog-waiting-enter`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `51bdd23f73` (written as `a1ea31036f`), `4f69319ce3`, `d41a10ae5e`, `2e87723ec7`, `83d73a3362`, `b2af390134`, `f601d53afc`, `927db62b82`, `4dc50efe53`, `41f53a1200`, `5057892be9`, `a3d0dea5e3`, `2836e3dc4a`, `0c7958c16b`, `b4f57c7528`, `bdd65a6568`, `9510ab6dff`, `0c6a8c9f20`, `974ccfd7a7`, `705e41c362`, `0ee0e40393`, `4b94c8b293`, `1f420198fb` (merge), `408913b4f9`, `655c048080`, `bd32436735`, `004b1839bc` (merge), `82592d24a1` (written as `30b25eb72c`), `25a6f2a368` (written as `354e92e0f6`)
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

The forks coordinator, on what this session found while checking `4f69319ce3`:

> P2, now FIRST: the waiting Enter that is dropped when a session opens on a pending permission or question. [...] Show a "not submitted" message when the prompt returns, never send by itself, and check that the text is never lost.

> P2: the extra Enter right after `/undo`.

The forks coordinator, on the review of that round and of the loading screen:

> BLOCKER: kept text overwrites a forked prompt. [...] Fix: hand kept text only to an empty prompt, otherwise it waits for the next one.

> Say where kept text came from [...] Load the list again on Enter.

> require `profileReady` when Enter was pressed before the profile was resolved.

[`ses_d696c6f99ffegsLItLaj4RfyVS`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d696c6f99ffegsLItLaj4RfyVS), on the first version of `b2af390134`:

> if the session's messages fail to load, ordinary text can no longer be sent with Enter.

The forks coordinator, on `2836e3dc4a`:

> BLOCKER: a session that can't be opened sends the prompt into a NEW session.

Both coordinators, for a draft handed over without an Enter:

> Please show a notice as soon as the choice fails with no Enter queued, and clear it on the first edit like the others.

The forks coordinator, on `9510ab6dff`:

> an Enter counts as settled only once the refusal has been shown.

> --continue and a switch from outside: an Enter could go into another session; that is the other thing that must never happen

The forks coordinator, on `0ee0e40393`:

> Somebody who presses Tab or picks a model while a turn runs, then answers a permission, sends the next prompt on the old choice without being told.

> an edit leaves the "not available here" notice alone.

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
| `webapps/opencode` (origin) | `waiting-enter-permission` | `4f69319ce3` | `d41a10ae5e` | one commit |
| `webapps/opencode` (origin) | `undo-restored-enter` | `d41a10ae5e` | `83d73a3362` | two commits |
| `webapps/opencode` (origin) | `startup-enter-checks` | `83d73a3362` | `4dc50efe53` | four commits |
| `webapps/opencode` (origin) | `startup-enter-checks` | `4dc50efe53` | `2836e3dc4a` | four commits after review |
| `webapps/opencode` (origin) | `startup-enter-checks` | `2836e3dc4a` | `9510ab6dff` | four commits after the second review |
| `webapps/opencode` (origin) | `startup-refused-agent` | `9510ab6dff` | `0ee0e40393` | four commits after the third review |
| `webapps/opencode` (origin) | `permission-keeps-pick` | `9a2637208f` | `4b94c8b293` | one commit |
| `webapps/opencode` (origin) | `startup-refused-agent` | `0ee0e40393` | `408913b4f9` | merge of `permission-keeps-pick`, then one commit |
| `webapps/opencode` (origin) | `permission-keeps-pick` | `4b94c8b293` | `bd32436735` | two commits after review |
| `webapps/opencode` (origin) | `startup-refused-agent` | `408913b4f9` | `004b1839bc` | merge of `permission-keeps-pick` |
| `webapps/opencode` (origin) | `startup-enter-tests` | - | `354e92e0f6` | two commits, landed as `82592d24a1` and `25a6f2a368` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Instant home and session prompt](../features/2026-10-06-tui-instant-prompt.md) | fixed | `test/component/prompt-startup-draft.test.ts` |
| [Revert messages](../features/2026-10-10-tui-revert-messages.md) | changed | `test/routes/session/apply-revert.test.tsx` |
| [Follow the latest selection](../features/2026-11-18-follow-latest-selection.md) | fixed | `test/routes/session/adopt-latest-selection.test.tsx` |

## Verification

- `bun test test/component/prompt-startup-draft.test.ts` (`packages/tui`) - 4 pass; without the fix the new test fails (3 pass, 1 fail).
- `bun typecheck` in `packages/tui` - clean.
- `bun test test/component test/instant test/prompt test/routes/home-layout.test.tsx src/instant` (`packages/tui`) - 460 pass, 1 fail: the instant config test reads the user's own tui.json, fixed separately by `c825c486e0`.
- Manual surface: real binaries under scratch XDG directories in a throwaway tmux socket on mini, with a mock model. Text and Enter sent 0.3 to 3.0 s after launch on the home screen: installed `1.19.6-vt-1101` sent 0 of 11, the fixed build 11 of 11, then 20 of 20 at 0.1 s steps from 2.6 to 4.5 s. In an existing session, and with `VIBETERM_STARTUP_DRAFT_DIR` set by hand: `vt-1101` 0 of 3 in each combination, the fixed build 3 of 3.
- `4f69319ce3`: `prompt-startup-draft.test.ts` - 27 pass, 0 fail; `bun test test/component test/instant test/prompt test/routes/home-layout.test.tsx src/instant` - 484 pass, 0 fail; `bun typecheck` in `packages/tui` - clean. The handover, trailing-space, cursor and stale-popup tests failed before the change.
- Manual surface for `4f69319ce3`: a real binary under scratch XDG directories on mini with a mock model. Home screen: `see @foo`, `/tmp/foo ` and `/unknown thing` were sent, `/init` ran, `/models` opened its dialog, also with a second Enter; `/compact`, `/undo` and `/tmp/foo` showed "Not run: no such command here", also after up to three more Enters, and the first edit opened the popup. Existing session: `/nothing` showed the same message; on the version before the last review, `/models`, `/compact` (also with a second Enter) and `see @foo`. Plain text with Enter 0.3 to 3.0 s after launch, also on that version: 11 of 11 sent.
- `83d73a3362`: `bun test test/component test/routes/session/apply-revert.test.tsx test/routes/session/message-actions.test.tsx test/prompt test/routes/home-layout.test.tsx test/instant` - 505 pass, 0 fail; `bun typecheck` in `packages/tui` - clean. The new tests for `d41a10ae5e` and `2e87723ec7` fail without them.
- Manual surface for `d41a10ae5e`, run from source: text and Enter on the loading screen of a subagent's session, then to its parent. The text was in the prompt with the message, and Enter sent it. It was not checked whether the text got there by the 10 s expiry or by the prompt closing. `4dc50efe53` tests the expiry in a terminal of its own.
- `927db62b82`: the same test selection as for `83d73a3362` - 508 pass, 0 fail; `bun typecheck` - clean. The new tests for `b2af390134` and `f601d53afc` fail without them; `927db62b82` has no test. None of these was tried on screen.
- `b2af390134` was amended after review: a history that fails to load counts as loaded. Its tests answer the messages, and then the session itself, with 500.
- `41f53a1200` to `2836e3dc4a`: typecheck of `packages/tui` clean and `prompt-startup-draft`, `message-actions` and `unclaimed` tests green on each commit, 57 pass on the last. Without the fixes, the fork, menu-revert and refused-agent tests fail.
- Installed build on m1pro, 1.19.6-vt-1122 = `51bdd23f73`: 8 of 8 prompts sent once with Enter 0.6 to 2.1 s after launch, 5 in new sessions and 3 in an existing one, on the agent, model and variant shown. Real config, plugins and models, scratch database, plain tmux tabs.
- `0c7958c16b` to `9510ab6dff`: typecheck of `packages/tui` clean and the startup-draft, message-actions and instant tests green on each commit, 131 pass on the last. The new tests for the first three failed on `2836e3dc4a`; the session claims run the real startup screen in a terminal.
- Manual surface for `9510ab6dff`, run from source with a mock model: `--continue` with an Enter while loading, 2 of 2 sent into the latest session. A deleted or mistyped `-s` ID exits before the TUI starts, so the session failing after that check was tested only by tests.
- `0c6a8c9f20` to `705e41c362`: typecheck of `packages/tui` clean on each commit. The startup-draft, instant, message-actions, apply-revert and `sync-commands` tests are green; the new ones failed on `9510ab6dff`. Eleven sync tests in `test/cli/cmd/tui` failed when run from a Vibeterm shell, also on `51bdd23f73` and `9a2637208f`, because it sets `VIBETERM_BOUND_OFFSCREEN_HISTORY=1`; `0ee0e40393` fixes the fixture.
- Manual surface for `705e41c362`, run from source with a mock model: `--continue` with an Enter while loading, 2 of 2 sent into the latest session.
- `4b94c8b293`: `adopt-latest-selection.test.tsx` 21 pass; 7 of the new tests fail on `9a2637208f` (Tab and model pick with a permission and with a question, a change during a permission, coming back to the session's screen). `408913b4f9`: typecheck of `packages/tui` clean, startup-draft 61 pass, and the instant, sync, context, config and session route tests touched by this work 214 pass. Tests only, nothing of this on screen.
- The wider run of `9510ab6dff` queued on mini never started: it reached its two-hour limit in the queue.

- Missed file events, on mini: 12 of 400 renames were not reported by `fs.watch`. In a real tab with file events switched off, "wait in OpenCode" after an Enter lost the Enter on the code before `82592d24a1` and sent it once with it.
- Installed build on m1pro, `1.19.6-vt-1167`, in tabs opened by Vibeterm: early Enter on plain text and slash commands, and Escape, worked. `see @foo` became `see @explore` and stayed unsent; see [2026-12-25](./2026-12-25-enter-means-the-command.md).

## Build and install

- Build command: `bun run script/build.ts --single --skip-install --skip-embed-web-ui`, for the manual check only
- Installed artifact: not installed by this session. The forks coordinator installed all of it as `1.19.6-vt-1398` on five machines by 2026-12-25.
- Running services: not applicable

## Commit provenance

- `51bdd23f73` - record the taken-over text so it does not count as an edit
- `4f69319ce3` - answer a queued Enter on mentions, slash text and handed-over drafts
- `d41a10ae5e` - say so when a permission drops a waiting Enter, and keep unclaimed text
- `2e87723ec7` - hold Enter on the prompt `/undo` put back
- `83d73a3362` - tests only: no text left over between tests, longer waits
- `b2af390134` - keep the agent check on a second Enter while a session loads
- `f601d53afc` - tell a failed command list from an empty one
- `927db62b82` - leave Escape to a permission
- `4dc50efe53` - tests only: text no prompt claimed
- `41f53a1200` - keep startup text out of a forked prompt, and say where it is from
- `5057892be9` - hold Enter on a prompt reverted from the message menu
- `a3d0dea5e3` - ask for the commands again on Enter
- `2836e3dc4a` - check a handed-over draft's agent on an early Enter
- `0c7958c16b` - do not send a prompt into a new session when its own cannot open
- `b4f57c7528` - keep the loaded commands when a later request fails
- `bdd65a6568` - close gaps in the agent check of an early Enter
- `9510ab6dff` - say when a handed-over agent or model is not available
- `0c6a8c9f20` - never send on another agent before saying the chosen one is refused
- `974ccfd7a7` - with --continue, send only into the session OpenCode continues
- `705e41c362` - do not count an emptied command list as loaded
- `0ee0e40393` - tests only: the test config no longer depends on the shell
- `4b94c8b293` - keep the agent and model picked by hand through a permission
- `1f420198fb` - merge of `permission-keeps-pick`
- `408913b4f9` - keep saying that a handed-over choice is not available while typing
- `655c048080` - keep a pick made in an empty fork out of the session before it
- `bd32436735` - cycle the agent, model and variant only where a prompt shows them
- `004b1839bc` - merge of `permission-keeps-pick`
- `82592d24a1` - take a handed-over draft whose file event never arrives
- `25a6f2a368` - tests only: wait for the outcome, not for a turn count
- Cause: `1fb843478b` (2026-12-20, `ses_d6dd076b5ffeeAyAwaXUKx2Iwk`)
- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`

## Unknowns and blocked verification

- When no prompt mounts, the loading screen covers the session for up to 10 s, a pending permission included. Read from the code, not tried, and not changed.
- A real permission taking the prompt away, and `/undo`, were checked by tests only.
- Escape does not compete with a pending permission: the prompt is not mounted then. One Escape sent one rejection, with and without a waiting Enter.
- In tabs opened by Vibeterm only `1.19.6-vt-1167` was tried. A refused agent, a session that opens on a permission, a hand pick with a real permission or subagent, and Enter after `/undo` were not checked there.
