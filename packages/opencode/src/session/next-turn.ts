import { NonNegativeInt } from "@opencode-ai/core/schema"
import { Database } from "@opencode-ai/core/database/database"
import { PartTable } from "@opencode-ai/core/session/sql"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { and, eq, sql } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { OwnerQuiescence } from "@/owner/quiescence"
import { isRecord } from "@/util/record"
import { AutoSwitch } from "./auto-switch"
import { MessageID, PartID, SessionID } from "./schema"
import type { Session } from "./session"

/*
 * The session's next-turn override: an agent, model and variant its owner holds for the next turn a person or a
 * delivery starts, then drops. It lives in `metadata.vibeterm.nextTurn`, bound to the session's own ID (a fork or a
 * copy under another ID reads nothing), with a revision that every write must name. The prompt admission that takes
 * it runs that input as a one-turn profile (MessageV2.isOneTurn), clears the override and stores the applied receipt
 * in the same transaction: a notice message, never sent to a model, whose one part carries `vibetermNextTurn`.
 */

export const Profile = Schema.Struct({
  agent: SessionV1.PromptOptions.fields.agent,
  model: SessionV1.PromptOptions.fields.model,
  variant: SessionV1.PromptOptions.fields.variant,
}).annotate({ identifier: "NextTurnProfile" })
export type Profile = typeof Profile.Type

export const Pending = Schema.Struct({ id: Schema.String, profile: Profile }).annotate({ identifier: "NextTurnPending" })
export type Pending = typeof Pending.Type

export const State = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("ready"),
  sessionID: SessionID,
  ownerEpoch: Schema.String,
  revision: Schema.String,
  pending: Schema.NullOr(Pending),
}).annotate({ identifier: "NextTurnState" })
export type State = typeof State.Type

export const Unsupported = {
  version: Schema.Literal(1),
  kind: Schema.Literal("unsupported"),
  sessionID: SessionID,
  reason: Schema.Literals(["owner-unavailable"]),
}

export const Conflict = {
  error: Schema.Literals(["stale_revision", "owner_changed"]),
  state: State,
}

export const Update = Schema.Struct({
  ifOwnerEpoch: Schema.String,
  ifRevision: Schema.String,
  value: Schema.NullOr(Profile),
}).annotate({ identifier: "NextTurnUpdate" })
export type Update = typeof Update.Type

export const Applied = Schema.Struct({
  version: Schema.Literal(1),
  id: Schema.String,
  sessionID: SessionID,
  inputID: MessageID,
  pendingID: Schema.String,
  profile: Profile,
  // The agent the input asked for, the override's or else the session's, before the engine swapped it.
  requested: Schema.optionalKey(Schema.String),
}).annotate({ identifier: "NextTurnApplied" })
export type Applied = typeof Applied.Type

const Stored = Schema.Struct({ sessionId: SessionID, revision: NonNegativeInt, pending: Schema.NullOr(Pending) })
const decodeStored = Schema.decodeUnknownOption(Stored)
const decodeApplied = Schema.decodeUnknownOption(Applied)

export function stored(session: Pick<Session.Info, "id" | "metadata">) {
  const vibeterm: unknown = session.metadata?.vibeterm
  const record = decodeStored(isRecord(vibeterm) ? vibeterm.nextTurn : undefined)
  if (Option.isNone(record) || record.value.sessionId !== session.id) return { revision: 0, pending: null }
  return { revision: record.value.revision, pending: record.value.pending }
}

export function record(session: Pick<Session.Info, "id">, revision: number, pending: Pending | null) {
  return { sessionId: session.id, revision, pending }
}

export function chosen(profile: Profile) {
  return profile.agent !== undefined || profile.model !== undefined || profile.variant !== undefined
}

/** The owner's state, or undefined where this engine does not own the session. */
export const read = Effect.fnUntraced(function* (sessions: Session.Interface, session: Session.Info) {
  if (!(yield* AutoSwitch.inScope(sessions, session))) return undefined
  const current = stored(session)
  return {
    version: 1,
    kind: "ready",
    sessionID: session.id,
    ownerEpoch: OwnerQuiescence.status().ownerID,
    revision: String(current.revision),
    pending: current.pending,
  } satisfies State
})

export const mutate = Effect.fnUntraced(function* (sessions: Session.Interface, sessionID: SessionID, input: Update) {
  const current = yield* read(sessions, yield* sessions.get(sessionID))
  if (!current) return { kind: "unsupported" } as const
  if (input.ifOwnerEpoch !== current.ownerEpoch) return { kind: "conflict", error: "owner_changed", state: current } as const
  if (input.ifRevision !== current.revision) return { kind: "conflict", error: "stale_revision", state: current } as const
  const saved = yield* sessions.updateNextTurn({
    sessionID,
    revision: Number(current.revision),
    pending: input.value ? { id: randomUUID(), profile: input.value } : null,
    current: (row) => AutoSwitch.inScope(sessions, row),
  })
  const latest = yield* read(sessions, yield* sessions.get(sessionID))
  if (!latest) return { kind: "unsupported" } as const
  if (!saved) return { kind: "conflict", error: "stale_revision", state: latest } as const
  return { kind: "saved", state: latest } as const
})

/** The receipt notice for the input that took `pending`: a user message the model never reads. */
export function receipt(input: { readonly info: SessionV1.User; readonly pending: Pending; readonly requested: string }) {
  const id = MessageID.ascending()
  const applied = {
    version: 1,
    id: randomUUID(),
    sessionID: input.info.sessionID,
    inputID: input.info.id,
    pendingID: input.pending.id,
    profile: input.pending.profile,
    requested: input.requested,
  } satisfies Applied
  const info: SessionV1.User = {
    id,
    role: "user",
    sessionID: input.info.sessionID,
    time: { created: Math.max(Date.now(), input.info.time.created) },
    agent: input.info.agent,
    model: input.info.model,
    promptOptions: input.pending.profile,
  }
  const part: SessionV1.Part = {
    id: PartID.ascending(),
    sessionID: input.info.sessionID,
    messageID: id,
    type: "text",
    text: `Next turn override applied: ${label(input.info)}`,
    ignored: true,
    metadata: { vibetermNextTurn: applied },
  }
  return { info, part }
}

function label(info: SessionV1.User) {
  const model = `${info.model.providerID}/${info.model.modelID}`
  return [info.agent, info.model.variant ? `${model} ${info.model.variant}` : model].join(" · ")
}

/** The receipt already stored for an input, which an exact retry of that input reuses instead of a new override. */
export const receiptFor = Effect.fn("NextTurn.receiptFor")(function* (sessionID: SessionID, inputID: MessageID) {
  const { db } = yield* Database.Service
  const row = yield* db
    .select({ data: PartTable.data })
    .from(PartTable)
    .where(and(
      eq(PartTable.session_id, sessionID),
      eq(sql<string>`json_extract(${PartTable.data}, '$.metadata.vibetermNextTurn.inputID')`, inputID),
    ))
    .limit(1)
    .get()
    .pipe(Effect.orDie)
  return row ? applied(row.data) : undefined
})

/** The applied receipt a part carries, when it is one. */
export function applied(part: object) {
  const metadata = "metadata" in part ? part.metadata : undefined
  return Option.getOrUndefined(decodeApplied(isRecord(metadata) ? metadata.vibetermNextTurn : undefined))
}

export function ownsPart(part: { readonly type: string; readonly metadata?: unknown } | undefined) {
  return part !== undefined && isRecord(part.metadata) && Object.hasOwn(part.metadata, "vibetermNextTurn")
}

export function stripWireStamp(part: SessionV1.Part): SessionV1.Part {
  if (!("metadata" in part) || !part.metadata || !ownsPart(part)) return part
  const { vibetermNextTurn: _, ...metadata } = part.metadata
  return { ...part, metadata }
}

export * as NextTurn from "./next-turn"
