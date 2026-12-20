# 12 - Persist user prompts atomically

Status: READY ONCE ITS ISSUE IS OPEN, NOT FILED. Damian approved queuing it on [2026-11-19 CST](https://portal.vibeterm.desktop.ts.nowaker.net/question/qst_1f08e41f5001y8P3cpGZqrKJ29). Reproduced on stock `v1` `c618499abc` on 2026-12-19 (below). No upstream issue describes this bug, so open the issue drafted below when this entry is next to file and a slot is free, then replace `#ISSUE` in the PR body with its number. Slot state: [00-open-slots](00-open-slots.md).

- Target: `anomalyco/opencode:v1` at `c618499abc` (`v1.19.6`).
- Candidate: [`Nowaker:prompt-admission-v1`](https://github.com/Nowaker/opencode/tree/prompt-admission-v1), `102d16eae9`, directly on `c618499abc`.
- Fork source: `c06c948a54` and `39873bbda9` on `dev-nowaker`.
- The fork's pause handoff belongs with the [session-pause proposal](09-session-pause.md). Upstream `v1` has neither `SessionPause` nor the fork's admission acknowledgement.
- Evidence: [session record](../sessions/2026-11-18-atomic-prompt-admission.md).
- Issue search 2026-12-19 (`prompt parts lost`, `message without parts`, `prompt message parts missing failed write`): no report of a partially saved prompt.

## Reproduction on stock v1 (2026-12-19, hania-arch)

The branch's `test/session/prompt.test.ts` on unmodified `v1` `c618499abc`, from `packages/opencode`, `bun test test/session/prompt.test.ts -t "failed second part"`: 0 pass, 1 fail - "a failed second part leaves no user message or published prompt events" finds the user message and its first part stored and published. With the source change: 1 pass, 0 fail, in each of three runs. `bun typecheck` passes in `packages/opencode` and `packages/core` on the head.

Under load 60-78 on 8 cores, a few existing shell and cancel tests in the same file timed out on both stock and fixed trees (`cancel with queued callers resolves all cleanly` failed in every run of both), so they say nothing about this change. Rerun the whole file on a quiet machine before filing.

## Upstream issue (open before filing; bug-report form)

Title: `session: a failed write can leave a submitted prompt in history with some of its parts missing`

```markdown
### Description

On OpenCode 1, a submitted prompt is saved as the user message first and then each part in a separate write, and each write publishes its event right away. If a later write fails (database busy or full, a constraint error), the message and the parts saved so far stay in history and have already been sent to clients, while the rest of the prompt is missing. The model then sees a truncated prompt, and retrying the same message ID does not repair it.

Expected: the message and all its parts are saved in one transaction, and their events are published only after it commits. A failed save leaves nothing behind, so the same prompt can be retried.

### Plugins

None.

### OpenCode version

1.19.6 (`v1` at c618499abc)

### Steps to reproduce

1. Send a prompt with two parts (for example text plus an attached file) while the second part's write fails. A SQLite trigger that rejects that part reproduces it deterministically.
2. Read the session's messages: the user message is there with only the first part, and `message.updated` / `message.part.updated` were published for it.

### Operating System

Linux and macOS

### Terminal

Not terminal-specific.
```

Whether OpenCode 2's durable prompt admission has the same gap has not been checked.

## Title

`fix(session): persist user prompts atomically`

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

A failed write can leave a submitted prompt in history without some or all of its content, because the user message and each part are saved separately and each publishes its event at once. Commit them in one SQLite transaction and publish their events only after it commits. A failed save leaves no partial transcript or live event, and the same prompt can then be retried.

### How did you verify your code works?

- New case in `test/session/prompt.test.ts`: it rejects the second part with a SQLite trigger, checks that history and event observers saw nothing, then retries the same message ID and checks both parts are present. On unmodified `v1` it fails because the message and first part are stored and published; with the fix it passes.
- `bun typecheck` passes in `packages/opencode` and `packages/core`.

### Screenshots / recordings

Not a UI change.

### Checklist

- [x] I have tested my changes locally
- [x] I have not included unrelated changes in this PR

This PR is AI generated, but under direct supervision and on request of @Nowaker.
<!-- END PR BODY -->

Before filing: open the issue above, put its number in place of `#ISSUE`, rerun `test/session/prompt.test.ts` in full on a quiet machine, recheck upstream `v1` and a free slot, and verify the branch still merges cleanly.
