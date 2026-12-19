import { Schema } from "effect"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { MessageID, SessionID } from "./schema"

export type Binding = {
  readonly sessionID: SessionID
  readonly messageID: MessageID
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
  selection: Schema.Struct({
    agent: SessionV1.User.fields.agent,
    model: SessionV1.User.fields.model,
  }),
  kind: Schema.Literals(["manual", "machine"]),
  pending: Schema.optionalKey(Schema.Literal(true)),
})
const decode = Schema.decodeUnknownOption(Stored, { onExcessProperty: "error" })

export function read(session: {
  readonly id: SessionID
  readonly metadata?: Readonly<Record<string, unknown>>
}): Binding | undefined | null {
  if (!session.metadata || !Object.hasOwn(session.metadata, "turnRoute")) return undefined
  const parsed = decode(session.metadata.turnRoute)
  return parsed._tag === "Some" && parsed.value.sessionID === session.id ? parsed.value : null
}

export function same(left: Binding | null | undefined, right: Binding | null | undefined): boolean {
  if (!left || !right) return left === right
  return (
    left.sessionID === right.sessionID &&
    left.messageID === right.messageID &&
    left.kind === right.kind &&
    left.pending === right.pending &&
    left.selection.agent === right.selection.agent &&
    left.selection.model.providerID === right.selection.model.providerID &&
    left.selection.model.modelID === right.selection.model.modelID &&
    left.selection.model.variant === right.selection.model.variant
  )
}

export * as SessionTurnRoute from "./turn-route"
