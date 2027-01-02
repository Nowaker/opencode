import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { EventV2 } from "@opencode-ai/core/event"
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
  /**
   * Prompts from before the linked input that a final recovery pause must tell apart from the ones stored since. Stored order
   * would not do for a row dated by a clock that was set back, should a program write one straight into the database. Named are
   * those whose replies were all errors at admission (a cancel included), and those with no reply of their own. Neither is ever
   * the run's result. One with no reply that a finished turn
   * read gets no relaunch answer either; one no finished turn read (also in `unreadInputs`) does, since its sender may still wait. Names
   * only what no earlier receipt of the journal names the same way; the newest naming counts.
   */
  earlierInputs: Schema.optional(Schema.Array(MessageID)),
  /** The ones of `earlierInputs` that no finished turn read. Vibeterm's message-id repair protects the ids in `earlierInputs`. */
  unreadInputs: Schema.optional(Schema.Array(MessageID)),
  /** This machine's clock when the linked input was admitted. */
  admittedAt: Schema.optional(Schema.Finite),
  recovery: Schema.optional(Schema.Literals(["never-dispatched", "outcome-unknown", "source-changed"])),
  fence: ExactOwnerFence,
  state: Schema.Literals(["pending", "claimed", "settled"]),
})
export type Receipt = typeof Receipt.Type
const Journal = Schema.Struct({ sessionID: SessionID, receipts: Schema.Array(Receipt) })
const decode = Schema.decodeUnknownOption(Journal)

/** The journal's earlier inputs, each with whether its sender may still wait for it (`unreadInputs`); the newest naming counts. */
export function earlierInputs(journal: readonly Receipt[]) {
  const named = new Map<string, boolean>()
  for (const { earlierInputs, unreadInputs } of journal)
    for (const messageID of earlierInputs ?? []) named.set(messageID, unreadInputs?.includes(messageID) === true)
  return named
}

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
  const messages = deps.sessions.messages({ sessionID: input.sessionID })
  const claim = (read: { readonly sequence: number; readonly history: readonly SessionV1.WithParts[] | undefined } | undefined) => writeExactOwner(db, input.sessionID, input.fence, (currentDeadline) =>
    Effect.gen(function* () {
      const session = yield* deps.sessions.requireExecutionHome(input.sessionID)
      const journal = receipts(session)
      if (!journal) return refused("unverified")
      const prior = journal.find((entry) => entry.operationID === input.operationID)
      if (prior) return prior.fingerprint === bound ? accepted(prior) : refused("conflict")
      if (MessageHistoryState.sourceHold(session)) return refused("unverified")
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

      // A precaution. Behind rows dated ahead of this machine's clock the linked turn and the prompts it is sent keep their
      // order (MessageV2.arrivalTime), and Vibeterm puts the prompts and notes it writes straight into the database behind the
      // newest row too. Only a prompt from a program that dates it by the clock would sort before the linked input and never be
      // answered.
      const admittedAt = Date.now()
      const history = !read ? yield* messages
        : read.sequence === (yield* EventV2.latestSequence(db, input.sessionID)) ? read.history : undefined
      if (!history) return "changed" as const
      if (history.some(({ info }) => info.time.created > admittedAt)) return refused("unsafe")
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
      // An earlier input competes while its turn is still open (MessageV2.endedInputs); one a cancel or an error ended does
      // not. One with no reply of its own does not compete when it was stored before the refused prompt: the refused request
      // held it, since a turn's request leaves out only input stored after its newest prompt, and the linked step reads it
      // again. A refused step under a loop task could leave an older prompt out, since a compaction or subtask request stays
      // in whatever the cutoff, but such a park carries no evidence: resolveResubmittedText fails for any part that is not
      // text, so it is never resubmitted. The loop's own waiting work (a compaction request, a subtask command, a continuation) always competes.
      const ended = MessageV2.endedInputs(history)
      const replied = new Set(history.flatMap(({ info }) => info.role === "assistant" ? [info.parentID] : []))
      const earlier = history.filter((entry) => entry.info.role === "user" && entry.info.id !== retry.id &&
          entry.info.id !== sourceID && entry.info.resubmittedFrom !== sourceID && !MessageV2.isNotice(entry))
      const competes = ({ info, parts }: SessionV1.WithParts) => {
        if (ended.has(info.id)) return false
        if (replied.has(info.id) || MessageV2.isAfter(info, retry)) return true
        return parts.some((part) => part.type === "compaction" || part.type === "subtask" ||
          (part.type === "text" && !!part.metadata?.compaction_continue))
      }
      if (earlier.some(competes)) return refused("competing-input")
      // A turn that finished read every input stored before the prompt it answered, and a summary what came before its
      // request, so the newest such prompt decides for all. One pass over the history: this runs under the write lock.
      const byID = new Map(history.map(({ info }) => [info.id, info]))
      const replies = new Map<string, SessionV1.Assistant[]>()
      let newestRead: SessionV1.Info | undefined
      for (const msg of history) {
        const info = msg.info
        if (info.role !== "assistant") continue
        replies.set(info.parentID, [...(replies.get(info.parentID) ?? []), info])
        const read = info.finish && !info.error && info.parentID !== retry.id && (info.summary || !MessageV2.hasOutstandingTurn(msg))
          ? byID.get(info.parentID) : undefined
        if (read && MessageV2.isAfter(read, newestRead)) newestRead = read
      }
      const named = earlierInputs(journal)
      const earlierNamed = earlier.flatMap(({ info, parts }) => {
        if (info.role !== "user" || info.noReply || parts.some((part) => part.type === "compaction" || part.type === "subtask")) return []
        const own = replies.get(info.id) ?? []
        if (own.length > 0 && !own.every((reply) => !!reply.error)) return []
        const unread = own.length === 0 && !(newestRead && MessageV2.isAfter(newestRead, info))
        return named.get(info.id) === unread ? [] : [{ messageID: info.id, unread }]
      })
      const unreadInputs = earlierNamed.flatMap(({ messageID, unread }) => unread ? [messageID] : [])
      const text = yield* resolveResubmittedText({ sessionID: input.sessionID, messageID: sourceID }).pipe(Effect.option)
      if (Option.isNone(text) || evidence.sourceDigest !== sourceDigest(text.value)) return refused("unsafe")
      const existing = yield* db.select({ id: MessageTable.id }).from(MessageTable).where(eq(MessageTable.id, input.messageID)).get()
      if (existing || history.some(({ info }) => info.id >= input.messageID) ||
          journal.some((entry) => entry.messageID === input.messageID)) return refused("conflict")
      if (!currentDeadline()) return refused("expired")
      const current = yield* deps.pauses.get(input.sessionID)
      if (!current || !deps.waiter.current(current) || JSON.stringify(current) !== JSON.stringify(pause)) return refused("stale")
      const time = { created: history.reduce((at, { info }) => Math.max(at, info.time.created + 1), admittedAt) }
      const receipt: Receipt = { operationID: input.operationID, fingerprint: bound, messageID: input.messageID,
        retryUserID: retry.id, sourceID, selection: input.selection, sourceDigest: evidence.sourceDigest,
        constraintsDigest: originalConstraints, waiterID: deps.waiter.id, waiterOwner: current.waiter,
        refusedAssistantID: evidence.refusedAssistantID, ...(earlierNamed.length > 0 && { earlierInputs: earlierNamed.map(({ messageID }) => messageID) }),
        ...(unreadInputs.length > 0 && { unreadInputs }), admittedAt,
        fence: input.fence, state: "pending" }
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
  // The history of a long child is read before the write lock is taken. The sequence moves on any session, message or part
  // write, so an unchanged one under the lock proves it current. A child that is written to all the time has it read there.
  // Rows Vibeterm writes straight into the database don't move it. One missed here is as if it were written right after the
  // admission, which it can be at any time; the pause, the receipts, the source's text and the new ID are read under the lock.
  for (let attempt = 1; ; attempt++) {
    const sequence = yield* EventV2.latestSequence(db, input.sessionID)
    const result = yield* claim(attempt < 3 ? { sequence, history: Option.getOrUndefined(yield* messages.pipe(Effect.option)) } : undefined)
    if (result.kind === "wrong-home") {
      const session = Option.getOrUndefined(yield* deps.sessions.get(input.sessionID).pipe(Effect.option))
      if (session && MessageHistoryState.sourceHold(session)) return refused("unverified")
    }
    if (result.kind !== "claimed") return refused(result.kind)
    if (result.value !== "changed") return result.value
  }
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
    if (MessageHistoryState.sourceHold(session)) return false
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
