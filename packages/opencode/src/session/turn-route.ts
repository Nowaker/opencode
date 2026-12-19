import { Schema } from "effect"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { isRecord } from "@/util/record"
import { MessageID, SessionID } from "./schema"

export type Binding = {
  readonly sessionID: SessionID
  readonly messageID: MessageID
  readonly machineID?: string
  readonly checkpointID?: MessageID
  readonly selection: {
    readonly agent: string
    readonly model: Readonly<SessionV1.User["model"]>
  }
  readonly kind: "manual" | "machine"
  readonly pending?: true
}

const Stored = Schema.Struct({
  sessionID: SessionID,
  messageID: MessageID,
  machineID: Schema.optionalKey(Schema.String),
  checkpointID: Schema.optionalKey(MessageID),
  selection: Schema.Struct({
    agent: SessionV1.User.fields.agent,
    model: SessionV1.User.fields.model,
  }),
  kind: Schema.Literals(["manual", "machine"]),
  pending: Schema.optionalKey(Schema.Literal(true)),
})
const decode = Schema.decodeUnknownOption(Stored, { onExcessProperty: "error" })

const decodeCompaction = Schema.decodeUnknownOption(Schema.Struct({
  sessionID: SessionID,
  anchorID: MessageID,
  tailID: Schema.optionalKey(MessageID),
  state: Schema.Literals(["prepared", "continue", "stop"]),
}))

export function ownsPart(part: unknown) {
  return isRecord(part) && isRecord(part.metadata) &&
    (Object.hasOwn(part.metadata, "turnRouteCompaction") || Object.hasOwn(part.metadata, "turnRouteRetired"))
}

export function stripPart<T extends SessionV1.Part>(part: T): T {
  if (part.type !== "text" || !part.metadata || !ownsPart(part)) return part
  const { turnRouteCompaction, turnRouteRetired, ...metadata } = part.metadata
  return { ...part, metadata }
}

export function compaction(parts: readonly SessionV1.Part[]) {
  if (!parts.some((part) => part.type === "compaction")) return undefined
  const entries = parts.filter((part) => part.type === "text" && part.metadata?.turnRouteCompaction !== undefined)
  const part = entries.length === 1 ? entries[0] : undefined
  if (part?.type !== "text" || !part.ignored || !part.synthetic) return undefined
  const result = decodeCompaction(part.metadata?.turnRouteCompaction)
  if (result._tag === "Some" && result.value.sessionID === part.sessionID) return { part, ...result.value }
}

export function read(session: {
  readonly id: SessionID
  readonly metadata?: Readonly<Record<string, unknown>>
}): Binding | undefined | null {
  const value = session.metadata?.turnRoute
  if (value === undefined || value === null) return undefined
  const parsed = decode(value)
  if (parsed._tag === "None") return null
  if (parsed.value.sessionID !== session.id) return null
  return parsed.value.machineID === (process.env.VIBETERM_MACHINE_ID || undefined) ? parsed.value : null
}

export function same(left: Binding | null | undefined, right: Binding | null | undefined): boolean {
  if (!left || !right) return left === right
  return (
    left.sessionID === right.sessionID &&
    left.messageID === right.messageID &&
    left.machineID === right.machineID &&
    left.checkpointID === right.checkpointID &&
    left.kind === right.kind &&
    left.pending === right.pending &&
    left.selection.agent === right.selection.agent &&
    left.selection.model.providerID === right.selection.model.providerID &&
    left.selection.model.modelID === right.selection.model.modelID &&
    left.selection.model.variant === right.selection.model.variant
  )
}

export * as SessionTurnRoute from "./turn-route"
