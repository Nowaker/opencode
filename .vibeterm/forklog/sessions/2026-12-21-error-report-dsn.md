# opencode reports its own errors to GlitchTip

## Identity

- Workday: 2026-12-21 (the engine commit was written in the night after the 2026-12-20 workday; it landed with the rest on 2026-12-21)
- Session: [`ses_d721526c6ffeaXmV9lPCDxrq2x`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d721526c6ffeaXmV9lPCDxrq2x)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-5` / darwin (mini), heavy steps on hania-arch
- Repository: `webapps/opencode`, plus `nowaker/opencode-tools`
- Integration branch: `dev-nowaker`
- Development branch(es): `error-report-dsn`, `error-report-survived` (hania-arch); opencode-tools `opencode-error-dsn`
- Upstream base: `f5019b302d` (upstream `v1`, `v1.19.6`)
- Source result commit(s): `25903a3c70`, `8926e29795`; opencode-tools `88efae4`
- Forklog commit: this file's introducing commit

## User requests

Fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv), quoting Damian:

> customizable endpoint to submit errors to. if not, backlog it for execution when resources allow. vibeterm's glitchtip may not be running today but it doesn't block implementation.

The coordinator's brief:

> Add to the fork a configurable error-report endpoint (a DSN in opencode config or env, off when unset) that captures the TUI's and server's own uncaught exceptions and unhandled rejections, plus the errors Task 1 routes to the log, with the same rules as _lib/error-reporter [...] Vibeterm then points it at its own GlitchTip through config, the way the plugins get theirs. Document the setting in the fork's docs and schema description. An upstream PR is likely worth it; queue it per the PR rules.

## Goals

- See [the feature](../features/2026-12-20-error-report-dsn.md).

## Constraints and non-goals

- Started only when the heavy-run queues had room (hania load 9.7, mini 93 GiB free at the 03:12Z check).
- The setting is an environment variable, not an opencode config key: it must work before config loads and in a crash. So there is no schema description to add; it is documented with the other environment variables.
- `output.jsonl` (warnings, console, stray writes) is not forwarded; reported to the coordinator as a decision to revisit.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` (origin, nowaker-github) | `dev-nowaker` | `cd20699edb` | `8926e29795` | two commits (the first push died with SIGPIPE in a restart and was rebased and pushed again) |
| `nowaker/opencode-tools` | `master` | `bd926bf4f` | `88efae4` | `vt-worktree-land` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [opencode reports its own errors to a Sentry-compatible DSN](../features/2026-12-20-error-report-dsn.md) | new | `error-report.test.ts` 11 (22 in `test/observability`), real GlitchTip delivery |

## Verification

- `bun test test/observability/` (packages/core) - 22 pass, run twice. Child processes: an uncaught exception and an unhandled rejection still exit 1 with their event spooled; a handled rejection and a survived uncaught exception are reported as `error` and exit 0; a second protocol reporter, installed before or after, still crashes once; the 30/minute limit.
- Fake collector (hania-arch): a crashed process's spooled event was delivered by a later `opencode serve` start to `/api/5/envelope/`, with no home path in it.
- Real GlitchTip (hania-arch, installed `1.19.6-vt-1024`, local DSN): a plugin threw an uncaught exception in `opencode serve`; issue 372 `Error: opencode-glitchtip-qa-1797902623` appeared in the `vibeterm` project and the spool was empty afterwards. It came in as `fatal` although serve survived, which `8926e29795` fixes.
- opencode-tools: `launched-version.test.ts` + `worktree-revival.test.ts` 17/17 (two new, one red before), launch and shell-env suites 65/65, focused typecheck 0 errors. `resolveInternalDsn("vibeterm")` is a local DSN on hania-arch and hania's public DSN on mini.
- `bun typecheck` clean; the pre-push `bun turbo typecheck` passed (after reinstalling dependencies the rebase onto the Find work needed).

## Build and install

- Installed: `1.19.6-vt-1024-f5019b302d` (`25903a3c70`) on mini (both paths) and hania-arch; `1.19.6-vt-1025-f5019b302d` (`8926e29795`) on mini (both paths), hania-arch and m4max. m4max built only after `HIDIdleTime` showed 1097 s.
- Running services: none restarted; tabs pick the DSN and the reporter up on restart.

## Commit provenance

- `25903a3c70` - ErrorReport module, hooks, docs
- `8926e29795` - survived exceptions reported as errors
- opencode-tools `88efae4` - launcher hands tabs the DSN
- Required trailer: `AI-Session-ID: ses_d721526c6ffeaXmV9lPCDxrq2x`

## Unknowns and blocked verification

- The upstream PR is queued as holding ([pr-queue 100](../pr-queue/100-error-report-dsn.md)); upstream's v1 policy makes a new v1 feature unlikely to merge.
