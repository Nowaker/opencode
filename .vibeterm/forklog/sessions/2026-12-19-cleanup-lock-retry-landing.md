# Cleanup-lock completion retry: review, interruptible retry, landing

## Identity

- Workday: 2026-12-19
- Session: `ses_d83391c98ffe48nZzeev6fqAQP`
- Agent/platform: `Sisyphus - ultraworker (anthropic/claude-opus-5-5)` / `darwin` (mini)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `cleanup-lock-retry` (from `fix/cleanup-lock-timeout`)
- Upstream base: `006d837c50` (v1.19.5)
- Source result commit(s): `0d8f9994b4`
- Forklog commit: this file's introducing commit

## User requests

Fork coordinator `ses_ef8235798ffejGr4sa22eXmVNv`, 2026-12-20 02:57Z:

> You do the fix; it's small and you already have the witness. P2, on fix/cleanup-lock-timeout rebased onto current dev-nowaker:
> 1. Land b42535e446 together with your fix 2: drop the Effect.uninterruptible around `attempt` at processor.ts:1516, plus your cancel witness as a real test (interrupt while a holder keeps BEGIN IMMEDIATE; the processor exits before the holder releases). Show it red without the removal and green with it.
> 2. Don't land 7961f56ff8 as is. Rework it as a separate commit with the idempotent subtask guard [...] If the guard turns out messier than one check, land only commit 1 and tell me; the runner recovery can wait.

## Goals

- The completion-write retry lands on `dev-nowaker` and Stop is not held up by another process's writer.

## Constraints and non-goals

- Gates on mini through `heavy-run --detach` only; no install (mini is under 50 GiB free; installs go with the normal bump).
- `7961f56ff8` (runner rerun on a dead run) not landed: the subtask guard also needs the orphaned running task part and unfinished assistant settled, so it is more than one check.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `opencode` | `dev-nowaker` | `96860eaf7e` | this commit | `b42535e446` cherry-picked onto `bc6dbc5b78`, amended, then rebased onto `96860eaf7e` as `0d8f9994b4`, `931a19d5a7` forklog cherry-picked, this record; fast-forward |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A held SQLite writer no longer ends a run at a step's completion write](../features/2026-12-14-cleanup-lock-timeout.md) | changed, landed | `0d8f9994b4` |

## Other delivered work

- Review of `fix/cleanup-lock-timeout` `931a19d5a7` (REJECT, 2026-12-15): duplicate subtask dispatch through the runner rerun, and a Stop held by the uninterruptible retry attempt.

## Verification

All runs on mini through `heavy-run --detach`, in isolated scratch trees with lockfile-identical dependencies.

- Original failure on the current tip: `cleanup-lock-timeout.test.ts` from `931a19d5a7` on bare `bc6dbc5b78` (`hrd_mxv7zjxs21ea24a0e6`) - exit 1, 0 pass / 2 fail: the run ended instead of retrying.
- Branch commits rebased onto `bc6dbc5b78` (`hrd_mxv837ny997faf2a09`): `cleanup-lock-timeout.test.ts` + `test/effect/runner.test.ts` - 36 pass / 0 fail.
- Red, Stop case on `b42535e446` rebased with the uninterruptible attempt kept (`hrd_mxvd6gxk35e1fd1f8c`) - 2 pass / 1 fail: `Stop waited for the other process's SQLite writer`.
- Green at `ce8b7c35ae` (`hrd_mxvd6hcj5747acfd3d`): `cleanup-lock-timeout`, `effect/runner`, `processor-diagnostic`, `tool-settlement-busy`, `run-state` - 48 pass / 0 fail; `processor-effect` - 20 pass / 0 fail; `bun typecheck` in `packages/opencode` - exit 0.
- `test/session/prompt.test.ts -t subtask` (`hrd_mxvk7z0l1a811ba4ed`) - 5 pass / 0 fail at `ce8b7c35ae`.
- Rebased onto `96860eaf7e` (`hrd_mxxbmjb80a56cd2cef`, at `4a8f5c70fd`): focused 48 pass / 0 fail, `processor-effect` 20 / 0, prompt subtask 5 / 0. Its typecheck failed only in `packages/tui/src/ui/text-decoration.ts`: the gate tree's dependencies predated `563508bb1c`'s extended `patches/@opentui%2Fcore@0.4.5.patch`. After `bun install --frozen-lockfile` in the worktree (`hrd_mxxcz7hb9aeef250fb`): `bun typecheck` in `packages/opencode` - exit 0; `cleanup-lock-timeout.test.ts` - 3 pass / 0 fail.

## Build and install

- Build command: not run.
- Installed artifact: not installed (normal bump; mini waits for disk).
- Running services: not applicable.

## Commit provenance

- `0d8f9994b4` - completion write retry, interruptible, with the Stop test.
- Required trailer: `AI-Session-ID: ses_d83391c98ffe48nZzeev6fqAQP`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-19-cleanup-lock-retry-landing.md
```

## Unknowns and blocked verification

- Not exercised on a live host with a long-held writer; the test reproduces it through a second real SQLite connection holding `BEGIN IMMEDIATE`.
