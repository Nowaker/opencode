# Bound the worker's decoded message-part cache

## Identity

- Workday: 2026-12-11 (America/Chicago).
- Implementation and measurement: [OpenCode TUI memory root cause](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d97931f9affeId4jplKLWf9f7W).
- Integration: [OpenCode fork worker](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d9c42428affeUTFs9PY7ACBJPE).
- Branch: `bound-history-cache` into `dev-nowaker`; upstream base `006d837c50` (`v1.19.5`).
- Signed source checkpoint `2df9f66a1f` on `af2bae912e`; signed rebased source `2cff1ec469` on `b66ec071cd`. `git range-diff` reports the source change patch-identical.

## Change

- Limit retained decoded parts process-wide by a 32 MiB weight budget: the SQLite payload's byte length plus 256 bytes per cache entry. Evict oldest entries as needed and return an oversized part without retaining it. This is a cache weight limit, not a bound on total heap or process memory.
- Exact part reads, paginated hydration, unchanged-row reuse and same-millisecond local write invalidation keep their existing contracts. The separate info cache remains bounded by row count. No persisted schema, SDK or TUI transcript behavior changes.

## Evidence

- The implementation worker exercised a real isolated portless TUI worker on hania-arch. Baseline and patched runs used the same sequence of 20 batches × 100 messages × 5 synthetic 8 KiB text parts, with distinct histories and a repeated-history control. At checkpoint 20 for distinct history, worker heap went from 223.2 to 167.6 MiB and whole-process PSS from 427.7 to 363.3 MiB. These are paired local workload observations, not production or m2pro measurements. The repeated-history final PSS was 284.6 versus 284.5 MiB.
- Numerical receipts on hania-arch: baseline `tool_2688bed4c001Su7mqRd7gdOKOo`, candidate `tool_2689453f7001ALGX9n0eFjyRqk`; original focused run `tool_2689dcb98001IFDmYwpDVcjbJV`, 13 passed, 0 failed. The focused suite drives exact-read/page eviction by UTF-8 bytes, unchanged entries, same-timestamp invalidation, and hydration shape stability.
- Rebased source `2cff1ec469`: `bun run test test/session/message-v2-part-cache.test.ts test/session/message-v2-hydration.test.ts` in `packages/opencode` passed 13 tests with 88 assertions (normal heavy-run lane, receipt `tool_268b56e25001bVpPZrHvBft1Bo`).
- This landing changes source only. No binary build, install or restart was authorized.

## Feature links

- [Message shape normalization](../features/2026-05-23-message-shape-normalization.md)
- [Global memory diagnostics](../features/2026-05-13-global-memory-diagnostics.md)
