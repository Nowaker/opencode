---
ai_authors:
  - session: ses_d29fb36c1ffexdnWC6sT1nw0lU
    model: openai/gpt-6.2-sol
    variant: medium
    agent: Hephaestus - Deep Agent
    machine: desktop
    tool: opencode (Vibeterm)
    role: "audit, Asgard verification and text"
    date: 2027-01-02
  - session: ses_d29f4ca26ffevGGG9kGmpGsC1c
    model: openai/gpt-6-luna-fast
    variant: low
    agent: explore
    machine: desktop
    tool: opencode (Vibeterm)
    role: row freshness audit
  - session: ses_d29f9a621ffexV2w0HoIbRif3I
    model: openai/gpt-6-luna-fast
    variant: low
    agent: explore
    machine: desktop
    tool: opencode (Vibeterm)
    role: metadata writer audit
  - session: ses_d29f0ea05ffesj04oqPD2etVcj
    model: openai/gpt-6.2-sol
    variant: low
    agent: Sisyphus-Junior
    machine: desktop
    tool: opencode (Vibeterm)
    role: approved and parked receipt audit
---

# 2027-01-02 transfer source hold rebuild

- Session: [OpenCode source-hold rebuild](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d29fb36c1ffexdnWC6sT1nw0lU). Companion: [Vibeterm source-hold work](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d43e696deffeJea5GJkQJRHlzm).
- Integration branch: `dev-nowaker`; worktree: `feat/transfer-source-hold`; pinned integration base: `6fcdde15ce0a4ffab3529915c23203fe7ec792d6`.
- Source and record rebuilt from `8aae728713` and `7bb7773eb9` without changing the old branch. [Feature and stable seams](../features/2026-12-18-transfer-source-hold.md).
- Signed source: `6da43f7499ff5d1a185bc5664b0af35e2fd45a17`.

> Treat the hold like approvedCallbackClaim there: only the current row owns it, never a payload.

## Where the hold is checked

| Path | Behavior |
|---|---|
| Prompt and moved-prompt retry | The preflight loads the current row, not cached metadata. Final admission rereads it under `BEGIN IMMEDIATE`, including referenced histories and destinations changed by hooks. No new prompt or alias is admitted while held. |
| Part edits, message and session deletion | The write transaction checks the row before changing anything. Part edits also check referenced owners. Session removal checks the tree again at deletion. |
| Fork | Reports the typed refusal at entry and rechecks the source under the transaction that creates the destination. The copied metadata excludes the hold; the transaction does not span the copy of history. |
| Revert, unrevert and plugin undo/redo | A held session refuses history actions. Apply/settle recheck under the writer lock after any FileWork wait, leaving the revert marker and tail intact on refusal. File undo/redo already in progress rely on the mover's owner drain; no database write lock spans filesystem I/O. |
| Loop, shell, command, unqueue, compact, send-now, pause, unpause and discard | Existing writability gates reload the row at the entry to the action; a held request is refused, not acknowledged. Inherited-pause mutations recheck the child. A runner already admitted can still write its own message and parts. |
| Approved action | Preflight and settlement report `paused`, not `armed-revert`, for a source hold. Claim checks inside its immediate transaction. A result already stored is looked up before refusal; a result that remains unrecorded can be settled with the same receipt without rerunning the action. |
| Parked child | `mayArm` is advisory. Direct admission and reopening under `pauses.mutate` each check the hold in the transaction that opens the receipt. Dispatch cannot claim a held receipt. Recovery defers with `unverified`, without changing the journal or pause. The companion's hold installer declines while an unsettled receipt exists. |
| Metadata and reads | Plain reads stay available. V1 event projection, including replay, ignores payload holds and preserves a row hold. Generic patch replaces only caller-owned data; the hold remains row-owned. Import creation strips it; an import collision does not replace metadata; the share field is separate. |

## Verification

- Asgard jobs use isolated source worktrees and scratch SQLite databases. No live move, fork, takeover, database replacement, build, install or restart was run.
- Both `bun run typecheck` commands (`packages/opencode` and `packages/schema`, each running `tsgo --noEmit`) passed in `sourcehold-types-v2-d29fb36` after fixing raw JSON narrowing and exposing the scratch database service to the revert test layer.
- Pinned base plus tests (`sourcehold-red-d29fb36`): machine provenance 32 pass / 4 fail (stale projection and three generic metadata cases); approved receipts 10 pass / 2 fail (claim and settle wrongly accepted); import 1 pass / 1 fail (retained incoming hold); held HTTP prompt 200 instead of 409; parked recovery returned a settled result instead of `unverified`. Additional timeouts and the first revert fixture's missing-service failure are not behavioral proof.
- First candidate (`sourcehold-green-d29fb36`): 17 of 19 suites passed. This includes all five scratch HTTP hold tests, the OpenAPI suite, the three approved-action surfaces, and both idle/running pause-ordering assertions. The pause suite was 311 pass / 1 fail (an existing deferred-subagent Stop case timed out); the revert suite was 81 pass / 1 fail (the old test fixture lacked its database service).
- The parked-child writer race passed on the candidate (`sourcehold-arm-green-d29fb36`, 1 pass / 0 fail): a separate SQLite connection commits the hold while admission waits for the writer; no prompt, receipt or pause changes, and the same operation works after release.
- Corrected candidate (`sourcehold-fix-d29fb36`): revert and compaction 82/82, parked-child 258/258, machine provenance 36/36. The HTTP suite passed four cases; the malformed-hold control timed out while creating its test session, before reaching the hold assertion.
- Isolated baseline checks confirmed the writer races: parked admission returned `accepted/pending` instead of `refused/unverified`; HTTP message deletion returned 200 instead of 409; revert application returned success instead of the history refusal.
- The existing deferred-subagent Stop case timed out in two earlier candidate runs. In three alternating, isolated pairs on the same Asgard checkout (`sourcehold-pause-paired-d29fb36`), plain base and corrected candidate both passed 3/3; starting one-minute loads were 21.37/17.99, 18.43/17.83 and 16.57/15.87 (base/candidate). This did not reproduce a candidate-only failure. Both new reply-order cases also passed on the corrected candidate.
- The first candidate passed the malformed-hold HTTP control; the corrected run and its isolated retry timed out before placing the hold, at scratch `POST /session`. The direct decoder probe accepted no empty field. The plugin-undo candidate passed, but the first isolated baseline attempt also timed out before its assertion.
- The requested build and outside review are separate handoff steps. The fork does not own the move's real pause, flip or rollback, which were not exercised here.

## Outside review follow-up

- Signed review source: `8f55d98c59025d5d3110dc57d2b42c6cd4e389df`.
- The review baseline `8d430b4429`, with test changes only, reproduced stored Stop marks, partial archive PATCH, colliding import, and late pause, compaction, summary, message-only undo and redo writes. The same-engine and copied-database unpause cases did not deliver the completed native child answer. A separate baseline test stored two prompt markers for the same child answer. The original test-only patch passed the OpenCode typecheck.
- Raw table writers outside the projectors: CLI import relocates `session` and adds `message` and `part` rows and must check the hold. `Session.storeMetadata` replaces caller-owned session metadata while preserving the row's hold. Approved callback claim acquisition checks the hold inside its immediate write, and release removes only its own token. `project.ts` migration and auto-adoption update only `project_id`, which is not history or a source comparison field. The core versioned usage and path migrations are startup maintenance, not runtime writes: the path migration normalizes `directory` and `path`. No other production direct message or part table writer was found outside import and projection.
- `bun run generate` in `packages/client` passed and produced no generated diff after the PATCH route declared the existing protected-history 409.
- `sourcehold-review-green-d29fb36` passed all ten targeted suite commands, including Stop, archive, import, late pause and history writes, native result delivery, and public OpenAPI. The added pause-clear race failed on `8d430b4429` because the parent never received the answer and passed on the fenced candidate. The focused fenced run passed 10/10 across the race, same-engine and fresh-engine recovery, deduplication, and HTTP hold tests. Both package typechecks passed on the final snapshot.
- The copied-database tests use a loopback provider and synthetic native launch metadata. The race test commits the child answer between scan and pause clear without a live notifier. These establish durable recovery and transactional deduplication, not an actual cross-machine transfer or a live-notifier race. Builds, installs and live moves remain outside this delivery.
- Final Asgard candidate (`sourcehold-review-final-checks-d29fb36`): 126 pass, 0 fail. Recovery fence 1/1; parked replacement and native recovery 4/4; HTTP transfer hold and wording 5/5; import 1/1; archive 1/1; late pause 1/1; late revert/unrevert/compaction/summary 4/4; pause contention 1/1; revert/compaction 82/82; summary reads 2/2; public OpenAPI 21/21; focused Stop and pause ordering 3/3.
