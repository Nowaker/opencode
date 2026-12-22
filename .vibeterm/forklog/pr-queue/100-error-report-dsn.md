# Holding - report opencode's own errors to a Sentry-compatible DSN

Status: FORK IMPLEMENTATION DELIVERED; HOLDING - not admitted to the ordered filing queue. No upstream branch has been cut or pushed, and no PR or issue was opened. Upstream's maintainers focus on v2 and close v1 issues ([#49279](https://github.com/anomalyco/opencode/issues/49279)), and a `feat` PR needs an approved feature request first, so this needs either a v2 port or a coordinator decision to file against `v1` when a slot is free ([00-open-slots](00-open-slots.md)).

- Target: `anomalyco/opencode:v1` as written; a v2 port would place the module in the v2 core's observability layer.
- Fork source on `dev-nowaker`: `25903a3c70` and `8926e29795` (6 files: `packages/core/src/observability/error-report.ts`, its test and child fixture, `packages/opencode/src/index.ts`, `packages/opencode/src/cli/tui/worker.ts`, `packages/web/src/content/docs/cli.mdx`). The worker hunk depends on the fork's `ErrorRecord` worker handlers; upstream's worker has none, so the upstream branch installs `listen: true` there instead.
- Owner: [`ses_d721526c6ffeaXmV9lPCDxrq2x`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d721526c6ffeaXmV9lPCDxrq2x), under the fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv).

## Title

`feat(opencode): report opencode's own errors to a Sentry-compatible DSN`

## Upstream body

<!-- BEGIN PR BODY -->
### Issue for this PR

None filed yet (a feature request comes first, per the contributing rules).

### Type of change

- [ ] Bug fix
- [x] New feature
- [ ] Refactor / code improvement
- [ ] Documentation

### What does this PR do?

opencode's own uncaught exceptions and unhandled rejections currently go nowhere anyone collects: a crash of the TUI thread, `serve` or `run` leaves at most a line on stderr. This adds an opt-in reporter: set `OPENCODE_ERROR_REPORT_DSN` to a Sentry-compatible DSN (Sentry, GlitchTip) and those errors are sent there. Unset, nothing happens.

- It never changes whether the process dies. Uncaught exceptions are observed with `uncaughtExceptionMonitor`. Bun fires no monitor for rejections and any `unhandledRejection` listener suppresses the crash, so the listener rethrows when no other listener handles rejections.
- It never throws or blocks. An event is one synchronous file in a spool under the state directory; delivery is a later unref'd flush. An event left by a crash, or by a collector that was down, is delivered at the next start. Limits: 30 events a minute, 500 queued, a week old.
- It sends only the error: the cause chain and stack frames with the home directory written as `~`, the version, the process and the host name. No environment, arguments, prompts, breadcrumbs, traces or profiles.
- `OPENCODE_ERROR_REPORTING=0` turns it off anywhere; under `bun test` it is off unless `OPENCODE_ERROR_REPORTING=1`.

Documented under "Error reporting" with the environment variables in `cli.mdx`.

### How did you verify your code works?

- `packages/core/test/observability/error-report.test.ts`: the DSN switch, the event shape and home scrubbing, flush outcomes against a local collector (2xx delivered, 4xx dropped, 5xx kept), and, in child processes, that an uncaught exception and an unhandled rejection still exit 1 with their event spooled, that a handled rejection or survived exception is reported as an error and survived, and the rate limit.
- A real GlitchTip instance received a plugin's uncaught exception from `opencode serve`.

### Checklist

- [x] I have tested my changes locally
- [x] I have not included unrelated changes in this PR
<!-- END PR BODY -->

## Before filing

- Open the feature request and put its number in the PR body.
- Cut the branch from current upstream `v1`, replacing the worker hunk as noted above; rerun the core test file and `bun typecheck` in `packages/core` and `packages/opencode`.
