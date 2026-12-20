# 07 - Bound stored file-edit diffs

Status: READY ONCE ITS ISSUE IS OPEN, NOT FILED. Reproduced on stock `v1` `c618499abc` on 2026-12-19 (below). No upstream issue describes this bug, so open the issue drafted below when this entry is next to file and a slot is free, then replace `#ISSUE` in the PR body with its number. Slot state: [00-open-slots](00-open-slots.md).

- Repository/base: `anomalyco/opencode`, `v1` at `acc8c26da40f918e1ce222cb03c3342242c3ed6a`.
- Head: `Nowaker:stored-diff-upstream`, `abbf523742eb6846495265e9d1076ac831fab6bf`, one source commit above the base; published to `origin` and `nowaker-github`.
- Fork twin: `d1fa02fa49401fcc5eea013be221b47dc05dd653` on `dev-nowaker`. The write-output assertion differs only because the fork already reports bytes and upstream does not.
- Scope: the three file-editing tool producers, their direct regression tests and two existing renderer test files. No forklog or other fork customization in the proposed range.
- Queue owner: [`ses_e26ade36cffe6IX1G9BDtSy0us`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e26ade36cffe6IX1G9BDtSy0us).
- Delivery evidence: [session record](../sessions/2026-11-14-stored-diff-caps.md).
- Issue search 2026-12-19 (`apply_patch diff size`, `database size tool diff`, `huge diff deleted file`): related storage-growth reports only, none for tool-part diffs, e.g. [#55282](https://github.com/anomalyco/opencode/issues/55282) (a 687 MB `opencode.db` mostly in one `session.revert` cell) and closed [#46833](https://github.com/anomalyco/opencode/issues/46833) (event snapshots).

## Reproduction on stock v1 (2026-12-19, hania-arch)

The branch's test changes alone, applied onto unmodified `v1` `c618499abc`, from `packages/opencode`:

- `bun test test/tool/apply_patch.test.ts test/tool/edit.test.ts`: 57 pass, 7 fail - every "bounds stored diffs ..." case (20 MiB add, delete, move, update, many large files) and both "bounds permission and result diffs ..." edit cases fail on the byte bound. With the source change: 64 pass, 0 fail.
- `bun test test/tool/write.test.ts`: 15 pass, 2 fail ("bounds the permission diff for a 20 MiB creation / overwrite"). With the source change: 17 pass, 0 fail.

## Upstream issue (open before filing; bug-report form)

Title: `apply_patch, edit and write store unbounded diffs in the tool part (one deletion stored 392 MB)`

```markdown
### Description

On OpenCode 1, the file-editing tools store the full unified diff of every change in the tool part's metadata, and apply_patch stores it twice: in the combined `diff` and in each per-file patch. Deleting or rewriting a large file therefore writes a tool part as large as the file, even though the model's input was a few lines. One deletion stored a 392,459,917-byte tool part. The database grows by that much, and every later read of the session pays for it. The edit and write permission previews have the same unbounded diff.

Expected: the stored diff previews are capped, with a marker saying how much was left out; additions and deletions stay counted on the full content, and the model-facing output is unchanged.

### Plugins

None.

### OpenCode version

1.19.6 (`v1` at c618499abc)

### Steps to reproduce

1. Create a 20 MiB text file in a project.
2. Ask the agent to delete it with apply_patch (or to overwrite it with write or edit).
3. Look at the stored tool part (`part` table, or the session export): its `metadata.diff` and `metadata.files[].patch` each hold the full 20 MiB diff.

### Operating System

Linux and macOS

### Terminal

Not terminal-specific.
```

Whether OpenCode 2 stores the same unbounded diffs has not been checked.

## Title

`fix(tools): bound stored file edit diffs`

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

A file deletion can generate a huge unified diff even when the model's apply_patch input is tiny. One observed deletion stored a 392,459,917-byte tool part because the diff was retained both as the combined metadata diff and in the per-file patch array. Edit and write permission previews have the same unbounded path.

Add one shared `capDiff` helper beside `trimDiff` and cap file previews at 256 KiB, including their truncation marker. The helper keeps complete UTF-8 lines and reports the exact number of bytes and lines not stored. It encodes only a bounded prefix instead of copying the complete diff into another buffer.

Use the helper for edit permission/interim/result metadata, write permission metadata, and apply_patch's per-file patches. Cap the combined apply_patch metadata diff separately at 1 MiB. Permission and result metadata share those bounded previews.

Keep additions and deletions based on the full content. Correct deleted-file line counts for empty and newline-terminated files. Leave model-facing output unchanged.

Existing TUI and web renderer fallbacks tolerate incomplete hunks without throwing. Regression tests exercise the TUI's raw patch fallback in unified and split views and the shared web normalizer's filename/count preservation. No renderer implementation change is needed.

### How did you verify your code works?

The nine large-file tool regression cases failed before the fix because the stored strings exceeded the byte bounds. They cover 20 MiB add, update, move and delete operations, edit creation and replacement, write creation and overwrite, and a multi-file aggregate preview.

Tests ran one file at a time without timeout increases. From `packages/opencode`, the cap helper, apply_patch, edit and write test files passed with 4, 33, 31 and 17 tests respectively. From `packages/session-ui`, `bun test src/components/session-diff.test.ts` passed 11 tests. From `packages/tui`, the inline-tool wrapping suite passed 19 tests and 8 snapshots. Total: 115 pass, 0 fail.

`bun typecheck` passed separately in opencode, TUI and session UI. Both source-branch push hooks also completed all 30 workspace typecheck tasks. The byte cap is covered with multi-byte UTF-8, exact-limit input, missing final newlines and a single oversized line.

### Screenshots / recordings

No visual styling changes. The TUI test renders the real diff component and verifies the retained patch and truncation marker remain visible.

### Checklist

- [x] I have tested my changes locally
- [x] I have not included unrelated changes in this PR

This PR is AI generated, but under direct supervision and on request of @Nowaker.
<!-- END PR BODY -->

## Filing command - run after the issue exists and `#ISSUE` is replaced

Use the existing private environment file; never copy its credential into this document or the command text.

```bash
(
  source /home/nowaker/projekty/nowaker/env
  GH_TOKEN="${GITHUB_TOKEN_CLASSIC_PUBLIC_REPO:?Classic public-repo token is required}" gh pr create \
    --repo anomalyco/opencode --base v1 --head Nowaker:stored-diff-upstream \
    --title 'fix(tools): bound stored file edit diffs' \
    --body-file <(awk '/^<!-- BEGIN PR BODY -->$/{body=1;next}/^<!-- END PR BODY -->$/{exit}body' /home/nowaker/projekty/webapps/opencode/.vibeterm/forklog/pr-queue/07-stored-diff-caps.md)
)
```

Before filing: open the issue above, put its number in place of `#ISSUE`, recheck upstream `v1` and a free slot, and verify the branch still merges cleanly.
