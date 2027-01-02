# Plugins start again after Restart on the crash screen

## Identity

- Workday: 2026-12-30, real-tab checks until 2027-01-02
- Session: `ses_d68025cadffeGgP6I9MAZi391s`
- Agent/platform: Sisyphus - ultraworker / macOS (mini), tested on other machines
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `plugins-after-restart`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `576e60aa7b`, `e4bb7c7066`, `00769c08d2`
- Forklog commit: this file's introducing commit

## User requests

None from a person. `ses_d696c6f99ffegsLItLaj4RfyVS`, 2027-01-02:

> Finish the crash-restart list in a real tab, your current item: a prompt from another session while the crash screen is up and after Restart, restarting the tab from the crash screen, a crash right after Enter, no doubles in the side bar or /drafts. Then the forklog entry for the plugin fix.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Plugins after Restart](../features/2026-12-30-plugins-after-restart.md) | new | `plugin-restart-runtime.test.ts`, `plugin-lifecycle.test.ts` |

## Verification

In real Vibeterm tabs on hania-arch, with `00769c08d2` merged on `6fcdde15ce` and the opencode-tools branch `drafts-on-master` (`c7ede561c9`):

- A prompt from another session, sent while the crash screen is up and again after Restart: each was stored and answered once, and the unsent text stayed.
- `vibeterm_restart_tab` on the crash screen and after Restart: one tab, the text back once.
- After Restart the side bar, the palette and the slash list show each entry as often as before. vt-2476, without the fix, didn't get through this test.
- A text cleared after Restart stayed under "Waiting here" in `/drafts`. The cause was in opencode-tools; with `62a6f4afb3` there it is listed only as cleared.

A crash right after Enter was checked on the desktop on 2026-12-31: the text came back once, and was not sent twice.

## Build and install

- Not installed yet. Held until opencode-tools `5fe59c4d74` is live.

## Commit provenance

- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`
