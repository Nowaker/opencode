# Opening a session keeps its model, and Enter means what was typed

## Identity

- Workday: 2026-12-25
- Session: [`ses_d68025cadffeGgP6I9MAZi391s`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d68025cadffeGgP6I9MAZi391s)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / darwin (mini)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `open-keeps-bump`, `popup-submit`, `startup-draft-followups`, `gone-agent-follows-bump`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `d207422aa0` to `a4557800b1`; the other branch tips below had not landed when this was written
- Forklog commit: this file's introducing commit

## User requests

Forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), after accepting `abb00cf31b`:

> opening a session can undo a model bump, because the history that loads after the row still names the old model.

> an OMO background notice must not move the selection when the row is known.

> a !command, and a send on a one-turn or next-turn override, don't release the hold.

> ignore a plan_exit part that has time.compacted.

The same, after accepting `354e92e0f6`:

> If an accepted offer ends without a commit, show "Not submitted: press Enter to send it".

> Keep polling when the watcher fails

The same, on `/one` and Enter in a new tab, which opened OMO's "OmO Native" dialog:

> a typed name that is EXACTLY a command is never replaced by a fuzzy match on Enter, and if the list isn't complete yet, Enter waits instead of taking the best match so far.

[`ses_d696c6f99ffegsLItLaj4RfyVS`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d696c6f99ffegsLItLaj4RfyVS), on `2357fbf9df`, confirmed by the forks coordinator:

> remember the entry that was highlighted when Enter was pressed. Once the list is complete, take it if it is still the first match for that text; otherwise show the message.

> For an Enter pressed in the popup, please do what the loaded popup does: fill in the name and leave it there.

The forks coordinator, on the review of `041995af15`:

> agent gone -> only the agent from the newest prompt, the stored provider, model and variant stay; model gone -> model and variant from the newest prompt, the stored agent stays if it works; both gone -> both.

## Goals

- Opening a session does not undo a model bump.
- An Enter sends the text or runs the command that was typed, never the closest match, and never without a word when it does neither.

## Constraints and non-goals

- An unsent pick still does not survive a session switch or a tab restart.
- No landing, install or restart by this session.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` (origin) | `open-keeps-bump` | `e351c93275` | `a4557800b1` | seven commits, landed unchanged on 2026-12-26 |
| `webapps/opencode` (origin) | `popup-submit` | `bb46d4af7d` | `d344bcbae0` | five commits, not landed; before the rebase of 2026-12-29 `3ce0ab60b5` on `e351c93275` |
| `webapps/opencode` (origin) | `startup-draft-followups` | `e351c93275` | `f8e2e12f5b` | five commits, not landed; merges cleanly with the other two |
| `webapps/opencode` (origin) | `gone-agent-follows-bump` | `d344bcbae0` | `042f80e99e` | two commits on `popup-submit`, not landed; before the rebase `c09965f7bd` |
| `nowaker/opencode-tools` (origin) | `fix-handoff-enter-popup` | `07fcebe758` | `1fcd12495d` | one commit, not landed; before the rebase of 2026-12-29 `caac9437f8`. Its base no longer presses Enter, so that part of it is gone |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Hand pick stays](../features/2026-12-24-hand-pick-stays.md) and [Follow the latest selection](../features/2026-11-18-follow-latest-selection.md) | changed; `gone-agent-follows-bump` not landed | `test/routes/session/adopt-latest-selection.test.tsx` |
| [Instant home and session prompt](../features/2026-10-06-tui-instant-prompt.md) | written, not landed | `test/component/prompt-popup-submit.test.ts`, `test/component/prompt-startup-draft.test.ts`, `test/instant/startup-draft.test.ts` |

## Verification

- On mini, on 2026-12-25 and 26. "Old source" is the same test file on the source without the fix.
- `open-keeps-bump` `a4557800b1`: `adopt-latest-selection.test.tsx` 52 pass; its six new tests fail on `041995af15`. Typecheck of core, opencode and tui clean, 467 session and context tests pass, 435 engine tests pass and 2 are skipped (run by `ses_d696c6f99ffegsLItLaj4RfyVS`). The five new tests of `ef3ddf04f6` fail on `e351c93275`.
- `gone-agent-follows-bump` `c09965f7bd`, on the NAS on 2026-12-28: `adopt-latest-selection.test.tsx` 55 pass, twice; two of its three new tests fail on `a4557800b1`, the third guards what already held. The five other files that use the changed fixture (38 tests) and the full typecheck passed on `fd8bef4329`, which differs only in two tests.
- `popup-submit` `3ce0ab60b5`: typecheck clean, 177 pass. Of the new tests, 13 fail on `e351c93275`, four on `2b936e9041`, two on `2357fbf9df`.
- `startup-draft-followups` `f8e2e12f5b`: typecheck clean, 145 pass. Four new tests fail on `eb5450092f`; five of the earlier ones fail on `e351c93275`.
- The rebase of 2026-12-29 onto `bb46d4af7d` changed two places in `component/prompt/index.tsx`. `popup-submit` lost the lines that ran a TUI command, which `submitInner()` does by now. `gone-agent-follows-bump` settles agent and model apart on top of the base's handling of Default, in `fromRow()`.
- Two waits for the command list stay, for two cases. `commandNamesKnown()` (5 s, `76f68d19b3`) is for a TUI command typed in full with the popup closed: the project may have one of that name. `holdCommand()` (15 s) is for an Enter in the popup on a name no TUI command has.
- The first run on the new base failed two tests of `prompt-slash-typed-out.test.tsx`, both rightly. The submit past an open popup ran a slash command for every caller of `api.prompt.submit`, Vibeterm's delivery fallback included, so a delivered `/abort` could have run; `3fd833b9ca` sends such text as text. And a name typed in full took OpenCode's command where the popup listed the project's first. `d344bcbae0` fixes both. Vibeterm sets `typed` only on the loading screen's bound submit (`1fcd12495d` in opencode-tools), so without that commit `/models` sent from there goes to the model, as before these branches.
- On GitHub on 2026-12-29, over the six prompt and selection test files, with `VIBETERM_BOUND_OFFSCREEN_HISTORY` 0 and 1 alike: `popup-submit` `d344bcbae0` 206 pass, `gone-agent-follows-bump` `042f80e99e` 209 pass, that merged with `f8e2e12f5b` 220 pass. Typecheck of `packages/tui` clean on each. 24 of the tests fail with `packages/tui/src` of `bb46d4af7d`.
- The full suite on that merge: `packages/tui` 2241 pass, 0 fail. Red there and not in the base's last run are `prompt-origin.test.ts`, which others are looking into on plain `bb46d4af7d`, and `snapshot.test.ts`, red in the baseline `e351c93275` too.
- On the real loading screen only an earlier form of `popup-submit` (`a2f7cbc21a`) was tried, with its opencode-tools half (`5691564d5`), run from source with a mock model and without this repository's own config: `see @foo` and `/nosuchthing please` were sent as text and `/models` opened its dialog.

## Build and install

- Build command: not run
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `d207422aa0` - keep a model bump when a session's history loads after its row
- `09bc8f1a25` - an OMO background notice does not move the picked agent or model
- `8566677506` - a `!command` or a one-turn prompt does not release a hand pick
- `ef3ddf04f6` - ignore a `plan_exit` or `plan_enter` that pruning publishes again
- `20dcfb4cc0`, `041995af15`, `a4557800b1` - a session whose own agent or model is gone takes the missing half from its newest prompt, in whichever order the two load; a missing model no longer resets the variant of the model that stays
- `988e52a968` - an open session whose own agent is gone follows a model bump; a row on a subagent or a hidden agent gives neither agent nor model
- `042f80e99e` - tests only: wait for the row under the agent it names
- `c04958d913` - let Vibeterm send a draft while its `@` or `/` popup is open
- `b6fe0c9618` - Enter in the `/` popup means the command typed, and waits while the server's commands are not known
- `59b4068f40` - an Enter held in the popup takes the best match of that moment if it still is the best one, and fills in a server's command instead of running it
- `bf4d7e65de` - tests only: wait for what the popup really shows
- `d344bcbae0` - a slash command in submitted text runs only for a person's Enter handed over (`typed`); a name both the project and OpenCode have means the one the popup lists first
- `83f84ac492` - keep looking for a handed-over draft when its file watcher fails
- `e115844013` - read a handed-over draft again after a failed read
- `a5cfa37a40` - tests only: the recheck for a handed-over draft stops
- `eb5450092f` - say that a draft was not submitted when Vibeterm gives up on it
- `f8e2e12f5b` - look less often after a minute without an offer and stop after 30, and say so when a commit with an Enter is refused
- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`

The commits of `popup-submit` and `gone-agent-follows-bump` are named as rebased on 2026-12-29. Verification above names them by their earlier SHAs where it was done on those.

## Unknowns and blocked verification

- `GET /command` can take long on the first request. Run from source in a worktree it had not answered after about 20 s; the last step seen was just before the tool registry was read. The installed OpenCode took 10.7 s in the main checkout, asked first, and then 2.1 s in a worktree without `.opencode/node_modules`. Both runs used an empty scratch config directory, into which OpenCode also installs packages, so these times do not say whether the wait is an npm install (`Config.waitForDependencies`). While it lasts, an Enter on a name OpenCode itself does not have waits up to 15 s and then says that the commands did not load.
- A guard for text typed right behind a held Enter was written and dropped: its test passed without it too. Why was not established.
- A session whose own agent is gone does not follow a model bump while its tab is open. That was so before these branches; `988e52a968` changes it.
- A session whose model is gone and whose only prompt is an OMO notice opens on the default. Decided by the forks coordinator.
