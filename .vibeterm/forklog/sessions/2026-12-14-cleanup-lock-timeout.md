# Turn survives SQLITE_BUSY in cleanup; queued prompts restart

## Identity

- Workday: 2026-12-14
- Session: `ses_d86e9f743ffeKcPD2z63QkKhxP`
- Agent/platform: `Sisyphus (anthropic/claude-opus-5-5)` / `linux` (hania-arch)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/cleanup-lock-timeout`
- Upstream base: `006d837c50` (v1.19.5)
- Source result commit(s): `b42535e446`, `7961f56ff8`
- Forklog commit: this file's introducing commit

## User requests

Damian, 2026-12-15 07:00Z, about m2pro session `ses_d881405d1ffeiEwngB0jj1D0c8`, relayed by fork coordinator `ses_ef8235798ffejGr4sa22eXmVNv`:

> i honestly can't say what this session is doing. it doesn't seem to have any running tool call, thres's a message queued. ... whatever got this session stuck needs a systemic fix.

## Goals

- The completion write in `SessionProcessor.cleanup` survives an acquire timeout and never turns into a run-ending defect.
- A run that ends in a defect never strands queued prompts.
- Log the write-lock holder on an acquire timeout if the code can know it cheaply.

## Constraints and non-goals

- No build, install or push (`dev-nowaker` push hold); no live opencode data, config or tab restarts.
- The lock holder is not knowable from the waiting process (SQLite has no cross-process owner API); the holder's own `sqlite write lock held` warning is the record to correlate. No code added for it.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `opencode` | `fix/cleanup-lock-timeout` | `0976097edf` | this commit | two fix commits, then this forklog commit; not landed |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A held SQLite writer no longer ends a run or strands its queued prompts](../features/2026-12-14-cleanup-lock-timeout.md) | introduced | `b42535e446`, `7961f56ff8` |

## Other delivered work

- None.

## Verification

- `bun run test test/session/cleanup-lock-timeout.test.ts` - red 0 pass / 2 fail before the fix, the cause `Die(SqlError LockTimeoutError: database is locked)` as on m2pro; green 2 pass after.
- `bun run test test/effect/runner.test.ts` - red 32 pass / 2 fail before the fix; green 34 pass after.
- `bun run test test/session/processor-diagnostic.test.ts test/session/tool-settlement-busy.test.ts` - 7 pass.
- `bun run test test/session/run-state.test.ts test/session/processor-effect.test.ts` - 25 pass, 1 fail: a `processor-effect` retry test runs past 100 s in this pair. It fails the same way on the untouched base `0976097edf` (`retry network_error finish reasons`, 140 s) and passes alone (7 s); pre-existing.
- `bun typecheck` in `packages/opencode` - exit 0.

## Build and install

- Build command: not run (hold; only the mini builds).
- Installed artifact: not installed.
- Running services: not applicable.

## Commit provenance

- `b42535e446` - completion write retry in `SessionProcessor.cleanup`.
- `7961f56ff8` - one fresh run after a run dies with unread joined input.
- Required trailer: `AI-Session-ID: ses_d86e9f743ffeKcPD2z63QkKhxP`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-14-cleanup-lock-timeout.md
```

## Historical evidence carried forward

- Diagnosis by worker `ses_d87077ea9ffeoFGHCxj6IZM81p`: 06:54:51.800Z `failed ref=err_1d041ae4`, `sqlite.phase=acquire elapsedMs=67456 nativeCode=SQLITE_BUSY retryAcquisition=true`, stack `Session.updateMessage <- SessionProcessor.cleanup <- SessionProcessor.process <- SessionPrompt.run <- SessionRunState.ensureRunning <- SessionPrompt.prompt`; two `prompt_async failed` with the same defect at 06:54:52Z.

## Unknowns and blocked verification

- Not exercised on a live memory-starved host; the deterministic test reproduces the same defect through real SQLite contention.
