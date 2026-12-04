# Claude streaming errors honor Meridian's retry_after

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `claude-stream-retry` (Mark's Mac), `fix/claude-stream-retry` (rebased for review)
- First local commit: `f5fad28ac9`
- Current local commit(s): `ff2a9dee9d`
- Upstream base when introduced: `006d837c50` (upstream `v1.19.5`)
- Last checked against upstream: `006d837c50`

## Original request

TBD - no surviving prompt found. The first commit was written by a Codex
session (`AI-Tool: codex`) on 2026-11-13 and carries no session ID.

## Goals

- A Claude error that carries Meridian's body field `retry_after` (seconds)
  is retried after that delay, whether it arrives as an HTTP error before the
  stream starts or as an SSE `error` event after `message_start`.
- Applies to the `anthropic` and `anthropic-meridian` providers.

## Non-goals

- No change for other providers, and no change when the response already has
  `retry-after` or `retry-after-ms` headers: explicit headers stay
  authoritative.

## Rationale and constraints

- Meridian puts `retry_after` in the error body (`rate_limit_error`,
  `overloaded_error`, `api_error`), including on errors relayed mid-stream,
  where no response headers exist. `session/retry.ts` reads only the
  `retry-after`/`retry-after-ms` headers, so without this OpenCode fell back to
  its own backoff, capped at 30 seconds without headers.
- The pinned `@ai-sdk/anthropic` dropped `retry_after` from parsed error
  chunks, so the SDK patch has to preserve it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `f5fad28ac9` | 2026-11-13 | normalize body `retry_after` into a `retry-after` header for Anthropic providers | `anthropicRetryAfter` in `packages/opencode/src/provider/error.ts`; `parseStreamError(input, providerID)`; `patches/@ai-sdk%2Fanthropic@3.0.111.patch` |
| `ff2a9dee9d` | 2026-12-04 | rebased onto `1489de2f07`; a stream error without a hint carries no `responseHeaders` key | `MessageV2.fromError` in `packages/opencode/src/session/message-v2.ts` |

## Verification

All on 2026-12-04, session `ses_dbec85d3effeSsErz7flvasEb1`, each with a
scratch `HOME`/`TMPDIR` under `env -i`:

- `bun test test/session/retry.test.ts` on `1489de2f07` with only the new
  tests - `honors Anthropic SSE retry hints` fails for `anthropic` and
  `anthropic-meridian`; with `ff2a9dee9d` both pass.
- `bun test test/session/ test/provider/error` - 28 failures, the identical
  set on `1489de2f07` without the change (snapshot, bash and pause suites).
- `bun run typecheck` in `packages/opencode` - passes.

## Timeline

- 2026-11-13 `TBD` - initial build in a Codex session; no session ID recorded.
- 2026-12-04 [`ses_dbec85d3effeSsErz7flvasEb1`](../sessions/2026-12-04-claude-stream-retry-review.md) -
  rebased onto `dev-nowaker` `1489de2f07` and proposed for review.

## Current maintenance notes

- The SDK change lives in `patches/@ai-sdk%2Fanthropic@3.0.111.patch`; a bump
  of `@ai-sdk/anthropic` must carry it forward or drop it once the SDK keeps
  `retry_after` itself.
