# 16 - Preserve a rename during automatic title generation (v1)

Status: READY ONCE ITS ISSUE IS OPEN, NOT FILED. Reproduced on stock `v1` `c618499abc` on 2026-12-19 (below). No upstream issue describes this v1 bug, so open the issue drafted below when this entry is next to file and a slot is free, then replace `#ISSUE` in the PR body with its number. Slot state: [00-open-slots](00-open-slots.md).

- Target: `anomalyco/opencode:v1`, upstream base `c618499abc` (`v1.19.6`). Head: `Nowaker:guard-generated-title`, [`76c1f2055f`](https://github.com/Nowaker/opencode/commit/76c1f2055f), directly on `c618499abc`.
- Fork counterpart: [`52dc7bbc5e2`](https://gitlab.com/vibeterm/opencode/-/commit/52dc7bbc5e2), which uses the fork's existing immediate patch transaction. The Vibeterm startup title transport is not part of the upstream change.
- Evidence: [fork session record](../sessions/2026-11-26-predefined-spawn-titles.md).
- Issue search 2026-12-19 (`title overwritten rename`, `rename session title replaced`, `generated title rename`): the closest is [#68116](https://github.com/anomalyco/opencode/issues/68116) "Session auto-title can overwrite a manual rename to the same text", a v2 report about `SessionTitle.generate` (title regeneration) that was closed as completed. v2 already compares the stored title before applying a generated one; v1's first-turn title path does not.
- Test timing: the new test waits 2 seconds (the `awaitWithTimeout` default) for the title response to reach its gate. On hania-arch at load 60 on 8 cores that wait expired for both cases; with 30-second waits both cases behaved as below. Upstream CI is not that loaded, but before filing consider passing a longer duration to the three `awaitWithTimeout` calls.

## Reproduction on stock v1 (2026-12-19, hania-arch)

The branch's new `test/session/prompt-title.test.ts` alone on unmodified `v1` `c618499abc` (scratch copy with 30-second gate waits): `bun test test/session/prompt-title.test.ts` from `packages/opencode` gives 1 pass, 1 fail. The control "first prompt generates a title" passes; "late generated title preserves the manual rename without an update event" fails - the stored title is "E2E Title" instead of "Manual rename", and the generated title appears on the live feed and in the durable log. With the source change on the same base: 2 pass, 0 fail.

## Upstream issue (open before filing; bug-report form)

Title: `session: renaming a session while its first title is generating gets overwritten by the generated title`

```markdown
### Description

On OpenCode 1, the first prompt of a session starts automatic title generation in the background. If the session is renamed (from the TUI, `/rename`, or `PATCH /session/:id`) before the title model answers, the generated title replaces the rename when it arrives. The rename is lost, and the generated title is published as a `session.updated` event and stored in the durable event log.

Expected: a title set while generation was running wins; the late generated title is dropped without an update event.

### Plugins

None.

### OpenCode version

1.19.6 (`v1` at c618499abc)

### Steps to reproduce

1. Start a new session and send its first prompt.
2. While the title model is still answering (easy to hit with a slow small model), rename the session.
3. When the title model answers, the session's title changes from your rename to the generated title.

### Operating System

Linux and macOS

### Terminal

Not terminal-specific.
```

OpenCode 2 already rechecks the stored title before applying a generated one (see #68116 for the related same-text case), so this bug exists only on `v1`.

## Title

`fix(session): preserve a rename during automatic title generation`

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

If someone renames a session while its automatic first-turn title is still generating, the generated title overwrites that rename when it finishes. The generated-title path now rechecks the stored title and uses the event's write transaction to discard stale projections. Ordinary manual renames and automatic naming of unnamed sessions keep their behavior.

### How did you verify your code works?

- New `test/session/prompt-title.test.ts` holds the generated title until after a manual rename. On unmodified `v1`, the stored title becomes the generated one and the overwrite appears on the live event feed and in the durable log. With the fix, neither contains the rejected generated title and the manual title stays current. A second case without a rename checks the generated title is still applied.
- From `packages/opencode`: `bun --no-env-file test --timeout 30000 test/session/prompt-title.test.ts test/session/session.test.ts`: 10 pass, 0 fail. `bun typecheck` passes.

### Screenshots / recordings

Not a UI change.

### Checklist

- [x] I have tested my changes locally
- [x] I have not included unrelated changes in this PR

This PR is AI generated, but under direct supervision and on request of @Nowaker.
<!-- END PR BODY -->

Before filing: open the issue above, put its number in place of `#ISSUE`, recheck upstream `v1` and a free slot, and verify the branch still merges cleanly.
