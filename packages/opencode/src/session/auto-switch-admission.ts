import { Schema } from "effect"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { isDeepStrictEqual } from "node:util"
import { SessionPause } from "./pause"
import { isOmoNotice } from "@opencode-ai/core/v1/derived-input"
import { MessageID, SessionID } from "./schema"
import type { Session } from "./session"

const Receipt = Schema.Struct({ version: Schema.Literal(1), partIds: Schema.Array(Schema.String) })
const Stamp = Schema.Struct({ acceptedAt: Schema.Int.check(Schema.isGreaterThan(0)) })
const RouteGuard = Schema.Struct({
  version: Schema.Literal(1),
  sessionID: SessionID,
  messageID: MessageID,
  expected: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("cleared") }),
    Schema.Struct({ kind: Schema.Literal("unpaused") }).annotate({
      description: "Admit only if the pause is absent, cleared, or actively lifted, checked in the admission transaction.",
    }),
    Schema.Struct({
      kind: Schema.Literal("park"),
      at: SessionPause.Info.fields.at,
      source: SessionPause.Source,
      refusedRoute: Schema.Struct({ providerID: Schema.String, modelID: Schema.String }),
    }),
  ]),
})
const decodeReceipt = Schema.decodeUnknownOption(Receipt)
const decodeRouteGuard = Schema.decodeUnknownOption(RouteGuard, { onExcessProperty: "error" })

export function ownsPart(part: typeof SessionV1.Part.Type | undefined) {
  return part?.type === "text" && (part.metadata?.vibetermInboxReceipt !== undefined ||
    part.metadata?.vibeterm?.acceptedAt !== undefined)
}

export function acceptedAt(message: SessionV1.WithParts) {
  const text = message.parts.filter((part): part is SessionV1.TextPart => part.type === "text")
  const receipts = text.filter((part) => part.metadata?.vibetermInboxReceipt !== undefined)
  if (!receipts.length) {
    if (text.some((part) => part.metadata?.vibeterm?.provenance ||
      // OMO opens its own notices with such a block and sends them past the inbox.
      (!isOmoNotice(part) && part.text.includes("[vibeterm_metadata]")))) return undefined
    return message.info.time.created
  }
  const receipt = inboxReceipt(receipts)
  if (!receipt) return undefined
  const stamped = text.find((part) => !part.ignored && !part.synthetic && receipt.partIds.includes(part.id))
  const stamp = Schema.decodeUnknownOption(Stamp)(stamped?.metadata?.vibeterm)
  if (stamp._tag === "None" || stamp.value.acceptedAt > message.info.time.created) return undefined
  return stamp.value.acceptedAt
}

function inboxReceipt(receipts: SessionV1.TextPart[]) {
  const part = receipts.length === 1 ? receipts[0] : undefined
  if (!part?.ignored || !part.synthetic || part.text !== "") return
  const parsed = decodeReceipt(part.metadata?.vibetermInboxReceipt)
  if (parsed._tag === "Some") return { part, partIds: parsed.value.partIds }
}

export function takeRouteGuard(message: SessionV1.WithParts) {
  const stamped: { part: SessionV1.TextPart; value: unknown }[] = []
  const receipts: SessionV1.TextPart[] = []
  for (const part of message.parts) {
    if (part.type !== "text" || !part.metadata) continue
    if (part.metadata.vibetermInboxReceipt !== undefined) receipts.push(part)
    if (!Object.hasOwn(part.metadata, "vibetermInboxRouteGuard")) continue
    const { vibetermInboxRouteGuard, ...metadata } = part.metadata
    stamped.push({ part, value: vibetermInboxRouteGuard })
    part.metadata = metadata
  }
  if (stamped.length === 0) return
  const [stamp] = stamped
  const receipt = inboxReceipt(receipts)
  if (!stamp || stamped.length !== 1 || !receipt || receipt.part !== stamp.part || receipt.partIds.length === 0)
    return "invalid" as const
  const guard = decodeRouteGuard(stamp.value)
  const { id, sessionID } = message.info
  if (
    guard._tag === "None" || guard.value.sessionID !== sessionID || guard.value.messageID !== id ||
    stamp.part.sessionID !== sessionID || stamp.part.messageID !== id
  ) return "invalid" as const
  const linked = new Set<string>(message.parts.flatMap((part) =>
    part !== stamp.part && part.sessionID === sessionID && part.messageID === id ? [part.id] : [],
  ))
  if (!receipt.partIds.every((partID) => linked.has(partID))) return "invalid" as const
  return guard.value.expected
}

export function routeMatches(expected: typeof RouteGuard.Type.expected, metadata: Session.Info["metadata"]) {
  switch (expected.kind) {
    case "cleared":
      return metadata?.pause === null || SessionPause.isLifted(metadata)
    case "unpaused": {
      const pause = metadata?.pause
      return pause === undefined || pause === null || SessionPause.isLifted(metadata)
    }
    case "park": {
      const pause = SessionPause.read(metadata)
      return pause?.at === expected.at && pause.root === undefined &&
        isDeepStrictEqual(pause.source, expected.source) &&
        // A tier park also records the variant, which the inbox's guard does not name.
        pause.error?.model?.providerID === expected.refusedRoute.providerID &&
        pause.error.model.modelID === expected.refusedRoute.modelID
    }
  }
}

export function stripWireStamp(metadata: Record<string, unknown>) {
  const {
    vibetermInboxReceipt: receipt, vibetermInboxRouteGuard: routeGuard, vibetermInboxArrival: arrival, vibeterm, ...rest
  } = metadata
  if (!vibeterm || typeof vibeterm !== "object" || !Object.hasOwn(vibeterm, "acceptedAt")) {
    return { ...rest, ...(vibeterm !== undefined && { vibeterm }) }
  }
  const stripped = Object.fromEntries(Object.entries(vibeterm).filter(([key]) => key !== "acceptedAt"))
  return { ...rest, vibeterm: stripped }
}

export * as AutoSwitchAdmission from "./auto-switch-admission"
