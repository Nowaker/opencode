---
ai_authors:
  - session: ses_d41877f63ffeRrgiWWRj7pWG8w
    model: openai/gpt-6.2-sol
    variant: medium
    agent: Hephaestus - Deep Agent
    machine: nas
    tool: opencode (Vibeterm)
    role: implementation coordination and verification
  - session: ses_d4019cd3fffeYodo0fsaH6n3mI
    model: openai/gpt-6.2-sol
    variant: low
    agent: Sisyphus-Junior
    machine: nas
    tool: opencode (Vibeterm)
    role: implementation and red-first test matrix
  - session: ses_d400fc5bbffeE7nX4jdl4UJPgH
    model: openai/gpt-6.2-sol
    variant: low
    agent: Sisyphus-Junior
    machine: nas
    tool: opencode (Vibeterm)
    role: restart proof
  - session: ses_d4008fe57ffeFM5DNTdSqhekQI
    model: openai/gpt-6.2-sol
    variant: medium
    agent: oracle
    machine: nas
    tool: opencode (Vibeterm)
    role: durability review
  - session: ses_d402a1dc1ffe4YxuGO122ra2q6
    model: openai/gpt-6.2-sol
    variant: medium
    agent: oracle
    machine: nas
    tool: opencode (Vibeterm)
    role: "finding on the legacy fallback's model"
  - session: ses_d40086b94ffepfdPiU0tRPZzE6
    model: anthropic/claude-opus-5-6
    variant: high
    agent: Sisyphus-Junior
    machine: nas
    tool: opencode (Vibeterm)
    role: record draft
    date: 2026-12-28
  - session: ses_d3ff91703ffexnr6INnDxnUfb6
    model: openai/gpt-6.2-sol
    variant: medium
    agent: Sisyphus-Junior
    machine: nas
    tool: opencode (Vibeterm)
    role: atomic completion implementation and verification
---

# A /compact at rest answers the prompt nothing has read yet

Status: signed feature branch for outside review; not deployed.

## Identity

- Workday: 2026-12-28
- Session: [`ses_d41877f63ffeRrgiWWRj7pWG8w`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d41877f63ffeRrgiWWRj7pWG8w)
- Implementation and test matrix: [`ses_d4019cd3fffeYodo0fsaH6n3mI`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d4019cd3fffeYodo0fsaH6n3mI)
- Restart proof: [`ses_d400fc5bbffeE7nX4jdl4UJPgH`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d400fc5bbffeE7nX4jdl4UJPgH)
- Review: [`ses_d4008fe57ffeFM5DNTdSqhekQI`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d4008fe57ffeFM5DNTdSqhekQI)
- Coordinator: [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu)
- Agent/platform: Hephaestus - Deep Agent / Linux (nas)
- Repository: `~/projects/nowaker/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `compact-keeps-unread-prompt`, cut from `next-build`
- Base: `3220680687242166401755059eed23e70aebc204`
- Source result commits: `ee49305228e43797e9f9a7598c9c7307d9f45129`, `af864896d780bd88aac63f70af1441dfdccd8fd7`
- Forklog commit: this file's introducing commit

## User requests

The requirement, as the coordinator gave it in `msg_2bfe3eb0e001d2dWieyXv6gPIU`:

> a prompt a person sent is answered exactly once, whatever stands behind it: /compact, an OMO directive, OpenCode's own continuation, several of them; also after a restart in between, and when the compaction fails. It isn't summarized away as if it had been answered, and it isn't answered twice.

The same message asks for a red test first and the smallest change, with "no new state if the history already tells it".

## The fault

A prompt was stored and no step had read it. A `/compact` then ran while the session was at rest. The prompt went into the summary request as if it had been answered, and the work request behind the summary, if there was one, no longer contained it.

The loop kept unread prompts out of the summary only for a compaction inside a running turn, for an automatic one, or for prompts newer than a continuation nothing had read. A prompt followed directly by `/compact` met none of these conditions. Neither did one with an OMO directive or OpenCode's own continuation behind it.

## What changed

- A manual compaction at rest looks for the first unread prompt that asked for an answer. That prompt and the unread input after it wait behind the summary (`unreadAfter` and `profileDeferred` in `packages/opencode/src/session/prompt.ts`).
- This also holds before the session's first step, when there is no step to compare with.
- Work a person stopped or canceled stays as it was: this rule does not bring it back.
- Notes alone start no turn.
- An explicit cut still uses the selected message's position even when the unread message moves; the stored tail starts at the first original row retained, not at the removed prompt.
- A successful summary becomes final in the same transaction as the queue move and tail update. Until then its stored row has no finish, does not hide unread input and is not sent as history on retry.
- The session stores up to 50 moved-prompt aliases in `metadata.movedPromptAliases`. Compaction saves the map in the same transaction as the moves and retargets retained aliases before deleting replaced rows. A finished answer marks the targets for its prompts in `metadata.answeredMovedPrompts`; the next finished turn removes their aliases. Deleting an input retires its aliases in the same transaction. The metadata keys are removed when empty. Forks and imports drop the map; overflow replay does not register a move. Generic metadata updates cannot replace it.
- If a later step may have read the moved prompt as part of a batch but no reply explicitly names it, a retry returns the accepted user row, not an unrelated answer. A moved prompt's retry with `unpause: true` uses the normal guarded pause release.
- If a revert is pending, a moved retry goes through ordinary admission, which applies the revert before clearing the pause. If the moved row was removed, that admission sends the newly supplied prompt without reviving the other reverted inputs.
- The retry reuses the session row read at admission, with one primary-key session-row recheck in the write path. An absent map needs no history scan; server-generated IDs skip alias checks. There is no new index, migration, or timestamp test.
- Explicit cuts choose their retained tail only from rows before the compaction request; a note after the request remains live input without reopening compacted history.

## Why `noReply` is stored

A note sent with `noReply` asks for no answer. Until now that wish ended with the call: the stored note and a prompt still waiting for its answer were the same kind of row. The history could not tell which one needed a turn after the summary.

A newly admitted user message keeps `noReply: true` for a note or `noReply: false` for a prompt that asks for a turn. It is an optional field in the JSON of the existing message row, so there is no new table or column and no migration. The SDK's `UserMessage` type exposes the same distinction.

Rows stored before this distinction was recorded may have neither value. An unmarked row behind a finished turn does not by itself start work during an idle `/compact`: it may be an old note. This preserves older behavior even though a genuinely unread legacy prompt can still be summarized without an answer.

## Constraints and non-goals

- Branch only: not landed, installed or deployed.
- The forklog README says to track forklog changes only on `dev-nowaker`. The coordinator asked for this record with the branch and for nothing on `dev-nowaker`, so it is written here. The general policy text is unchanged.
- The model that OMO's legacy fallback loses is recorded under [Known limits](#known-limits) and not fixed.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `nowaker/opencode` | `compact-keeps-unread-prompt` | `3220680687` | `ee49305228` before forklog | signed source and regression tests |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Answer prompts queued around /compact and resume the turn it cut](../features/2026-10-07-compaction-queued-resume.md) | extended to a `/compact` at rest | `/compact preserves human input` in `test/session/prompt.test.ts`; `test/cli/serve/prompt-compaction-restart.test.ts` |

## Verification

All commands ran in `packages/opencode` on nas unless noted.

- Matrix before the fix, `test/session/prompt.test.ts -t '/compact preserves human input'`: 6 failed, 1 passed. The failures: the prompt alone, behind an OMO directive, behind OpenCode's continuation, behind several of them, after a reload, and with a failed summary. The one that passed is the control, a prompt already answered. An eighth case, a note that must start no turn, was added with the fix.
- After the fix, the matrix with the existing tests for notes and for a summary a shutdown cut off: 14 passed, 0 failed.
- The matrix's reload case reopens the instance inside one process. The restart test below uses real processes.
- Restart test, `test/cli/serve/prompt-compaction-restart.test.ts`, two cases: the summary succeeds and the summary fails. Three `opencode serve` processes use the same SQLite file, one after the other. The first answers an earlier prompt. The test then writes the unread prompt, the `/compact` request and an OMO directive straight into the database. The second process compacts and answers. The third finds one stored answer and has nothing left to send.
- That test on an isolated checkout of `3220680687`: 0 passed, 2 failed, because the summary request contained the unread prompt. With the fix: 2 passed, 0 failed. The fix was already in the tree when the test was written, so the green run came first.
- Explicit-cut regression: before the follow-up, the summary included material after the chosen cut and the work request omitted it. Afterward the summary omits it, the work request retains it and the unread prompt gets one answer.
- A third real-process case forces SQLite to roll back the move after a successful provider summary. Before the atomic fix, reopen returned 409 from `/send-now`; afterward the summary is unfinished, reopen retries it without the draft or unread prompt in its input, and the worker answers the unread prompt once.
- `./packages/sdk/js/script/build.ts` from the repository root and `bun run generate` from `packages/client`: both exit 0. `bun typecheck`: clean.
- Initial selected runs: 333 passed, 1 skipped, 0 failed (196 service tests, 134 prompt integration cases, 3 real-process restarts). Package typecheck and native Linux build/`--version` smoke passed. An earlier, broader run before the atomic and explicit-cut changes passed 450 tests, with 2 skipped.
- Review follow-up: 157 focused tests passed with no failures, including the three process-restart cases, the old unmarked note, the post-marker note, and repeated sends by original and intermediate IDs. Package typecheck and both SDK generators passed. A warm SQLite fixture with 33,973 messages measured approximately 27–33 ms per alias lookup; ordinary server-generated IDs skip this lookup.
- Second review: red tests reproduced an unrelated later answer being returned for a retry and a moved retry failing to release a pause. Both passed. The temporary message-table index was rejected before shipping and removed. The metadata-map tests cover storage, repeated moves, bounded eviction, fork isolation, and ordinary sends ignoring old per-message aliases. Core schema and migration artifacts exactly match the pre-index branch.
- Final metadata-map run: 160 focused OpenCode tests passed, including all three real-process restart tests; package typecheck, SDK generation and Core migration consistency passed. The restart fixture seeds SQLite after the first server stops, so its write cannot race the server's last commit.
- Real surface: the process-restart cases use actual `opencode serve` processes and `/send-now` against an isolated local provider and SQLite database. No production traffic.

### Merge checks

The coordinator asked for a `git merge-tree` check against four changes for later builds that touch the same places:

| Change | Result |
|---|---|
| `3f6d5ed283` | Conflicts in `prompt.ts`, `message-v2.ts`, the v1 user schema and legacy generated SDK types; README already conflicted at the base. |
| `341b5f5cde` (overflow) | Same conflicts as `3f6d5ed283`. |
| `e3bb96ed6f` (killed compaction) | Same conflicts plus `compaction.ts` and `compaction-continuation.ts`; reconcile mark closing with atomic completion. |
| `b5753688b2` (reminder label) | Source merges; both branches insert cases at the same place in `prompt.test.ts`. Keep both blocks. |

## Review

[Independent review](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d4008fe57ffeFM5DNTdSqhekQI) found two cases, both reproduced and fixed:

- Compaction used to lose the chosen cut if its prompt was moved. The selected position is retained and the durable cursor points at a row that still exists.
- An interruption between a successful provider summary and moving the prompt could hide the prompt. Completion and the move now publish atomically. The forced rollback followed by a real restart covers that boundary.

## Known limits

- The restart tests cover before compaction, after a rolled-back summary settlement, and after a durable answer. They do not establish exactly-once execution across arbitrary crashes: a crash after an assistant row is created but before the provider is asked can still leave an unanswered prompt, as on the base. That window was not changed here.
- No new test covers a `/compact` before the session's first step: every case in the matrix has an answered prompt before it.
- If Vibeterm moves a session to an older OpenCode engine that does not resolve compaction move aliases, retrying a moved prompt by its original ID can be answered twice. IDs evicted after the newest 50 replacements and aliases written only in the superseded per-message format are not guaranteed to reconcile. There is no backfill or history-scan fallback.
- An unmarked legacy row does not trigger the new idle compaction behavior by itself. A fresh prompt behind a stopped step retains the base behavior in this branch.
- P3, not fixed: OMO's legacy model fallback continues a turn on another model with a directive that names it. A later step of that turn, or a compaction during it, can lose that model and go on with the session's own. [`ses_d402a1dc1ffe4YxuGO122ra2q6`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d402a1dc1ffe4YxuGO122ra2q6) found it by reading the code while reviewing `automatic-input-source`. The compaction case is already in that branch's base.

## Build and install

- Build: native Linux build and `--version` smoke passed with the offline models fixture.
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `ee49305228` - keep unread input after summary, preserve explicit cuts, and commit summary completion with the replay boundary.
- `8e652e6920` - avoid unrelated replies and honor `unpause` on retries. `73c46dca72` removes the unshipped index from `7bce17e514`.
- `9e4ed87f9a` - store bounded retry aliases in session metadata without changing the message table.
- `121c4201a3` - a moved retry applies a pending revert through ordinary admission, and a finished answer or a deleted input retires its aliases.
- `b606370913` - aliases stay through the turn after the answer: a finished answer marks its prompts in `metadata.answeredMovedPrompts`, and the next finished turn removes them.
- `de6ce2aee6` - by the fork coordinator: retiring or finishing an alias gives the session a new time ([why](../features/2026-12-29-unchanged-metadata-not-written.md)).
- Related work: `5502c974b0` stores the same `noReply` mark and `4a99586fcb` answers an unread prompt after a `/compact` at rest. Neither is in this branch's base. When `compact-answers-waiting` lands, keep one copy of each.
- Required trailer: `AI-Session-ID: ses_d41877f63ffeRrgiWWRj7pWG8w`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-28-compact-keeps-unread-prompt.md
```

## Unknowns and blocked verification

- Fresh editor diagnostics timed out for the implementation session; `bun typecheck` is the evidence for types.
- No real provider account was used: every model answer in these tests comes from the local test server.
