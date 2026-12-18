# A Vibeterm transfer's source hold refuses every history write to the moving session

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/transfer-source-hold`
- First local commit: TBD (this commit)
- Current local commit(s): TBD (this commit)
- Upstream base when introduced: `97af98800e` (`dev-nowaker`)
- Last checked against upstream: `97af98800e`

## Original request

> Write fence where the writes happen. The fork already gates history writes (MessageHistoryState.assertWritable / withWritableHistory, SessionError.mapProtectedHistory, plus the pause). Find the smallest seam where a session-level transfer hold that Tools sets (session.metadata.vibeterm via _lib/vibeterm-session-meta, or the existing pause with a transfer source) makes every history-mutating path refuse in the fork: prompt, revert/unrevert, message delete, unqueue, compaction, fork-from, title/share edits that touch history. Clear it at flip commit or rollback.

(Oracle review of opencode-tools `ed46884c0`, relayed by coordinator `ses_ef8235798ffejGr4sa22eXmVNv`.)

## Goals

- While `metadata.vibeterm.transferSourceHold` names a session and this machine (or the process has no `VIBETERM_MACHINE_ID`), `MessageHistoryState.assertWritable` refuses with `protected-message-history`, naming the move and the command that finishes or rolls it back. Every route already gated by it refuses: prompt, shell, command, revert/unrevert/apply/cleanup, unqueue, send-now, pause/unpause/discard, summarize, message delete, part edits, fork, removal.
- `Session.setMetadata` keeps the hold through generic metadata writes; a native fork copy drops it; a duplicate key makes execution authority ambiguous.

## Non-goals

- Title and share edits do not touch history and stay allowed.
- Tools sets and clears the hold (opencode-tools `_lib/vibeterm-session-transfer/source-hold.ts`); this engine only enforces it.

## Rationale and constraints

- A transfer's census at quiesce and carry only sees who holds the database at that moment. An OpenCode that already had the session open (the native session picker) could revert it after the census without changing message or part IDs, and the flip would still commit.

## Verification

- `test/server/transfer-source-hold.test.ts`: a real scratch server refuses revert, prompt and message delete for a hold naming its machine, leaves the row and messages unchanged, and reverts once the hold is lifted; a hold naming another machine changes nothing. Without the fix the held revert answers 200.
