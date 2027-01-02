# What loads late or was sent before is not taken for a pick by hand

## Identity

- Workday: 2027-01-01
- Session: `ses_d68025cadffeGgP6I9MAZi391s`
- Agent/platform: Sisyphus - ultraworker / macOS (mini), tested on the desktop
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `first-pick-loaded`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `d741ab64ca`
- Forklog commit: this file's introducing commit

## User requests

None from a person. `ses_d696c6f99ffegsLItLaj4RfyVS` found the first point and the second, a reader of `ses_d63d4bd4cffe1wuhnRs1HsBQAu` the second and the third.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Hand pick stays](../features/2026-12-24-hand-pick-stays.md) | changed | `adopt-latest-selection.test.tsx` |

## Verification

- Three new cases in `adopt-latest-selection.test.tsx` fail without the change. The prompt, route and local-context tests of `packages/tui` pass (470), and so do all session tests (717), each with `VIBETERM_BOUND_OFFSCREEN_HISTORY` 0 and 1. Types of `tui` and `opencode` clean.
- In the tests the prompt did nothing before the agents had loaded, also with `OPENCODE_FAST_BOOT`, so late agents were not a problem there. The late `model.json` is held back with a named pipe.

## Build and install

- Not installed yet.

## Commit provenance

- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`
