# Read-only composer busy evidence for foreground parking

## Identity

- Workday: 2026-11-30
- Session: [`ses_dd0e4d41effeoZRT9OO906JAHs`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_dd0e4d41effeoZRT9OO906JAHs)
- Implementation worker: [`ses_dcf6a2acdffe4IxkMkw7xG31Pa`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_dcf6a2acdffe4IxkMkw7xG31Pa)
- Integration: `dev-nowaker`; development: `composer-busy-proof`; upstream v1: `006d837c5022ea5278162307c04c78412cfae9f3`.
- Source: [`0cc042bb1c`](https://gitlab.com/vibeterm/opencode/-/commit/0cc042bb1c71e310e921dc87147f21e393512f7e), verified on GitLab and GitHub.

## Request and behavior

> vt: introduce idlepark setting for parking a foreground tab that is idle. currently, afair, such an opencode tab won't get parked at all. default value: same as draftIdle. for us on desktop to cascade to all companions: 30m.

Vibeterm needs to prove the live composer has no outstanding work without discarding new input. The [owner retirement feature](../features/2026-10-11-owner-retirement.md) now exposes optional `api.prompt.snapshot().busy` from the same native handoff and tracked-work checks that protect `seal()`. Only `false` proves idle; absence means the host cannot establish it. Dialog, readiness, and draft checks are separate. This is a TUI plugin contract, not an HTTP SDK change.

## Verification and installation

- 51 focused prompt-control and composer-seal tests passed, with 192 assertions. TUI and plugin typechecks passed, and the plugin declaration build included the optional field.
- Installed-binary acceptance on an isolated tmux socket: a real keystroke and bracketed paste survived a competing park refusal; a programmatic draft inserted after the parking worker's preflight also survived.
- Canonical `.vibeterm/build.sh` installed `1.19.5-vt-736-006d837c50` on desktop and m4max. Both builds passed the v1 database migration guard against packaged v1 `1.19.6` and v2 `2.4.3`. No running OpenCode session was restarted for the build.
