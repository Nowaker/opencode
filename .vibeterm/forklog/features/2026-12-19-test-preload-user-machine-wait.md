# A whole test suite waits on the user's own machine while they use it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `test-preload-user-machine-wait`
- First local commit: `6aca4d75ec`
- Current local commit(s): `6aca4d75ec`
- Upstream base when introduced: `006d837c50` (v1.19.5)
- Last checked against upstream: `006d837c50`

## Original request

From the cluster coordinator `ses_db3847fb5ffejnoEK26vSvBe4c`, relayed by the fork coordinator `ses_ef8235798ffejGr4sa22eXmVNv`:

> test suites keep landing on m4max, Damian's laptop. This hour: [...] an opencode fork `bun test test/session/auto-switch-v1-matrix.test.ts compaction.test.ts` [...] m4max load peaked at 19+ and stalled plain-id routing fleet-wide. Each worker apologises and the next one does it again, so the fix has to be in the system: a heavy test run started on a host whose settings mark it as the user's machine (m4max) gets offloaded to mini or hania-arch automatically, or waits while the user is active, with a clear message naming where to run it.

> Also cover the opencode fork: its `bun test`/`bun typecheck`/turbo do not use opencode-tools' preload. Find whether the fork has a test preload where an equivalent check (calling into the same idle reader, or a tiny standalone script) can live; if it needs a fork change, make it on dev-nowaker (both remotes) or report why not.

## Goals

- On a Vibeterm host whose `aiAccess` hint sets `idleSeconds` for this machine, a whole `packages/opencode` test suite waits while the user is active, for at most `heavyRun.userMachineWait`, and exits 75 naming the machines to run it on instead.
- One or two named test files, and hosts without Vibeterm, are unaffected.

## Non-goals

- `bun typecheck`, `tsgo` and turbo: they have no preload. Vibeterm's doctor row `user-machine-heavy-runs` names them when they run there.
- Taking Vibeterm's heavy-run memory slot: the wait is only the user-machine check.

## Rationale and constraints

- The decision, the idle reader and the message live in opencode-tools (`_lib/heavy-run/user-machine.ts`); the fork only calls its public command `vibeterm-user-machine-wait --for-test-run`, found on PATH, so no Vibeterm path is hard-coded here.
- The command reads the parent `bun test`'s own command line to tell a small run from a suite, since the preload cannot see its arguments.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `6aca4d75ec` | 2026-12-19 | the preload runs `vibeterm-user-machine-wait --for-test-run` and exits 75 when it does | `packages/opencode/test/preload.ts` |

## Verification

- `bun test test/util/data-url.test.ts` with the command on PATH (hania-arch, not a user's machine) - the preload went ahead; 2 pass, 1 fail in the `afterAll` teardown, which failed the same way with the command off PATH at load 83 (pre-existing teardown timeout under load).
- The command's own behavior is covered by opencode-tools' `_lib/heavy-run/user-machine.test.ts`.

## Timeline

- 2026-12-19 [`ses_d6ffdd3f4ffewe4ox6S6GnehwJ`](../sessions/2026-12-19-test-preload-user-machine-wait.md) - initial build. Evidence: `6aca4d75ec`.

## Current maintenance notes

- If upstream rewrites `test/preload.ts`, keep the call before any import from `src/`, so a held run exits before the suite starts.
