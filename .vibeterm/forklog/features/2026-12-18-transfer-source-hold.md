# The old host stops accepting history changes while a session moves

## Identity

- Integration branch: `dev-nowaker`; delivery branch: `feat/transfer-source-hold` (not landed or installed).
- First source: `8aae728713` on `fix/transfer-source-hold`, cut from `05963eae7c`. This branch rebuilds it on `6fcdde15ce0`.

## Original request

> SOURCE HOLD: metadata.vibeterm.transferSourceHold on every session of the moving tree, from the move's pause until its flip or rollback. The fork refuses every history write to such a session (MessageHistoryState.assertWritable). Without it, an OpenCode that already has the session open (the native picker) can still prompt or revert it during a move.

## Behavior

- Vibeterm owns `metadata.vibeterm.transferSourceHold` in the SQLite row. A valid hold binds only to that session and the source machine, or to an engine without a machine ID. OpenCode refuses history writes with `409 ProtectedMessageHistoryError`; the message gives the target, job, and `vt-transfer-session session=<root>` command on the target.
- `MachineProvenance.mergeMetadata` preserves the row's hold, never the event payload's. A delayed event or generic metadata patch cannot revive a cleared hold. Creation, import and native fork exclude the field from incoming metadata. Session and transcript reads still work. Writes from a runner already admitted can finish; the mover must wait for that runner to settle before installing a hold.
- Approved-action claims and pending parked-child receipts exclude a hold at their SQLite write boundary. The companion mover checks the reverse order when installing the hold. A deferred recovery returns `unverified` without settling the receipt. Clearing the hold does not emit an event or start a turn.

## Verification and timeline

- If the target cannot be reached, the same 409 also points to `vt-transfer-session session=<root> keep_here=true` on the machine holding the session. Vibeterm owns that operation; OpenCode never clears the hold itself.
- 2026-12-18: initial behavior and isolated HTTP proof recorded by [the original session](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d789c9231ffeLgP68TWSu4B2CY), source `8aae728713`, record `7bb7773eb9` on the old branch.
- 2027-01-02: rebuild, check row ownership, serialize destructive writes, and verify pause/receipt behavior; see [the rebuild record](../sessions/2027-01-02-transfer-source-hold.md).
