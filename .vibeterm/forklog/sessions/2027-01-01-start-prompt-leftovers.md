# What `--prompt` leaves behind when it is not sent

## Identity

- Workday: 2027-01-01; `504f587694` was written on 2026-12-30
- Session: `ses_d68025cadffeGgP6I9MAZi391s`
- Agent/platform: Sisyphus - ultraworker / macOS (mini), tested on the desktop
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `startup-prompt-rest`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `504f587694`, `1fd7ca5eff`
- Forklog commit: this file's introducing commit

## User requests

None from a person. They are the follow-ups of the review of `ed794d2a3f`.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [`--prompt` goes out once](../features/2026-12-30-start-prompt-goes-out.md) | changed | `home-startup-prompt.test.tsx` |

## Verification

- Four new cases in `home-startup-prompt.test.tsx` fail without `1fd7ca5eff`; the file passes whole (33). The prompt, route, history and app-lifecycle tests of `packages/tui` pass (634) with `VIBETERM_BOUND_OFFSCREEN_HISTORY` 0 and 1. Types clean.

## Build and install

- Not installed yet.

## Commit provenance

- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`
