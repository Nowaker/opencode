import { randomUUID } from "node:crypto"
import type { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { SessionTable } from "@opencode-ai/core/session/sql"
import type { ApprovedActionRefused } from "@opencode-ai/plugin"
import { hasApprovedCallbackClaim } from "@opencode-ai/schema/machine-provenance"
import { and, eq, sql } from "drizzle-orm"
import { Effect, Option } from "effect"
import { isRecord } from "@/util/record"
import { MachineProvenance } from "./machine-provenance"
import { MessageHistoryState } from "./message-history-state"
import type { SessionID } from "./schema"

type DB = Database.Interface["db"]
type Claim = { readonly sessionID: SessionID; readonly token: string }

export const acquire = Effect.fnUntraced(function* (db: DB, sessionID: SessionID) {
  // A savepoint is not enough: the claim must be visible to other writers before admission returns.
  if (Option.isSome(yield* Effect.serviceOption(db.$client.transactionService))) return refuse("owner-unavailable")
  return yield* DatabaseTransaction.immediate(db, () =>
    Effect.gen(function* () {
      const row = yield* db.select(MachineProvenance.executionAuthority).from(SessionTable)
        .where(eq(SessionTable.id, sessionID)).get()
      if (!row) return refuse("session-not-found")
      const metadata = row.metadata ?? undefined
      if (MessageHistoryState.sourceHold({ id: sessionID, metadata })) return refuse("paused")
      const home = yield* MachineProvenance.assertExecutionHome(sessionID, row).pipe(Effect.option)
      if (Option.isNone(home)) return refuse("stale-owner")
      if (hasApprovedCallbackClaim(metadata)) return refuse("busy")

      // PID and start time are evidence only. A crash leaves the claim in place; there is no expiry.
      const claim = { sessionID, token: randomUUID(), pid: process.pid, processStartedAt: performance.timeOrigin, claimedAt: Date.now() }
      const vibeterm = isRecord(metadata?.vibeterm) ? metadata.vibeterm : {}
      yield* db.update(SessionTable).set({
        metadata: { ...metadata, vibeterm: { ...vibeterm, approvedCallbackClaim: claim } },
        time_updated: sql`${SessionTable.time_updated}`,
      }).where(eq(SessionTable.id, sessionID)).run()
      return { kind: "claimed", sessionID, token: claim.token } as const
    }),
  )
})

export const release = (db: DB, claim: Claim) =>
  DatabaseTransaction.immediate(db, () => db.update(SessionTable).set({
    metadata: sql`json_remove(${SessionTable.metadata}, '$.vibeterm.approvedCallbackClaim')`,
    time_updated: sql`${SessionTable.time_updated}`,
  }).where(and(
    eq(SessionTable.id, claim.sessionID),
    eq(sql`json_extract(${SessionTable.metadata}, '$.vibeterm.approvedCallbackClaim.sessionID')`, claim.sessionID),
    eq(sql`json_extract(${SessionTable.metadata}, '$.vibeterm.approvedCallbackClaim.token')`, claim.token),
  )).run()).pipe(Effect.asVoid)

// Native direct metadata writers pass a read projection that omits the claim. Copy its raw JSON only from this row.
export function preserveInReplacement(metadata: Record<string, unknown>) {
  const replacement = JSON.stringify({ ...metadata, vibeterm: isRecord(metadata.vibeterm) ? metadata.vibeterm : {} })
  return sql`case
    when json_type(${SessionTable.metadata}, '$.vibeterm.approvedCallbackClaim') is not null
    then json_set(${replacement}, '$.vibeterm.approvedCallbackClaim',
      ${SessionTable.metadata} -> '$.vibeterm.approvedCallbackClaim')
    else ${JSON.stringify(metadata)} end`
}

function refuse(reason: ApprovedActionRefused["reason"]): ApprovedActionRefused {
  return { kind: "refused", reason }
}

export * as ApprovedCallbackClaim from "./approved-callback-claim"
