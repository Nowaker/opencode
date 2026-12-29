# Message shape normalization

## Identity

- Status: active
- Integration branch: `dev-nowaker` (`master-nowaker` until 2026-09-22)
- Development branch(es): direct work on `master-nowaker`
- First local commit: `af19b7db7`
- Current local commit(s): `af19b7db7`; part-cache weight bound `2cff1ec469`; absent fields on the wire `473baabfc0`.
- Upstream base when introduced: `a85d8d23aa` (`v1.18.5`)
- Last checked against upstream: `dfb56f76c7` (upstream `v1`, contains `v1.19.0`)

## Original request

TBD - no surviving original prompt found. The recovered session title is:

> Profiling unresponsive OpenCode

## Goals

- Keep hydrated message and part objects shape-stable across optional fields.
- Prevent structure proliferation from driving JavaScriptCore megamorphic
  property access and garbage-collection pressure.
- Reuse unchanged hydrated rows through bounded caches.

## Non-goals

- Do not change persisted message or part schemas.

## Rationale and constraints

- Spreading variable JSON objects produced tens of thousands of JavaScriptCore
  Structures in long retained sessions.
- Explicit discriminator-specific key lists keep one stable shape per message
  role and part type.
- The info cache is bounded at 200,000 rows. The decoded-part cache has a 32 MiB budget, charging serialized SQLite data bytes and 256 bytes of overhead per entry; the previous 400,000-row limit did not bound large payloads. A part heavier than the whole budget is returned but not cached.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `af19b7db7` | 2026-05-23 | Normalize hydrated objects and add bounded caches | `MessageV2.info()`, `MessageV2.part()` |
| `2cff1ec469` | 2026-12-11 | Bound decoded-part cache by bytes and entry overhead while preserving invalidation | `message-part-cache.ts`, `MessageV2.parts()`, paginated hydration |
| `473baabfc0` | 2026-12-26 | History answers leave out absent fields; the success schema encoded `undefined` as `null` | `withoutAbsent`, `projectHistory` in `handlers/session.ts` |

## Verification

- The introducing commit reports production CPU falling from 99-115% to about
  13% and anonymous memory falling from 4 GB to 796 MB on the same workload.
- Its deterministic 5,000-message benchmark reduced info Structures from 47 to
  2 and part Structures from 16 to 5.
- 2026-08-29 semantic gate: message-v2, pagination, and compaction coverage is
  green inside 388 pass / 3 skip / 0 fail.

## Timeline

- 2026-12-17 [`ses_d783573cbffeOwpaBMyBIiu08i`](../sessions/2026-12-17-history-read-cost.md) - history reads select keys first and consult the info and part caches before reading any JSON (`createPartCache().cached`); [feature record](./2026-12-17-history-read-cost.md).

- 2026-10-06 [`ses_eeda1d251ffel81U5Y42j4kb33`](../sessions/fork-audit.md) -
  add production hydration/cache regression proof and identify rejected-summary
  cache poisoning. Fix, tests and limitations are in the linked inventory.

- 2026-05-23 `ses_1abc831d9ffeWO4PJ6S3qtd6I9` - diagnose the OpenCode GC
  death spiral and stabilize hydrated MessageV2 shapes. Confirmed by the
  session title, exact `GC death spiral` and MessageV2 investigation evidence,
  and commit `af19b7db7`. CWD: `~/projekty/nowaker/opencode-tools`; platform:
  OpenCode; development branch: `master-nowaker`.
- 2026-08-29
  [`ses_166c2c2b5ffe5Fr8aJwwuDgWT3`](../sessions/2026-08-29-upstream-bump-and-forklog.md)
  - preserve normalized message shapes and bounded caches through `v1.18.25`.
  Evidence: the message, pagination, and compaction gate is green.
- 2026-09-02
  [`ses_166c2c2b5ffe5Fr8aJwwuDgWT3`](../sessions/2026-09-02-opencode-omo-refresh.md)
  - preserve normalized shapes and bounded caches through `v1.18.27`.
  Evidence: message, pagination, and compaction coverage passes.
- 2026-09-04
  [`ses_fb9a784deffe7zkW0r8oo25Nkg`](../sessions/2026-09-04-opencode-omo-refresh.md)
  - preserve normalized shapes and bounded caches through `v1.18.28`.
  Evidence: the 3596-test package suite passes.

- 2026-09-08
  [`ses_fb9a784deffe7zkW0r8oo25Nkg`](../sessions/2026-09-08-opencode-dev-omo-refresh.md)
  - preserve normalized shapes and bounded caches through upstream dev
  `5cd8e68fd`. Evidence: 45 command and message-shape tests pass.
- 2026-09-22 [`ses_fb9a784deffe7zkW0r8oo25Nkg`](../sessions/2026-09-22-dev-nowaker-rebuild.md) -
  replayed unchanged onto upstream `dev` `2406400f0` as `dev-nowaker`; tree equals
  the `master-nowaker` + `dev` merge tree. Evidence: that session's gates.
- 2026-09-30 [`ses_f0f108c6dffeMymgpAsLy9LESM`](../sessions/2026-09-30-upstream-1.18.33.md) -
  rebased unchanged onto upstream `dev`
  `2fa3363c92` (contains `v1.18.33`). Evidence: that session's gates.
- 2026-10-04 [`ses_ef81db9cdffe5vRz7Y2HqCmvNs`](../sessions/2026-10-04-upstream-1.18.34.md) -
  rebased unchanged onto upstream `dev`
  `907b3bc518` (contains `v1.18.34`). Evidence: that session's gates.
- 2026-10-11 [`ses_ed5f9f826ffeno6fI51rL96d5Q`](../sessions/2026-10-11-upstream-v1-19.md) -
  rebased unchanged onto upstream `v1` `dfb56f76c7` (`v1.19.0`).
  Evidence: patch-identical in `git range-diff`; that session's gates.
- 2026-12-26 `ses_d63b75b4fffe55RYk6tGVpL6ds` - `time: null` made the TUI's check for finished chats throw, only in sessions short enough for one page, because paged answers are plain JSON. Reported by `ses_d4ebc600dffe`. No part stored in the 72 hours before had a null.
- 2026-12-11 [Worker history-cache session](../sessions/2026-12-11-bound-worker-history-cache.md) - replaced the part row limit and verified UTF-8 byte eviction, unchanged row reuse and same-timestamp write invalidation.

## Current maintenance notes

- A message or part that leaves through an HTTP success schema needs its `undefined` keys dropped first, or clients get `null`. `/command`, `/shell` and unqueue answers still carry `null`; no client was seen to break on them.
- Preserve explicit fixed property lists when upstream adds optional fields.
- Keep `message-v2-shape-stability-perf.test.ts` in the semantic bump gate.

## Supersession or removal

- Not applicable; status is active.
