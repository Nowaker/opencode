# 17 - Bound snapshot diff work that holds the store lock (v1)

Status: READY ONCE ITS ISSUE IS OPEN, NOT FILED. Reproduced on stock `v1` `c618499abc` on 2026-12-19 (below). No upstream issue describes this bug, so open the issue drafted below first, when this entry is next to file and a slot is free, then replace `#ISSUE` in the PR body with its number. Slot state: [00-open-slots](00-open-slots.md).

- Target: `anomalyco/opencode:v1`, upstream base `c618499abc` (`v1.19.6`). Head: `Nowaker:snapshot-diff-deadline`, [`7b6c5da05f`](https://github.com/Nowaker/opencode/commit/7b6c5da05f); merges cleanly onto `v1` `c618499abc`.
- Fork counterpart: [`ee5d3e7f44`](https://gitlab.com/vibeterm/opencode/-/commit/ee5d3e7f44). The fork's tool preflight and snapshot log changes are not part of the upstream candidate.
- Evidence: [fork session record](../sessions/2026-11-27-snapshot-preflight.md).
- Issue search 2026-12-19 (`snapshot hangs`, `snapshot cat-file`, `snapshot stuck lock`): related but different reports only, e.g. [#61383](https://github.com/anomalyco/opencode/issues/61383) (status loop on a nested `.git`) and [#69762](https://github.com/anomalyco/opencode/issues/69762) (v2 capture failure surfacing as ECONNRESET).

## Reproduction on stock v1 (2026-12-19, hania-arch)

The branch's test file alone, applied onto unmodified `v1` `c618499abc`: `bun test test/snapshot/snapshot-failure.test.ts` from `packages/opencode` gives 0 pass, 3 fail - "diffFull times out and reaps a stalled batch child before tracking resumes" and "... stalled fallback child ..." both fail with "track could not acquire the store after timeout", and "track does not return a stale tree when staging fails" returns a tree. With the source change on the same base: 3 pass, 0 fail.

## Upstream issue (open before filing; bug-report form)

Title: `snapshot: a stalled git child during a diff holds the store lock and blocks every later snapshot`

```markdown
### Description

On OpenCode 1, the snapshot diff (`diffFull`) runs `git cat-file --batch`, or `git show` per file as a fallback, while it holds the snapshot store's lock, with no time limit. If that child stalls, the lock is never released: every later `track()` or `patch()` for the same worktree waits forever, so steps record no snapshot and the session's diffs and reverts stop working until OpenCode restarts.

Separately, when `git add` fails inside `track()`, it still returns a tree hash. That hash names the previous index, not the current files, so it becomes a wrong baseline.

Expected: diff work under the lock has a deadline; on timeout the child is stopped and later snapshot operations go through. A failed `git add` produces no tree.

### Plugins

None.

### OpenCode version

1.19.6 (`v1` at c618499abc)

### Steps to reproduce

1. Make `git cat-file --batch` hang in a project's snapshot store (in the regression below, a wrapper script stands in for git and never answers).
2. Trigger a diff (for example a step finishing), then any later snapshot in the same worktree.
3. The later snapshot never acquires the store; the session stops recording file changes.

The same is shown by `packages/opencode/test/snapshot/snapshot-failure.test.ts` from the fix branch: on stock `v1` all three cases fail ("track could not acquire the store after timeout" twice, and a stale tree when staging fails).

### Operating System

Linux (Arch) and macOS

### Terminal

Not terminal-specific.
```

Whether OpenCode 2 has the same lock behavior has not been checked; say so if asked.

## Title

`fix(snapshot): bound diff work that holds the store lock`

## Upstream body

<!-- BEGIN PR BODY -->
### Issue for this PR

Fixes #ISSUE

### Type of change

- [x] Bug fix
- [ ] New feature
- [ ] Refactor / code improvement
- [ ] Documentation

### What does this PR do?

While computing a snapshot diff, a stalled `git cat-file --batch` process or per-file `git show` fallback can hold the store lock and block all later operations on the same worktree. Share one 30-second deadline across the work done under that lock, and reap the scoped child before allowing another operation through. A missing display diff does not replace an existing summary or prevent recording file changes that a revert already applied.

Also refuse to publish a tree hash as the new baseline when staging failed. In that case the hash can name the preceding index rather than the current worktree.

### How did you verify your code works?

- `test/snapshot/snapshot-failure.test.ts` holds either the batch process or the fallback and queues a real `track()`; a third case forces a genuine Git staging failure. On unmodified `v1` all three fail; with the fix all three pass.
- From `packages/opencode`: `bun run test test/snapshot/snapshot-failure.test.ts test/snapshot/snapshot.test.ts test/session/revert-compact.test.ts`: 66 passed, 1 skipped, 0 failed. `bun run typecheck` exited 0.

### Screenshots / recordings

Not a UI change.

### Checklist

- [x] I have tested my changes locally
- [x] I have not included unrelated changes in this PR

This PR is AI generated, but under direct supervision and on request of @Nowaker.
<!-- END PR BODY -->

Before filing: open the issue above and put its number in place of `#ISSUE`, recheck upstream `v1` and a free slot, and verify the branch still merges cleanly.
