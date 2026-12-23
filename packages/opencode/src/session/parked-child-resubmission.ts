import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { MessageTable } from "@opencode-ai/core/session/sql"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { createHash } from "node:crypto"
import { eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { OwnerQuiescence } from "@/owner/quiescence"
import type { Agent } from "@/agent/agent"
import { Permission } from "@/permission"
import { MessageID, PartID, SessionID } from "./schema"
import { ExactOwnerFence, writeExactOwner } from "./exact-owner-fence"
import { MessageHistoryState } from "./message-history-state"
import { MessageV2 } from "./message-v2"
import { SessionPause } from "./pause"
import { resolveResubmittedText, type ResubmittedText } from "./resubmitted-text"
import { Session } from "./session"

export const ParkedChildResubmissionBody = Schema.Struct({
  expectedPauseAt: SessionPause.Info.fields.at,
  expectedPauseSource: SessionPause.Info.fields.source,
  retryUserID: MessageID,
  refusedAssistantID: MessageID,
  operationID: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  messageID: MessageID,
  selection: Schema.Struct({
    agent: Schema.NonEmptyString,
    model: Schema.Struct({ providerID: ProviderV2.ID, modelID: ModelV2.ID, variant: Schema.optional(Schema.String) }),
  }),
  fence: ExactOwnerFence,
})

export type ParkedChildResubmissionInput = typeof ParkedChildResubmissionBody.Type & { readonly sessionID: SessionID }
export type ParkedChildResubmissionResult =
  | { readonly kind: "accepted"; readonly messageID: MessageID; readonly dispatch: "pending" | "claimed" }
  | { readonly kind: "refused"; readonly code: "stale" | "unsafe" | "competing-input" | "unsupported-route" | "conflict" | "wrong-home" | "expired" | "unverified" | "source-changed" }

const Receipt = Schema.Struct({
  operationID: Schema.String,
  fingerprint: Schema.String,
  messageID: MessageID,
  retryUserID: MessageID,
  sourceID: MessageID,
  selection: ParkedChildResubmissionBody.fields.selection,
  sourceDigest: Schema.String,
  constraintsDigest: Schema.String,
  waiterID: Schema.String,
  waiterOwner: Schema.optional(SessionPause.Info.fields.waiter),
  refusedAssistantID: Schema.optional(MessageID),
  /** This machine's clock when the linked input was admitted; the input itself may be stamped later, after its history. */
  admittedAt: Schema.optional(Schema.Finite),
  recovery: Schema.optional(Schema.Literals(["never-dispatched", "outcome-unknown", "source-changed"])),
  fence: ExactOwnerFence,
  state: Schema.Literals(["pending", "claimed", "settled"]),
})
export type Receipt = typeof Receipt.Type
const Journal = Schema.Struct({ sessionID: SessionID, receipts: Schema.Array(Receipt) })
const decode = Schema.decodeUnknownOption(Journal)

export function receipts(session: Session.Info): readonly Receipt[] | undefined {
  const raw = session.metadata?.parkedChildResubmissions
  if (raw === undefined) return []
  const journal = Option.getOrUndefined(decode(raw))
  if (!journal) return undefined
  // An older OpenCode's fork copied its source's journal; none of those receipts belong to this session.
  if (journal.sessionID !== session.id) return []
  if (new Set(journal.receipts.map(({ operationID }) => operationID)).size !== journal.receipts.length ||
      new Set(journal.receipts.map(({ messageID }) => messageID)).size !== journal.receipts.length) return undefined
  return journal.receipts
}

const accepted = (receipt: Receipt): ParkedChildResubmissionResult => receipt.recovery === "source-changed" ? refused("source-changed") : ({
  kind: "accepted", messageID: receipt.messageID,
  dispatch: receipt.state === "pending" || receipt.recovery === "never-dispatched" ? "pending" : "claimed",
})
export function refused(code: Extract<ParkedChildResubmissionResult, { readonly kind: "refused" }>["code"]): ParkedChildResubmissionResult {
  return { kind: "refused", code }
}

function fingerprint(input: ParkedChildResubmissionInput) {
  const source = input.expectedPauseSource
  return JSON.stringify([
    input.sessionID, input.expectedPauseAt, source.kind, source.sessionID, source.sessionTitle, source.machine, source.tool,
    source.client, input.retryUserID, input.refusedAssistantID, input.messageID, input.selection.agent,
    input.selection.model.providerID, input.selection.model.modelID, input.selection.model.variant,
    input.fence.machineId, input.fence.authority.kind, input.fence.authority.epoch,
    input.fence.authority.kind === "transfer" ? input.fence.authority.jobId : null,
  ])
}

export const sourceDigest = (parts: readonly ResubmittedText[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")

function constraints({ tools, system, format, promptOptions }: SessionV1.User) {
  return { tools, system, format, priority: promptOptions?.priority, autoSwitch: promptOptions?.autoSwitch, autoReturn: promptOptions?.autoReturn }
}

const constraintsDigest = (user: SessionV1.User) => createHash("sha256").update(JSON.stringify(constraints(user))).digest("hex")
const decodeFormat = Schema.decodeUnknownOption(SessionV1.Format)
const decodeOptions = Schema.decodeUnknownOption(SessionV1.PromptOptions, { onExcessProperty: "error" })

function linkedOptions(original: SessionV1.User, selection: ParkedChildResubmissionInput["selection"]) {
  if (original.promptOptions === undefined) return undefined
  const options = Option.getOrUndefined(decodeOptions(original.promptOptions))
  if (!options || options.autoSwitch === "on" || options.autoReturn === "on") return "unsupported" as const
  const { agent, model, variant, ...policy } = options
  return {
    ...policy,
    ...(agent !== undefined && { agent: selection.agent }),
    ...(model !== undefined && { model: { providerID: selection.model.providerID, modelID: selection.model.modelID } }),
    ...(variant !== undefined && selection.model.variant !== undefined && { variant: selection.model.variant }),
  }
}

type Waiter = {
  readonly id: string
  readonly current: (pause: SessionPause.Info) => boolean
  readonly wake: Effect.Effect<void>
}

export const admit = Effect.fnUntraced(function* (input: ParkedChildResubmissionInput, deps: {
  readonly sessions: Session.Interface
  readonly pauses: SessionPause.Interface
  readonly waiter: Waiter | undefined
  readonly supportedAgent: Effect.Effect<Agent.Info | undefined>
}) {
  const database = yield* Database.Service
  const { db } = database
  const bound = fingerprint(input)
  const agent = yield* deps.supportedAgent
  const result = yield* writeExactOwner(db, input.sessionID, input.fence, (currentDeadline) =>
    Effect.gen(function* () {
      const session = yield* deps.sessions.requireExecutionHome(input.sessionID)
      const journal = receipts(session)
      if (!journal) return refused("unverified")
      const prior = journal.find((entry) => entry.operationID === input.operationID)
      if (prior) return prior.fingerprint === bound ? accepted(prior) : refused("conflict")
      if (!agent) return refused("unsupported-route")
      if (!session.parentID || session.revert || Option.isNone(yield* MessageHistoryState.assertWritable(session).pipe(Effect.option)))
        return refused("unsafe")
      const pause = yield* deps.pauses.get(input.sessionID)
      const evidence = pause?.error?.resubmissionEvidence
      if (!pause || pause.at !== input.expectedPauseAt || pause.root !== undefined || !deps.waiter?.current(pause) ||
          (["kind", "sessionID", "sessionTitle", "machine", "tool", "client"] as const)
            .some((field) => pause.source[field] !== input.expectedPauseSource[field]))
        return refused("stale")
      if (!evidence || evidence.retryUserID !== input.retryUserID || evidence.refusedAssistantID !== input.refusedAssistantID)
        return refused("unsafe")
      if (pause.held?.length || journal.some((entry) => entry.state !== "settled" && entry.messageID !== input.retryUserID))
        return refused("competing-input")
      if (!pause.error?.model || (evidence.kind !== "source-changed" && pause.error.model.providerID === input.selection.model.providerID &&
          pause.error.model.modelID === input.selection.model.modelID)) return refused("unsupported-route")

      const history = yield* deps.sessions.messages({ sessionID: input.sessionID })
      const retry = history.find(({ info }) => info.id === input.retryUserID)?.info
      if (retry?.role !== "user" ||
          history.some(({ info, parts }) => info.id === input.refusedAssistantID ||
            (info.role === "assistant" && info.parentID === retry.id) ||
            parts.some((part) => part.type === "tool" && (part.state.status === "pending" || part.state.status === "running"))))
        return refused("unsafe")
      const sourceID = retry.resubmittedFrom ?? retry.id
      const original = history.find(({ info }) => info.id === sourceID)?.info
      if (original?.role !== "user") return refused("unsafe")
      if (input.selection.agent !== original.agent || input.selection.agent !== retry.agent) return refused("unsupported-route")
      const originalConstraints = constraintsDigest(original)
      if (retry.id !== sourceID && originalConstraints !== constraintsDigest(retry)) return refused("unsafe")
      const format = Option.getOrUndefined(decodeFormat(original.format))
      const promptOptions = linkedOptions(original, input.selection)
      if (promptOptions === "unsupported") return refused("unsupported-route")
      if (original.format !== undefined && !format) return refused("unsafe")
      if (format?.type === "json_schema" && (original.tools?.StructuredOutput === false ||
          Permission.disabled(["StructuredOutput"], Permission.merge(agent.permission, session.permission ?? [])).has("StructuredOutput")))
        return refused("unsafe")
      // A prompt is answered once a step of it ended its turn by the loop's rule: a stop, a rejection, a cancel or a structured
      // answer, not a step that still asked for more.
      const answered = new Set(history.flatMap((msg) => msg.info.role === "assistant" && !!msg.info.finish && !msg.info.error &&
        !MessageV2.hasOutstandingTurn(msg) ? [msg.info.parentID] : []))
      if (history.some((entry) => entry.info.role === "user" && entry.info.id !== retry.id &&
          entry.info.id !== sourceID && entry.info.resubmittedFrom !== sourceID &&
          !MessageV2.isNotice(entry) && !answered.has(entry.info.id))) return refused("competing-input")
      const text = yield* resolveResubmittedText({ sessionID: input.sessionID, messageID: sourceID }).pipe(Effect.option)
      if (Option.isNone(text) || evidence.sourceDigest !== sourceDigest(text.value)) return refused("unsafe")
      const existing = yield* db.select({ id: MessageTable.id }).from(MessageTable).where(eq(MessageTable.id, input.messageID)).get()
      if (existing || history.some(({ info }) => info.id >= input.messageID) ||
          journal.some((entry) => entry.messageID === input.messageID)) return refused("conflict")
      if (!currentDeadline()) return refused("expired")
      const current = yield* deps.pauses.get(input.sessionID)
      if (!current || !deps.waiter.current(current) || JSON.stringify(current) !== JSON.stringify(pause)) return refused("stale")
      const admittedAt = Date.now()
      const time = { created: history.reduce((at, { info }) => Math.max(at, info.time.created + 1), admittedAt) }
      const receipt: Receipt = { operationID: input.operationID, fingerprint: bound, messageID: input.messageID,
        retryUserID: retry.id, sourceID, selection: input.selection, sourceDigest: evidence.sourceDigest,
        constraintsDigest: originalConstraints, waiterID: deps.waiter.id, waiterOwner: current.waiter,
        refusedAssistantID: evidence.refusedAssistantID, admittedAt, fence: input.fence, state: "pending" }
      yield* deps.sessions.createMessage({ sessionID: session.id, id: input.messageID, role: "user", time,
        ...input.selection, tools: original.tools, system: original.system, format,
        ...(promptOptions !== undefined && { promptOptions }),
        resubmittedFrom: sourceID, promptOrigin: MessageV2.storedPromptOrigin(retry) })
      yield* write(deps.sessions, session, [
        ...journal.map((entry) => entry.messageID === retry.id ? { ...entry, state: "settled" as const } : entry), receipt,
      ])
      yield* deps.pauses.write(session.id, undefined)
      yield* DatabaseTransaction.afterCommit(deps.waiter.wake)
      return accepted(receipt)
    }),
  ).pipe(Effect.provideService(Database.Service, database))
  return result.kind === "claimed" ? result.value : refused(result.kind)
}, (work) => OwnerQuiescence.activity(work))

export function write(sessions: Session.Interface, session: Session.Info, updated: readonly Receipt[]) {
  return sessions.setMetadata({ sessionID: session.id, metadata: {
    ...session.metadata,
    parkedChildResubmissions: { sessionID: session.id, receipts: updated },
  } })
}

/**
 * Settles the claimed receipt of a step that has run. Unlike `transition` it has no deadline to miss: it fails only by
 * dying, so it never leaves the receipt claimed behind a turn that went on. False when the receipt is no longer this
 * run's claim; one already settled counts as settled.
 */
export const settle = Effect.fnUntraced(function* (input: {
  readonly sessions: Session.Interface
  readonly sessionID: SessionID
  readonly receipt: Receipt
  readonly current: () => boolean
}) {
  const { db } = yield* Database.Service
  return yield* DatabaseTransaction.boundedBatch(db, Effect.gen(function* () {
    const session = yield* input.sessions.get(input.sessionID).pipe(Effect.orDie)
    const journal = receipts(session)
    const current = journal?.find((entry) => entry.waiterID === input.receipt.waiterID && entry.messageID === input.receipt.messageID)
    if (!journal || current?.fingerprint !== input.receipt.fingerprint) return false
    if (current.state === "settled") return true
    if (current.state !== "claimed" || !input.current()) return false
    yield* write(input.sessions, session, journal.map((entry) => entry === current ? { ...entry, state: "settled" as const } : entry))
    return true
  })).pipe(Effect.catchTag("SqlError", Effect.die))
})

export const transition = Effect.fnUntraced(function* (input: {
  readonly sessions: Session.Interface
  readonly sessionID: SessionID
  readonly receipt: Receipt
  readonly to: "claimed" | "settled"
  readonly current: () => boolean
}) {
  const { db } = yield* Database.Service
  const result = yield* writeExactOwner(db, input.sessionID, { ...input.receipt.fence, deadlineMs: Date.now() + 10_000 }, (deadline) =>
    Effect.gen(function* () {
      const session = yield* input.sessions.requireExecutionHome(input.sessionID)
      if (!input.current() || !deadline() || session.revert ||
          Option.isNone(yield* MessageHistoryState.assertWritable(session).pipe(Effect.option))) return "blocked" as const
      if (input.to === "claimed" && SessionPause.read(session.metadata)) return "blocked" as const
      const journal = receipts(session)
      const current = journal?.find((entry) => entry.waiterID === input.receipt.waiterID && entry.messageID === input.receipt.messageID)
      if (!journal || current?.fingerprint !== input.receipt.fingerprint ||
          current.state !== (input.to === "claimed" ? "pending" : "claimed")) return "blocked" as const
      if (input.to === "claimed") {
        const user = Option.getOrUndefined(yield* MessageV2.get({ sessionID: session.id, messageID: current.messageID }).pipe(Effect.option))
        const original = Option.getOrUndefined(yield* MessageV2.get({ sessionID: session.id, messageID: current.sourceID }).pipe(Effect.option))
        const source = yield* resolveResubmittedText({ sessionID: session.id, messageID: current.sourceID }).pipe(Effect.option)
        if (user?.info.role !== "user" || user.parts.length || user.info.resubmittedFrom !== current.sourceID ||
            user.info.agent !== current.selection.agent || user.info.model.providerID !== current.selection.model.providerID ||
            user.info.model.modelID !== current.selection.model.modelID || user.info.model.variant !== current.selection.model.variant ||
            constraintsDigest(user.info) !== current.constraintsDigest) return "blocked" as const
        if (original?.info.role !== "user" || constraintsDigest(original.info) !== current.constraintsDigest ||
            JSON.stringify(user.info.promptOptions) !== JSON.stringify(linkedOptions(original.info, current.selection)) ||
            Option.isNone(source) || sourceDigest(source.value) !== current.sourceDigest) return "source-changed" as const
      }
      if (!input.current() || !deadline()) return "blocked" as const
      yield* write(input.sessions, session, journal.map((entry) => entry === current ? { ...entry, state: input.to } : entry))
      return input.to
    }),
  )
  return result.kind === "claimed" ? result.value : "blocked"
})

export class SourceChanged extends Schema.TaggedErrorClass<SourceChanged>()("ParkedChildSourceChanged", { messageID: MessageID }) {}

export const modelHistory = Effect.fnUntraced(function* (input: {
  readonly sessionID: SessionID
  readonly messages: readonly SessionV1.WithParts[]
  readonly handoff: Receipt | undefined
}) {
  const linked = new Map<MessageID, readonly ResubmittedText[]>()
  const paired = new Set(input.messages.flatMap(({ info }) => info.role === "assistant" ? [info.parentID] : []))
  const latest = MessageV2.latest([...input.messages]).user?.id
  const current = input.handoff
  for (const { info } of input.messages) {
    if (info.role !== "user" || !info.resubmittedFrom || linked.has(info.resubmittedFrom)) continue
    const source = resolveResubmittedText({ sessionID: input.sessionID, messageID: info.resubmittedFrom })
    const text = current?.sourceID === info.resubmittedFrom
      ? yield* source.pipe(Effect.mapError(() => new SourceChanged({ messageID: current.messageID })))
      : yield* source
    if (current?.sourceID === info.resubmittedFrom && current.sourceDigest !== sourceDigest(text)) return yield* new SourceChanged({ messageID: current.messageID })
    linked.set(info.resubmittedFrom, text)
  }
  return input.messages.flatMap((entry): SessionV1.WithParts[] => {
    if (entry.info.role !== "user") return [entry]
    if (entry.info.id !== (current?.messageID ?? latest) && !paired.has(entry.info.id) &&
        (linked.has(entry.info.id) || entry.info.resubmittedFrom !== undefined)) return []
    const text = entry.info.resubmittedFrom && linked.get(entry.info.resubmittedFrom)
    if (!text) return [entry]
    return [{ ...entry, parts: text.map((part) => ({ ...part, id: PartID.ascending(), sessionID: input.sessionID, messageID: entry.info.id })) }]
  })
})

export * as ParkedChildResubmission from "./parked-child-resubmission"
