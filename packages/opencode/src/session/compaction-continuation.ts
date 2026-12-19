import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { Effect } from "effect"
import { isRecord } from "@/util/record"
import { Agent } from "@/agent/agent"
import { Plugin } from "@/plugin"
import { Provider } from "@/provider/provider"
import { LiveEvents } from "./live-events"
import { MachineProvenance } from "./machine-provenance"
import { MessageV2 } from "./message-v2"
import { SessionPause } from "./pause"
import { compareMessageTime, isMachineInput, sameProfile, type Profile } from "./prompt-profile"
import { MessageID, PartID, type SessionID } from "./schema"
import { Session } from "./session"
import { ApprovedActionReceiptPart } from "./approved-action-receipt"
import { SessionAbort } from "./abort"

type UserMessage = SessionV1.WithParts & { readonly info: SessionV1.User }

export function isQueuedInput(msg: SessionV1.WithParts): msg is UserMessage {
  return isRequeueable(msg) && msg.parts.some((part) =>
    part.type === "file" || (part.type === "text" && !part.ignored && !part.synthetic),
  )
}

function isRequeueable(msg: SessionV1.WithParts): msg is UserMessage {
  return msg.info.role === "user" && !MessageV2.isNotice(msg) && !continuationPart(msg) && !msg.parts.some((part) =>
    part.type === "compaction" || part.type === "subtask" || ApprovedActionReceiptPart.ownsPart(part),
  )
}

export function isExplicitInput(msg: SessionV1.WithParts): msg is UserMessage {
  return isQueuedInput(msg) && !isMachineInput(msg)
}

export function continuationPart(msg: SessionV1.WithParts) {
  return msg.parts.find((part): part is SessionV1.TextPart =>
    part.type === "text" && part.synthetic === true && part.metadata?.compaction_continue === true,
  )
}

export function recoveredHistory(messages: SessionV1.WithParts[]) {
  const recovered = new Set(messages.flatMap((msg) => {
    const id = continuationPart(msg)?.metadata?.compaction_recovered
    return typeof id === "string" ? [id] : []
  }))
  if (recovered.size === 0) return messages
  const markers = new Set(messages.flatMap((msg) => recovered.has(msg.info.id) && msg.info.role === "user" &&
    msg.parts.some((part) => part.type === "compaction") ? [msg.info.id] : []))
  return messages.filter(({ info }) => !markers.has(info.id) &&
    !(info.role === "assistant" && info.summary && info.error && markers.has(info.parentID)))
}

export function canceledBoundary(messages: SessionV1.WithParts[]) {
  const { assistant: last, tasks } = MessageV2.latest(messages)
  const pending = tasks.findLast((task) => task.type === "compaction")
  const current = pending && messages.find((msg) => msg.info.id === pending.messageID)
  const stamped = current?.parts.find((part): part is SessionV1.TextPart =>
    part.type === "text" && part.ignored === true && part.synthetic === true && part.metadata?.compaction_canceled !== undefined,
  )?.metadata?.compaction_canceled
  const aborted = last?.error?.name === "MessageAbortedError" && last.error.data.cause === "cancel"
  const marker = stamped !== undefined ? current : last && aborted
    ? last.summary
      ? messages.find((msg) => msg.info.id === last.parentID)
      : messages.findLast((msg) => msg.info.role === "user" && compareMessageTime(msg.info, last) > 0 &&
          msg.info.time.created <= (last.time.completed ?? last.time.created) &&
          msg.parts.some((part) => part.type === "compaction"))
    : undefined
  if (!marker || marker.info.role !== "user") return
  const part = MessageV2.ownedCompactionPart(marker.parts) ?? marker.parts.find((item) => item.type === "compaction")
  if (!part) return
  if (stamped === undefined && last && !last.summary && part.continuation_message_id && part.continuation_message_id !== last.parentID) return
  const step = last?.summary
    ? MessageV2.latest(messages.filter((msg) => compareMessageTime(msg.info, marker.info) < 0)).assistant
    : last
  const owner = messages.find((msg) => msg.info.id === (part.continuation_message_id ?? step?.parentID))
  const resume = part.auto || stamped === "resume" || (stamped === undefined && !last?.summary)
  return { marker: marker.info, owner: owner?.info.role === "user" ? owner.info : undefined, after: step ?? marker.info, resume }
}

type Boundary =
  | { readonly kind: "canceled"; readonly after: SessionV1.Info }
  | {
      readonly kind: "summarized"
      readonly after: MessageID
      readonly queued: readonly SessionV1.WithParts[]
      readonly profileDeferred?: ReadonlySet<MessageID>
      readonly resume: boolean
      readonly waitForExplicit?: boolean
      readonly replay?: UserMessage
      readonly overflow?: boolean
      readonly tailStart?: { readonly part: SessionV1.CompactionPart; readonly id: MessageID }
    }

type Input = {
  readonly sessionID: SessionID
  readonly parent: SessionV1.User
  readonly source: SessionV1.User
  readonly origin?: SessionV1.PromptOrigin
  /** What the interrupted turn asked for beyond its profile; it goes with the continuation while that profile does. */
  readonly promptOptions?: SessionV1.User["promptOptions"]
  readonly claim?: (messages: SessionV1.WithParts[], commit: boolean) => SessionV1.WithParts[]
  readonly onContinuation?: (part: SessionV1.TextPart) => void
  readonly onCommit?: () => void
  readonly boundary: Boundary
}

const promptsAfter = Effect.fnUntraced(function* (sessionID: SessionID, after: MessageID) {
  const queued: SessionV1.WithParts[] = []
  let cursor: string | undefined = after
  while (cursor) {
    const page: { items: SessionV1.WithParts[]; cursor?: string } = yield* MessageV2.page({
      sessionID, after: cursor, limit: 50, includeDiffBodies: true,
    }).pipe(Effect.orDie)
    queued.push(...page.items.filter(isRequeueable))
    cursor = page.cursor
  }
  return queued
})

export const settleContinuation = Effect.fnUntraced(function* (input: Input) {
  const database = yield* Database.Service
  const session = yield* Session.Service
  const live = yield* LiveEvents.Service
  const pauses = yield* SessionPause.Service
  const plugin = yield* Plugin.Service
  const provider = yield* Provider.Service
  const { sessionID, boundary } = input

  // Admission and publication take this same fence. Read the late queue (not the full transcript) and commit the
  // continuation, copies, and removals together so neither pause nor cancel can see a half-replayed boundary.
  const write = (enabled?: boolean) => live.guard(sessionID, Effect.gen(function* () {
    const after = boundary.kind === "canceled" ? boundary.after.id : boundary.after
    const late = yield* promptsAfter(sessionID, after)
    const initial = boundary.kind === "summarized"
      ? yield* Effect.forEach(boundary.queued, ({ info }) =>
          MessageV2.get({ sessionID, messageID: info.id }).pipe(Effect.catchTag("NotFoundError", () => Effect.void)),
        )
      : []
    const pending = [...new Map([...initial.filter((msg) => msg !== undefined), ...late].map((msg) => [msg.info.id, msg])).values()]
      .sort((left, right) => compareMessageTime(left.info, right.info))
    const queue = (input.claim?.(pending, false) ?? pending).filter(isRequeueable)
    const explicit = queue.find(isExplicitInput)
    if (boundary.kind === "canceled" && !explicit) return "idle" as const
    const aborted = (yield* SessionAbort.Current)?.metadata?.cause === "cancel"
    const replacement = explicit && (boundary.kind === "canceled" || !sameProfile(explicit.info, input.source))
      ? explicit.info : undefined
    const profile = replacement ?? input.source
    const resumed = boundary.kind === "summarized" && boundary.resume
    const replay = boundary.kind === "summarized" && boundary.resume ? boundary.replay : undefined
    const waiting = boundary.kind === "summarized" && (boundary.waitForExplicit === true || aborted)
    const natural = boundary.kind === "summarized" && resumed && !replay &&
      (!explicit || boundary.profileDeferred?.has(explicit.info.id))
    if (boundary.kind === "summarized" && !waiting && ((resumed && replacement) || natural) && enabled === undefined) {
      return { restore: profile } as const
    }
    const carry = boundary.kind === "canceled" || (resumed && (waiting || replacement || (natural && enabled)))
    const requeue = boundary.kind === "summarized" && !boundary.resume && boundary.queued.length === 0 ? [] : queue
    const tailStart = boundary.kind === "summarized" ? boundary.tailStart : undefined
    if (!carry && !replay && !requeue.length && !tailStart) {
      input.onCommit?.()
      return "idle" as const
    }
    input.claim?.(queue, true)

    yield* DatabaseTransaction.batch(database.db, Effect.gen(function* () {
      yield* session.requireExecutionHome(sessionID)
      const committed = input.onCommit
      if (committed) yield* DatabaseTransaction.afterCommit(Effect.sync(committed))
      if (tailStart) yield* session.updatePart({ ...tailStart.part, tail_start_id: tailStart.id })
      const copies = new Map<string, MessageID>()
      let continuation: SessionV1.TextPart | undefined
      if (replay) yield* copyPrompt(replay, replacement, true)
      for (const msg of requeue) {
        if (carry && msg.info.id === explicit?.info.id) continuation = yield* writeContinuation(input, profile, waiting)
        const movedID = yield* copyPrompt(msg)
        copies.set(msg.info.id, movedID)
        yield* session.removeMessage({ sessionID, messageID: msg.info.id })
      }
      if (carry && !explicit) continuation = yield* writeContinuation(input, profile, waiting)
      if (continuation) {
        const tail = requeue.findLast((msg) => isExplicitInput(msg) && !sameProfile(msg.info, profile))
        const end = tail && copies.get(tail.info.id)
        const part = end
          ? yield* session.updatePart({ ...continuation, metadata: { ...continuation.metadata, compaction_queue_end: end } })
          : continuation
        const notify = input.onContinuation
        if (notify) yield* DatabaseTransaction.afterCommit(Effect.sync(() => notify(part)))
      }
      const pause = copies.size ? yield* pauses.get(sessionID) : undefined
      if (pause?.held?.some((item) => copies.has(item.messageID))) {
        yield* pauses.write(sessionID, {
          ...pause,
          held: pause.held.map((item) => ({ ...item, messageID: copies.get(item.messageID) ?? item.messageID })),
        })
      }
    })).pipe(Effect.catchTag("SqlError", Effect.die), Effect.uninterruptible)
    return "written" as const
  }))
  const prepared = yield* write()
  if (typeof prepared === "string") return prepared === "written"
  const model = yield* provider.getModel(prepared.restore.model.providerID, prepared.restore.model.modelID).pipe(
    Effect.catchIf(Provider.ModelNotFoundError.isInstance, () => Effect.void),
  )
  if (!model) return (yield* write(false)) === "written"
  const info = yield* provider.getProvider(model.providerID)
  const output = yield* plugin.trigger("experimental.compaction.autocontinue", {
    sessionID, model, agent: prepared.restore.agent,
    message: { ...input.source, ...prepared.restore },
    provider: { source: info.source, info, options: info.options },
    overflow: boundary.kind === "summarized" && boundary.overflow === true,
  }, { enabled: true })
  return (yield* write(output.enabled)) === "written"
})

const copyPrompt = Effect.fnUntraced(function* (msg: UserMessage, profile?: Profile, stripMedia = false) {
  const session = yield* Session.Service
  const id = MessageID.ascending()
  yield* session.updateMessage({
    ...msg.info,
    ...(profile && { agent: profile.agent, model: profile.model }),
    id,
    vibeterm: MachineProvenance.copy(msg.info, id),
    promptOrigin: MessageV2.storedPromptOrigin(msg.info),
    time: { ...msg.info.time, created: Date.now() },
  })
  const parts = msg.parts.filter((part) => part.type !== "compaction").map((part) => ({ part, id: PartID.ascending() }))
  const ids = new Map<string, PartID>(parts.map((item) => [item.part.id, item.id]))
  for (const item of parts) {
    const part = item.part
    const replay = stripMedia && part.type === "file" && MessageV2.isMedia(part.mime)
      ? { type: "text" as const, text: `[Attached ${part.mime}: ${part.filename ?? "file"}]` }
      : rebindReceipt(part, ids)
    yield* session.updatePart({ ...replay, id: item.id, messageID: id, sessionID: msg.info.sessionID })
  }
  return id
})

function rebindReceipt(part: SessionV1.Part, ids: ReadonlyMap<string, PartID>): SessionV1.Part {
  const receipt = part.type === "text" ? part.metadata?.vibetermInboxReceipt : undefined
  if (part.type !== "text" || !isRecord(receipt) || !Array.isArray(receipt.partIds)) return part
  return { ...part, metadata: { ...part.metadata, vibetermInboxReceipt: {
    ...receipt,
    partIds: receipt.partIds.map((id: unknown) => typeof id === "string" ? ids.get(id) ?? id : id),
  } } }
}

const writeContinuation = Effect.fnUntraced(function* (input: Input, profile: Profile, waiting: boolean) {
  const session = yield* Session.Service
  const now = Date.now()
  const { sessionID, parent, boundary } = input
  const message = yield* session.createMessage({
    id: MessageID.ascending(), role: "user", sessionID, time: { created: now },
    agent: profile.agent, model: profile.model, promptOrigin: input.origin,
    ...(input.promptOptions !== undefined && sameProfile(profile, input.source) && { promptOptions: input.promptOptions }),
  })
  const overflow = boundary.kind === "summarized" && boundary.overflow
    ? "The previous request exceeded the provider's size limit due to large media attachments. The conversation was compacted and media files were removed from context. If the user was asking about attached images or files, explain that the attachments were too large to process and suggest they try again with smaller or fewer files.\n\n"
    : ""
  return yield* session.updatePart({
    id: PartID.ascending(), messageID: message.id, sessionID, type: "text", synthetic: true,
    metadata: {
      compaction_continue: true,
      ...(boundary.kind === "canceled" && { compaction_recovered: parent.id }),
      ...(waiting && { compaction_wait_for_prompt: true }),
    },
    text: overflow + "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.",
    time: { start: now, end: now },
  })
})
