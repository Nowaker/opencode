# Claude stream retry hints rebased for review

## Identity

- Workday: 2026-12-04
- Session: `ses_dbec85d3effeSsErz7flvasEb1`
- Agent/platform: `opencode` with `anthropic/claude-opus-5-5` / `darwin` (Mark's Mac)
- Repository: `github.com/Nowaker/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/claude-stream-retry`
- Upstream base: `006d837c50` (`v1.19.5`)
- Source result commit(s): `ff2a9dee9d`
- Forklog commit: this file's introducing commit

## User requests

Asked whether to rebase `claude-stream-retry` onto the current
`dev-nowaker`, push it to `Nowaker/opencode` as its own branch and open a pull
request against `dev-nowaker` for Damian, Mark answered:

> yes

## Goals

- Mark's unlanded `claude-stream-retry` fix, rebased onto `dev-nowaker` and
  offered as a pull request; Damian decides whether it lands.

## Constraints and non-goals

- Nothing pushed to `dev-nowaker`; no build or install on any host.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `Nowaker/opencode` | `fix/claude-stream-retry` | none | `ff2a9dee9d` + this record | cherry-pick of `f5fad28ac9` onto `1489de2f07`, amended |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Claude streaming errors honor Meridian's retry_after](../features/2026-11-13-claude-stream-retry-hints.md) | rebased; `fromError` no longer adds an empty `responseHeaders` key | `test/session/message-v2.test.ts` 43 pass on the branch tip |

## Verification

- See the feature record's Verification section; all of it ran in this session.

## Build and install

- Build command: not run
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `ff2a9dee9d` - the fix, authored by Mark Brown
- Required trailer: `AI-Session-ID: ses_dbec85d3effeSsErz7flvasEb1`

## Unknowns and blocked verification

- The original 2026-11-13 Codex prompt and session ID were not recorded.
- No live check that Meridian's mid-stream `retry_after` now delays the retry.
