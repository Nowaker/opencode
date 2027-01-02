# A prompt goes out on the agent and model shown at Enter

## Identity

- Workday: 2027-01-01
- Session: `ses_d68025cadffeGgP6I9MAZi391s`
- Agent/platform: Sisyphus - ultraworker / macOS (mini), tested on other machines
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `enter-keeps-pick`, `enter-keeps-pick-2`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `0e8e987eea`, `377c236d72`
- Forklog commit: this file's introducing commit

## User requests

None from a person. Found while checking vt-2476 in a real tab: the tab stood still for a moment, Tab was pressed right behind Enter, and the prompt went to the other agent.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Hand pick stays](../features/2026-12-24-hand-pick-stays.md) | changed | `prompt-enter-pick.test.ts`, `adopt-latest-selection.test.tsx` |

## Verification

- `prompt-enter-pick.test.ts` and two new cases in `adopt-latest-selection.test.tsx` fail without the change. The prompt, route and local-context tests of `packages/tui` pass (466), and so do the two session files (89), each with `VIBETERM_BOUND_OFFSCREEN_HISTORY` 0 and 1. Types of `packages/tui` and `packages/opencode` clean.
- A reader for `ses_d63d4bd4cffe1wuhnRs1HsBQAu` found what the second commit fixes.

## Build and install

- Not installed yet.

## Commit provenance

- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`
