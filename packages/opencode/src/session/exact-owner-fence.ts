import type { Database } from "@opencode-ai/core/database/database"
import { SessionMaintenance } from "@opencode-ai/core/database/session-maintenance"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { LastExecution } from "@opencode-ai/schema/machine-provenance"
import { and, eq, isNull, sql } from "drizzle-orm"
import { Clock, Effect, Option, Schema } from "effect"
import { isRecord } from "@/util/record"
import { MachineProvenance } from "./machine-provenance"
import type { SessionID } from "./schema"

const SafeInteger = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }))
const FenceID = Schema.NonEmptyString.check(Schema.isMaxLength(512))

export const ExactOwnerFence = Schema.Struct({
  machineId: FenceID,
  authority: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("execution"), epoch: Schema.Literal(0) }),
    Schema.Struct({ kind: Schema.Literal("transfer"), epoch: SafeInteger, jobId: FenceID }),
  ]),
  deadlineMs: SafeInteger,
})
export type ExactOwnerFence = Schema.Schema.Type<typeof ExactOwnerFence>

const decodeTransfer = Schema.decodeUnknownOption(
  Schema.Struct({
    sessionId: Schema.NonEmptyString,
    jobId: Schema.NonEmptyString,
    machineId: Schema.NonEmptyString,
    machine: Schema.NonEmptyString,
    sourceMachineId: Schema.NonEmptyString,
    source: Schema.NonEmptyString,
    at: SafeInteger,
    epoch: Schema.optional(SafeInteger),
  }),
)
const decodeExecution = Schema.decodeUnknownOption(LastExecution)
const wrongHome = { kind: "wrong-home" } as const
const expired = { kind: "expired" } as const
type Claim<A> = { readonly kind: "claimed"; readonly value: A } | typeof expired

const metadata = SessionTable.metadata
const authorityColumns = {
  ...MachineProvenance.executionAuthority,
  archivedAt: SessionTable.time_archived,
  // Like Tools' vtActive, absent and JSON-null markers are active; duplicate markers are ambiguous.
  migratedOrAmbiguous: sql<number>`CASE WHEN json_valid(${metadata}) THEN EXISTS (
    SELECT 1 FROM json_each(${metadata}, '$.vibeterm') AS field
    WHERE field.key COLLATE BINARY = 'migrated'
    GROUP BY field.key COLLATE BINARY HAVING count(*) > 1 OR max(field.type <> 'null')
  ) ELSE 0 END`,
  // The shared projection guards the envelope. Exact proof also rejects duplicate members inside a stamp.
  ambiguousProof: sql<number>`CASE WHEN json_valid(${metadata}) THEN EXISTS (
    SELECT 1 FROM json_each(${metadata}, '$.vibeterm') AS proof
    JOIN json_each(CASE WHEN proof.type = 'object' THEN proof.value ELSE '{}' END) AS member
    WHERE proof.key COLLATE BINARY IN ('lastExecution', 'homeTransfer', 'transferHome', 'transferReplica')
    GROUP BY proof.id, member.key COLLATE BINARY HAVING count(*) > 1
  ) ELSE 0 END`,
}

/**
 * Order one in-memory CAS against other SQLite writers. Recheck `checkDeadline` in the
 * same synchronous cell update that claims the entry. The callback must not do I/O,
 * publish, settle/interrupt a fiber, or wait for work that might need the writer lock.
 * A returned refusal made no claim; a SQL failure is not a refusal (COMMIT can fail
 * after the CAS), and must not be retried as though no claim occurred.
 */
export function claimExactOwner<A, E, R>(
  db: Database.Interface["db"],
  sessionID: SessionID,
  fence: ExactOwnerFence,
  claim: (checkDeadline: () => boolean) => Effect.Effect<Claim<A>, E, R>,
) {
  return exactOwner(db, sessionID, fence, { claim, durable: false })
}

/** Durable exact-owner mutations defer projection observers until the outer commit. */
export function writeExactOwner<A, E, R>(
  db: Database.Interface["db"],
  sessionID: SessionID,
  fence: ExactOwnerFence,
  write: (checkDeadline: () => boolean) => Effect.Effect<A, E, R>,
) {
  return exactOwner(db, sessionID, fence, {
    durable: true,
    claim: (check) => write(check).pipe(Effect.map((value) => ({ kind: "claimed", value } as const))),
  })
}

const exactOwner = Effect.fnUntraced(function* <A, E, R>(
  db: Database.Interface["db"],
  sessionID: SessionID,
  fence: ExactOwnerFence,
  operation: { readonly durable: boolean; readonly claim: (checkDeadline: () => boolean) => Effect.Effect<Claim<A>, E, R> },
) {
  const clock = yield* Clock.Clock
  const checkDeadline = () => clock.currentTimeMillisUnsafe() < fence.deadlineMs
  if (!checkDeadline()) return expired
  // A savepoint in an outer transaction may read a stale snapshot without reserving the writer.
  if (Option.isSome(yield* Effect.serviceOption(db.$client.transactionService))) return wrongHome

  const work = Effect.gen(function* () {
    const row = yield* db
      .select(authorityColumns)
      .from(SessionTable)
      .where(and(eq(SessionTable.id, sessionID), isNull(SessionTable.workspace_id)))
      .get()
    const machineId = process.env.VIBETERM_MACHINE_ID
    if (!machineId?.trim() || machineId !== fence.machineId) return wrongHome
    if (!row || row.archivedAt !== null || row.ambiguousAuthority || row.ambiguousProof || row.migratedOrAmbiguous)
      return wrongHome
    if (!matchesAuthority(row.metadata?.vibeterm, row.lastExecutionBound, sessionID, fence)) return wrongHome
    // The transaction context pins db to the writer connection and its runtime generation snapshot.
    yield* SessionMaintenance.assertCurrent(db, sessionID)
    if (!checkDeadline()) return expired
    return yield* operation.claim(checkDeadline)
  })
  return yield* operation.durable ? DatabaseTransaction.boundedBatch(db, work) :
    db.transaction(() => work, { behavior: "immediate" })
})

/** The fence this machine holds over the session now, read from the same proof an exact claim checks. */
export const currentFence = Effect.fnUntraced(function* (db: Database.Interface["db"], sessionID: SessionID, deadlineMs: number) {
  const machineId = process.env.VIBETERM_MACHINE_ID
  if (!machineId?.trim()) return undefined
  const row = yield* db
    .select(authorityColumns)
    .from(SessionTable)
    .where(and(eq(SessionTable.id, sessionID), isNull(SessionTable.workspace_id)))
    .get()
  const fields = row?.metadata?.vibeterm
  if (!row || !isRecord(fields)) return undefined
  const home = Option.getOrUndefined(decodeTransfer(fields.transferHome))
  const candidates: ExactOwnerFence[] = [
    ...(home?.machineId === machineId
      ? [{ machineId, authority: { kind: "transfer", epoch: home.epoch ?? 0, jobId: home.jobId }, deadlineMs } as const]
      : []),
    { machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs },
  ]
  return candidates.find((fence) => matchesAuthority(fields, row.lastExecutionBound, sessionID, fence))
})

export function sameAuthority(left: ExactOwnerFence, right: ExactOwnerFence) {
  if (left.machineId !== right.machineId || left.authority.epoch !== right.authority.epoch) return false
  if (left.authority.kind === "execution") return right.authority.kind === "execution"
  return right.authority.kind === "transfer" && left.authority.jobId === right.authority.jobId
}

function matchesAuthority(
  fields: unknown,
  lastExecutionBound: number | null,
  sessionID: SessionID,
  fence: ExactOwnerFence,
) {
  if (!isRecord(fields)) return false
  // Presence also refuses malformed or copied holds/successors rather than falling back to stale proof.
  if (Object.hasOwn(fields, "transferPending") || Object.hasOwn(fields, "successor")) return false
  const home = Option.getOrUndefined(decodeTransfer(fields.transferHome))
  const replica = Option.getOrUndefined(decodeTransfer(fields.transferReplica))
  const execution = Option.getOrUndefined(decodeExecution(fields.lastExecution))
  const legacy = Option.getOrUndefined(decodeExecution(fields.homeTransfer))
  if (Object.hasOwn(fields, "transferHome") && home?.sessionId !== sessionID) return false
  if (Object.hasOwn(fields, "transferReplica") && replica?.sessionId !== sessionID) return false
  if (
    Object.hasOwn(fields, "lastExecution") &&
    (lastExecutionBound !== 1 || execution?.sessionId !== sessionID || !execution.machineId || !execution.executionId)
  )
    return false
  if (Object.hasOwn(fields, "homeTransfer") && (legacy?.sessionId !== sessionID || !legacy.machineId || !legacy.executionId))
    return false

  const { authority, machineId } = fence
  if (authority.kind === "execution") {
    // A legacy handoff or replica by itself is not a committed transfer or an actual runner admission.
    return (
      !home &&
      !replica &&
      !legacy &&
      execution?.machineId === machineId &&
      !execution.executionId.startsWith("transfer:") &&
      !execution.executionId.startsWith("takeover:")
    )
  }
  // Match Tools' epoch-zero interpretation of a genuine pre-epoch committed home.
  if (
    !home ||
    home.machineId !== machineId ||
    home.jobId !== authority.jobId ||
    (home.epoch ?? 0) !== authority.epoch ||
    home.jobId.startsWith("title-sync:") ||
    home.jobId.startsWith("rollback:")
  )
    return false
  // Session sync can keep an epoch-less historical title fence after the real transfer commits.
  if (!replica || (replica.epoch === undefined && replica.jobId === `title-sync:${sessionID}`)) return true
  const replicaEpoch = replica.epoch ?? 0
  if (replicaEpoch !== authority.epoch) return replicaEpoch < authority.epoch
  // Never break a same-epoch ownership conflict with the timestamp or lexicographic job order.
  return replica.machineId === machineId && replica.jobId === authority.jobId
}
