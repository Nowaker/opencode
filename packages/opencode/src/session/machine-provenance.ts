import os from "node:os"
import type { Creator, LastExecution } from "@opencode-ai/schema/machine-provenance"
import { transferPendingFor } from "@opencode-ai/schema/machine-provenance"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { Effect, Schema } from "effect"
import { isRecord } from "@/util/record"
export * as MachineProvenance from "./machine-provenance"

const TransferIdentity = {
  sessionId: Schema.String,
  jobId: Schema.String,
  machineId: Schema.String,
  sourceMachineId: Schema.String,
}
const decodeTransferHome = Schema.decodeUnknownOption(
  Schema.Struct({ ...TransferIdentity, at: Schema.Finite, machine: Schema.String, source: Schema.String }),
)

export class WrongExecutionHome extends Schema.TaggedErrorClass<WrongExecutionHome>()("WrongExecutionHome", {
  sessionId: Schema.String,
  machineId: Schema.String,
  message: Schema.String,
}) {}

export class TransferPending extends Schema.TaggedErrorClass<TransferPending>()("TransferPending", {
  sessionId: Schema.String,
  jobId: Schema.String,
  message: Schema.String,
}) {}

export type ExecutionError = TransferPending | WrongExecutionHome

export function isExecutionError(error: unknown): error is ExecutionError {
  return error instanceof TransferPending || error instanceof WrongExecutionHome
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

export const assertExecutionHome = Effect.fnUntraced(function* (session: {
  readonly id: string
  readonly metadata?: Record<string, unknown>
}) {
  const vibeterm = session.metadata?.vibeterm
  if (!isRecord(vibeterm)) return
  const machineId = localMachineId()
  const explanation = machineId === undefined
    ? "; this process has no Vibeterm machine identity"
    : "; this copy is for reading history"
  const pending = transferPendingFor(session.id, session.metadata)
  if (pending && (machineId === undefined || pending.machineId === machineId))
    return yield* new TransferPending({
      sessionId: session.id,
      jobId: pending.jobId,
      message: `Session ${session.id} is still being transferred${explanation}`,
    })

  const committed = decodeTransferHome(vibeterm.transferHome)
  const home = committed._tag === "Some" && committed.value.sessionId === session.id
    ? committed
    : decodeTransferHome(vibeterm.transferReplica)
  if (home._tag === "Some" && home.value.sessionId === session.id && home.value.machineId !== machineId)
    return yield* new WrongExecutionHome({
      sessionId: session.id,
      machineId: home.value.machineId,
      message: `Session ${session.id} can only run on ${home.value.machine}${explanation}`,
    })
})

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
