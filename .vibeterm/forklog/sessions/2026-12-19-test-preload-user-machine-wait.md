# Test preload waits on the user's own machine

## Identity

- Workday: 2026-12-19
- Session: `ses_d6ffdd3f4ffewe4ox6S6GnehwJ`
- Agent/platform: `Sisyphus - ultraworker` (anthropic/claude-opus-5-5) / opencode on hania-arch
- Repository: `Nowaker/opencode` (hania-arch `~/projects/webapps/opencode`)
- Integration branch: `dev-nowaker`
- Development branch(es): `test-preload-user-machine-wait`
- Upstream base: `006d837c50` (v1.19.5)
- Source result commit(s): `6aca4d75ec`
- Forklog commit: this file's introducing commit

## User requests

> Also cover the opencode fork: its `bun test`/`bun typecheck`/turbo do not use opencode-tools' preload. Find whether the fork has a test preload where an equivalent check (calling into the same idle reader, or a tiny standalone script) can live; if it needs a fork change, make it on dev-nowaker (both remotes) or report why not.

## Goals

- A whole fork test suite on the user's machine waits while they are active, through Vibeterm's `vibeterm-user-machine-wait`.

## Constraints and non-goals

- No hard-coded Vibeterm path; a host without the command is unaffected.
- Typechecks and turbo are left to Vibeterm's doctor row.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `Nowaker/opencode` | `dev-nowaker` | `8891b92495` | landing commit | rebase and fast-forward of `test-preload-user-machine-wait` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A whole test suite waits on the user's own machine while they use it](../features/2026-12-19-test-preload-user-machine-wait.md) | added | `6aca4d75ec` |

## Other delivered work

- opencode-tools: the heavy-run user-machine gate, `vibeterm-user-machine-wait` and doctor row `user-machine-heavy-runs` (branch `feat/heavy-run-user-machine`).

## Verification

- `bun test test/util/data-url.test.ts` (hania-arch) - preload went ahead; the one failure is a pre-existing `afterAll` teardown timeout under load 83, reproduced with the hook inert.

## Build and install

- Build command: not run (test-only change; the installed binary does not include tests).
- Installed artifact: not installed.
- Running services: not applicable.

## Commit provenance

- `6aca4d75ec` - the preload hook.
- Required trailer: `AI-Session-ID: ses_d6ffdd3f4ffewe4ox6S6GnehwJ`

## Unknowns and blocked verification

- Not exercised on m4max itself: starting a suite there to watch it wait is what this change prevents. The wait's decision is unit-tested in opencode-tools.
