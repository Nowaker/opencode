import os from "node:os"
import { LastExecution, transferPendingFor, type Creator } from "@opencode-ai/schema/machine-provenance"
import { SessionTable } from "@opencode-ai/core/session/sql"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { sql } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { isRecord } from "@/util/record"
export * as MachineProvenance from "./machine-provenance"

const TransferInteger = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }))
const decodeTransferHome = Schema.decodeUnknownOption(
  Schema.Struct({
    sessionId: Schema.NonEmptyString,
    jobId: Schema.NonEmptyString,
    machineId: Schema.NonEmptyString,
    sourceMachineId: Schema.NonEmptyString,
    machine: Schema.NonEmptyString,
    source: Schema.NonEmptyString,
    at: TransferInteger,
    epoch: Schema.optional(TransferInteger),
  }),
)
const decodeExecution = Schema.decodeUnknownOption(LastExecution)

// Keep the raw-key check in the same SELECT as the decoded payload, matching Vibeterm's authority-ambiguity.ts.
const metadata = SessionTable.metadata
const namespace = sql`envelope.key COLLATE BINARY = 'vibeterm'`
export const executionAuthority = {
  metadata: sql`CASE WHEN json_valid(${metadata}) THEN ${metadata} END`.mapWith(metadata),
  lastExecutionBound: sql<number | null>`CASE WHEN json_valid(${metadata}) THEN
    json_extract(${metadata}, '$.vibeterm.lastExecution.sessionId') = ${SessionTable.id} END`,
  ambiguousAuthority: sql<number>`CASE WHEN json_valid(${metadata}) THEN CASE WHEN json_type(${metadata}) = 'object' THEN (
    EXISTS (SELECT 1 FROM json_each(${metadata}) AS envelope WHERE ${namespace} LIMIT 1 OFFSET 1)
    OR EXISTS (
      SELECT 1 FROM json_each(${metadata}) AS envelope
      JOIN json_each(CASE WHEN ${namespace} AND envelope.type = 'object' THEN envelope.value ELSE '{}' END) AS field
      WHERE field.key COLLATE BINARY IN (
        'autoSwitch', 'autoSwitchEpisode', 'cybersecPreservation', 'cybersecEscalation', 'approvedCallbackClaim',
        'transferPending', 'transferHome', 'transferReplica', 'transferSourceHold', 'homeTransfer', 'lastExecution', 'continuationAuthority', 'successor'
      )
      GROUP BY field.key COLLATE BINARY HAVING count(*) > 1
    )
  ) ELSE 0 END ELSE 0 END`,
}

export class WrongExecutionHome extends Schema.TaggedErrorClass<WrongExecutionHome>()("WrongExecutionHome", {
  sessionId: Schema.String,
  machineId: Schema.String,
  machine: Schema.NullOr(Schema.String),
  hostname: Schema.NullOr(Schema.String),
  message: Schema.String,
}) {}

export class AmbiguousExecutionHome extends Schema.TaggedErrorClass<AmbiguousExecutionHome>()("AmbiguousExecutionHome", {
  sessionId: Schema.String,
  message: Schema.String,
}) {}

export class ExecutionHomeChangedAfterAdmission extends Schema.TaggedErrorClass<ExecutionHomeChangedAfterAdmission>()(
  "ExecutionHomeChangedAfterAdmission",
  { sessionId: Schema.String, message: Schema.String },
) {}

export class TransferPending extends Schema.TaggedErrorClass<TransferPending>()("TransferPending", {
  sessionId: Schema.String,
  jobId: Schema.String,
  message: Schema.String,
}) {}

export type ExecutionError = TransferPending | WrongExecutionHome | AmbiguousExecutionHome

export function isExecutionError(error: unknown): error is ExecutionError {
  return error instanceof TransferPending || error instanceof WrongExecutionHome || error instanceof AmbiguousExecutionHome
}

export function afterAdmission(error: ExecutionError) {
  return new ExecutionHomeChangedAfterAdmission({
    sessionId: error.sessionId,
    message: `Execution stopped because the session's execution home changed after work was admitted. ${error.message}`,
  })
}

export const assertNotStagedForRemoval = Effect.fnUntraced(function* (session: {
  readonly id: string
  readonly metadata: unknown
}) {
  const pending = transferPendingFor(session.id, session.metadata)
  if (!pending) return
  return yield* new TransferPending({
    sessionId: session.id,
    jobId: pending.jobId,
    message: "This session cannot be deleted while its transfer is pending.",
  })
})

export const assertExecutionHome = Effect.fnUntraced(function* (
  sessionId: string,
  authority: {
    readonly metadata: Record<string, unknown> | null
    readonly lastExecutionBound: number | null
    readonly ambiguousAuthority: number
  },
) {
  if (authority.ambiguousAuthority)
    return yield* new AmbiguousExecutionHome({ sessionId, message: "This session has ambiguous Vibeterm execution authority." })

  const vibeterm = authority.metadata?.vibeterm
  if (!isRecord(vibeterm)) return
  const machineId = localMachineId()
  const pending = transferPendingFor(sessionId, authority.metadata)
  if (pending && (machineId === undefined || pending.machineId === machineId))
    return yield* new TransferPending({
      sessionId,
      jobId: pending.jobId,
      message: `Session ${sessionId} is still being transferred${machineId === undefined
        ? "; this process has no Vibeterm machine identity"
        : "; this copy is for reading history"}`,
    })

  const transfer = transferHome(vibeterm.transferHome, sessionId) ?? transferHome(vibeterm.transferReplica, sessionId)
  const home = transfer
    ? { ...transfer, hostname: null }
    : authority.lastExecutionBound && machineId ? observedHome(vibeterm.lastExecution, sessionId) : undefined
  if (!home || home.machineId === machineId) return
  const machine = home.machine || null
  const hostname = home.hostname || null
  const label = machine ?? hostname ?? home.machineId.slice(0, 8)
  return yield* new WrongExecutionHome({
    sessionId,
    machineId: home.machineId,
    machine,
    hostname,
    message: `This session lives on ${label}. Sending here would make its history diverge.${machineId === undefined
      ? " This process has no Vibeterm machine identity."
      : ""}`,
  })
})

function transferHome(value: unknown, sessionId: string) {
  const home = decodeTransferHome(value)
  return home._tag === "Some" && home.value.sessionId === sessionId ? home.value : undefined
}

function observedHome(value: unknown, sessionId: string) {
  const home = decodeExecution(value)
  if (home._tag === "Some" && home.value.sessionId === sessionId && home.value.machineId && home.value.executionId)
    return home.value
}

function localMachineId() {
  return process.env.VIBETERM_MACHINE_ID || undefined
}

function host() {
  const machineId = localMachineId()
  if (!machineId) return
  return {
    machineId,
    machine: process.env.VIBETERM_MACHINE_NAME || null,
    hostname: os.hostname() || null,
    platform: os.platform(),
  }
}

export function create<T extends SessionV1.Info>(message: T): T {
  const identity = host()
  if (!identity || message.vibeterm?.creator) return message
  const creator: Creator = { ...identity, objectId: message.id, at: message.time.created, source: "stamped" }
  Object.assign(message, { vibeterm: { ...message.vibeterm, creator } })
  return message
}

export function copy<T extends SessionV1.Info>(message: T, objectId: string) {
  const creator = message.vibeterm?.creator
  if (!creator) return message.vibeterm
  return {
    ...message.vibeterm,
    creator: { ...creator, objectId, originalObjectId: creator.originalObjectId ?? creator.objectId },
  }
}

export function execution(sessionId: string): LastExecution | undefined {
  const identity = host()
  if (!identity) return
  return { ...identity, sessionId, at: Date.now(), executionId: crypto.randomUUID() }
}
