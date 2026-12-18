# Session replacement maintenance

## Purpose and seams

- Optional identity replacement needs targeted write exclusion while unrelated
  sessions continue. Mapped-copy sync is a separate tools policy.
- `packages/core/src/database/session-maintenance.ts` installs persistent fences,
  immutable process-generation snapshots, and runtime capability registration.
- `session-maintenance-conflict.ts` guards implicit SQLite REPLACE deletions with
  independent indexed lookups for each rowid/unique key and its index collation.
- `session-maintenance-trigger.ts` replaces obsolete same-name conflict guards
  atomically only when their canonical definitions differ.
- `session-maintenance-write.ts` permits fresh instrumented writers through
  retired identity barriers; stale runtime generations remain rejected.

## Safety contract

- Protocol 3 requires the indexed conflict guards. Protocol 2 had scanning OR
  predicates and is not the repaired capability.
- An adjacent `<database>.conflict-guards-disabled` marker keeps emergency
  protocol 0, ordinary guards, inert same-name persistent conflict guards, and
  no conflict TEMP guards. Marker removal is an explicit coordinator operation.
- Existing connections retain their TEMP guards until refreshed. Installation
  of a binary alone does not upgrade their capability.
- Unknown expression or partial unique indexes fail closed during installation.
- Registration and guard repair take the write lock through
  `DatabaseTransaction.immediate`, retrying for up to 60 s while another
  process holds it. A lock held longer still fails startup.
- Tests cover REPLACE, UPDATE collisions, composite NOCASE/RTRIM keys, migration
  rollback/idempotence, emergency activation, and unrelated-session writes.
- A 500,000-row fixture executes 195 update / 134 insert VM steps with both
  empty and active fence/generation sets. Plan tests forbid `SCAN existing`.

## Timeline

- 2026-10-06 [`ses_eeda1d251ffel81U5Y42j4kb33`](../sessions/fork-audit.md) -
  audit admission/index/REPLACE guards and implement startup schema planning;
  atomic emergency/quoted-target race proofs and delivery limits are in the inventory.

- [Implementation and phase-1 distribution](../sessions/session-maintenance.md):
  original fence commits, independently identified performance regression,
  emergency override, indexed repair, and isolated verification.
- 2026-09-22 [`ses_fb9a784deffe7zkW0r8oo25Nkg`](../sessions/2026-09-22-dev-nowaker-rebuild.md) -
  replayed unchanged onto upstream `dev` `2406400f0` as `dev-nowaker`. Evidence:
  all `session-maintenance*` tests pass in that session's 24-test core gate.
- 2026-09-30 [`ses_f0f108c6dffeMymgpAsLy9LESM`](../sessions/2026-09-30-upstream-1.18.33.md) -
  rebased unchanged onto upstream `dev`
  `2fa3363c92` (contains `v1.18.33`). Evidence: that session's gates.
- 2026-10-04 [`ses_ef81db9cdffe5vRz7Y2HqCmvNs`](../sessions/2026-10-04-upstream-1.18.34.md) -
  rebased unchanged onto upstream `dev`
  `907b3bc518` (contains `v1.18.34`). Evidence: that session's gates.
- 2026-10-11 [`ses_ed5f9f826ffeno6fI51rL96d5Q`](../sessions/2026-10-11-upstream-v1-19.md) -
  rebased unchanged onto upstream `v1` `dfb56f76c7` (`v1.19.0`).
  Evidence: patch-identical in `git range-diff`; that session's gates.
- 2026-10-12 [`ses_eebf9a83fffeIQQwW9gVFo5jaO`](../sessions/2026-10-12-tui-worker-hang.md) -
  `22e6326a61`: registration and guard repair retry the write lock for up to
  60 s instead of failing the database layer after the 5 s busy timeout, which
  left `opencode -s` hanging when processes started on a locked database
  (single `BEGIN IMMEDIATE` since `1eccd8068e`). Evidence: new lock-holder test
  in `session-maintenance-startup.test.ts` (red before, green after); 60
  maintenance and transaction tests pass; installed `1.19.0-vt-248` repro in
  the session record.
- 2026-12-17 [`ses_d796085acffep5eLopLOaiGt75`](../sessions/2026-12-17-busy-stages.md) -
  `6ff29dcc2d`: maintenance install runs under the same in-process permit as
  the migration. Two layers opening one path in one process (embedded
  runtimes) had run install side by side: one held `BEGIN IMMEDIATE` across an
  Effect yield while the other's `BEGIN IMMEDIATE` blocked the thread in the
  busy handler, so init stalled the whole 5 s `busy_timeout`. Red since
  `1eccd8068e` (its parent passes). Evidence: concurrent pair 5.4 s → 63 ms;
  `database-migration.test.ts` 21 pass twice; core suite 1277 pass, 0 fail.

