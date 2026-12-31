import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { MessageTable } from "@opencode-ai/core/session/sql"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { and, eq, gte, ne, sql } from "drizzle-orm"
import { Cause, Effect, Schema } from "effect"
import { Engine } from "@/owner/engine"
import { isRecord } from "@/util/record"
import { Agent } from "@/agent/agent"
import { Plugin } from "@/plugin"
import { Provider } from "@/provider/provider"
import { LiveEvents } from "./live-events"
import { MachineProvenance } from "./machine-provenance"
import { MessageV2 } from "./message-v2"
import { SessionPause } from "./pause"
import { compareMessageTime, isMachineInput, readsMidTurn, sameProfile, takerOf, type Profile, type QueueRule } from "./prompt-profile"
import { MessageID, PartID, type SessionID } from "./schema"
import { senderOf } from "./sender"
import { Session } from "./session"
import { ApprovedActionReceiptPart } from "./approved-action-receipt"
import { SessionAbort } from "./abort"

type UserMessage = SessionV1.WithParts & { readonly info: SessionV1.User }

export function isQueuedInput(msg: SessionV1.WithParts): msg is UserMessage {
  return isRequeueable(msg) && msg.parts.some((part) =>
    part.type === "file" || (part.type === "text" && !part.ignored && !part.synthetic),
  )
}

// An approved action's receipt names the message it is stored as, so a copy under another ID would not be found and the
// outcome would be delivered twice. It stays where it is: one that came in before the summary is part of it.
export function isRequeueable(msg: SessionV1.WithParts): msg is UserMessage {
  return msg.info.role === "user" && !MessageV2.isNotice(msg) && !continuationPart(msg) && !msg.parts.some((part) =>
    part.type === "compaction" || part.type === "subtask" || ApprovedActionReceiptPart.ownsPart(part),
  )
}

export function isExplicitInput(msg: SessionV1.WithParts): msg is UserMessage {
  return isQueuedInput(msg) && !isMachineInput(msg)
}

/** Also a person's words that Vibeterm delivered, whose profile was not their choice. */
export function isPersonsInput(msg: SessionV1.WithParts) {
  return isExplicitInput(msg) || (isQueuedInput(msg) && msg.parts.some((part) =>
    part.type === "text" && !part.ignored && !part.synthetic && senderOf(part).kind === "person",
  ))
}

export function continuationPart(msg: SessionV1.WithParts) {
  return msg.parts.find((part): part is SessionV1.TextPart =>
    part.type === "text" && part.synthetic === true && part.metadata?.compaction_continue === true,
  )
}

const LINKED = "compaction_linked"

/** A linked turn's continuation, stamped with that turn's route rather than the session row's. */
export function isLinkedContinuation(msg: SessionV1.WithParts) {
  return continuationPart(msg)?.metadata?.[LINKED] === true
}

export function recoveredHistory(messages: SessionV1.WithParts[]) {
  const recovered = new Set(messages.flatMap(recoveredBy))
  if (recovered.size === 0) return messages
  const markers = new Set(messages.flatMap((msg) => recovered.has(msg.info.id) && msg.info.role === "user" &&
    msg.parts.some((part) => part.type === "compaction") ? [msg.info.id] : []))
  return messages.filter(({ info }) => !markers.has(info.id) &&
    !(info.role === "assistant" && info.summary && (info.error || !info.finish) && markers.has(info.parentID)))
}

/** The canceled compactions a continuation has already settled. */
function recoveredBy(msg: SessionV1.WithParts): string[] {
  const ids: unknown = continuationPart(msg)?.metadata?.compaction_recovered
  return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : typeof ids === "string" ? [ids] : []
}

/**
 * Requests to go on with canceled work that no step has read, of a linked turn or of the session's own. One that waits is
 * still owed. Any other can say more than to go on, such as that a person ended the work.
 */
export function unreadContinuations(messages: SessionV1.WithParts[], linked: boolean) {
  const step = lastContinuationReader(messages)
  return messages.filter((msg) => recoveredBy(msg).length > 0 && !waitsForPrompt(msg) && isLinkedContinuation(msg) === linked &&
    (!step || MessageV2.isAfter(msg.info, step.info)))
}

/** Requests to go on that no step has read and that no cancel has put off yet, also those a killed engine left. */
export function pendingContinuations(messages: SessionV1.WithParts[]) {
  const step = lastContinuationReader(messages)
  return messages.flatMap((msg) => {
    const part = continuationPart(msg)
    return part && !waitsForPrompt(msg) && (!step || MessageV2.isAfter(msg.info, step.info)) ? [part] : []
  })
}

function lastContinuationReader(messages: SessionV1.WithParts[]) {
  return messages.findLast((msg) => msg.info.role === "assistant" && !msg.info.summary && !MessageV2.isRecord(msg, messages))
}

const WAITING = "compaction_wait_for_prompt"

export function waitsForPrompt(msg: SessionV1.WithParts) {
  return continuationPart(msg)?.metadata?.[WAITING] === true
}

const ENDED = "compaction_ended"

/** Keeps a continuation out of the history until a person's next prompt, or for good once they `ended` the turn. */
export function waitForPrompt(part: SessionV1.TextPart, ended: boolean): SessionV1.TextPart {
  return { ...part, metadata: { ...part.metadata, [WAITING]: true, ...(ended && { [ENDED]: true }) } }
}

export function canceledPart(input: {
  sessionID: SessionID
  messageID: MessageID
  resume: boolean
  /** A person ended the turn with it, so whatever it interrupted stays ended. */
  ended: boolean
}): SessionV1.TextPart {
  return {
    id: PartID.ascending(), messageID: input.messageID, sessionID: input.sessionID,
    type: "text", text: "", ignored: true, synthetic: true,
    metadata: { compaction_canceled: input.ended ? "end" : input.resume ? "resume" : "stop" },
  }
}

/** How a compaction was canceled. A run that began before a person's end was stored can have left another mark beside it. */
function canceledStamp(msg: SessionV1.WithParts) {
  const stamps = msg.parts.flatMap((part) =>
    part.type === "text" && part.ignored === true && part.synthetic === true && part.metadata?.compaction_canceled !== undefined
      ? [part.metadata.compaction_canceled] : [])
  return stamps.includes("end") ? "end" : stamps[0]
}

/**
 * The history with every step ended that a person's end of the compaction behind it ended too. The step gets its own mark
 * in a later write, which a new run can come before, and which a killed process or a locked database can lose for good.
 */
export function withEndedSteps(messages: SessionV1.WithParts[]) {
  const ended = new Set(messages.flatMap((request) => {
    if (request.info.role !== "user" || canceledStamp(request) !== "end") return []
    // A command stored before the compaction runs before it too, so its step is behind the request.
    const attempt = messages.filter(({ info }) => info.role === "assistant" && info.summary && info.parentID === request.info.id)
      .sort((left, right) => compareMessageTime(left.info, right.info)).at(-1)
    const until = (attempt ?? request).info
    const step = MessageV2.latest(messages.filter(({ info }) => compareMessageTime(info, until) < 0 &&
      !(info.role === "assistant" && info.summary && (info.error || !info.finish)))).assistant
    return step && !step.error && !step.ended ? [step.id] : []
  }))
  if (ended.size === 0) return messages
  return messages.map((msg) => msg.info.role === "assistant" && ended.has(msg.info.id)
    ? { ...msg, info: { ...msg.info, ended: "cancel" as const } } : msg)
}

/*
 * A compaction's request is open until what follows its summary is stored: the continuation and the queued prompts the
 * summary left out. The summary is finished in that same transaction, so an engine that dies before it leaves an unfinished
 * summary and a request that still waits. The mark tells another engine whether the one that made it may still be at it.
 */
export function openPart(input: { sessionID: SessionID; messageID: MessageID }): SessionV1.TextPart {
  return {
    id: PartID.ascending(), messageID: input.messageID, sessionID: input.sessionID,
    type: "text", text: "", ignored: true, synthetic: true, metadata: { compaction_open: Engine.self() },
  }
}

/**
 * The mark once its request is settled. The row stays: a copy of the session made while it was open keeps it, and session
 * sync, which never removes a row only the copy has, would refuse to move the session from then on.
 */
export function closedPart(mark: SessionV1.TextPart): SessionV1.TextPart {
  return { ...mark, metadata: { compaction_closed: true } }
}

/** The mark once its engine finished the compaction, and so goes on with the turn. */
function finishedPart(mark: SessionV1.TextPart): SessionV1.TextPart {
  return { ...mark, metadata: { compaction_closed: true, compaction_finished_by: Engine.self() } }
}

/** The mark once the run that finished the compaction ended and left its turn to whoever waits for it. */
export function leftPart(mark: SessionV1.TextPart): SessionV1.TextPart {
  return { ...mark, metadata: { compaction_closed: true, compaction_left: true } }
}

const isFinishedMark = Schema.is(Schema.Struct({ compaction_finished_by: Engine.Identity }))

/**
 * The engine that finished a request's compaction and goes on with the turn, by the parts of that request, or `left` once
 * its run ended. Undefined when nobody is to go on, as after a Stop, and for an engine from before the name.
 */
export function finishedBy(parts: readonly SessionV1.Part[]): Engine.Identity | "left" | undefined {
  for (const part of parts) {
    if (part.type !== "text") continue
    if (part.metadata?.compaction_left === true) return "left"
    if (isFinishedMark(part.metadata)) return part.metadata.compaction_finished_by
  }
}

const isOpenMark = Schema.is(Schema.Struct({ compaction_open: Engine.Identity }))

/** What keeps a compaction's request open, each with the engine that is making the compaction. */
export function openParts(msg: SessionV1.WithParts) {
  return msg.parts.flatMap((part) => part.type === "text" && isOpenMark(part.metadata)
    ? [{ part, engine: part.metadata.compaction_open }] : [])
}

type Debt = {
  /** The canceled compaction's request, or the continuation it had already written. */
  readonly info: SessionV1.User
  /** Whose work the compaction interrupted. */
  readonly owner?: SessionV1.User
  readonly resume: boolean
  /** A person ended the turn here. Nothing from before it comes back. */
  readonly ended: boolean
  /** The debt is stored, so it outlives the turns that answer machine input. */
  readonly stored: boolean
  /** A continuation that waits; the one that settles the debt replaces it. */
  readonly waits: boolean
  readonly recovered: readonly string[]
}

export type Owed = {
  /** Oldest first. One continuation settles them all. */
  readonly debts: readonly Debt[]
  /** The newest step, whichever input it answered. */
  readonly step?: SessionV1.Assistant
  /** The input that step answered: what came in after it is unread, also when the step began later. */
  readonly after: SessionV1.Info
  readonly resume: boolean
  /** A person ended the turn, and no step has run since. */
  readonly ended: boolean
  readonly owner: SessionV1.User
}

/*
 * The work interrupted by canceling a compaction, or several in a row. A person's next prompt brings its continuation
 * back; machine input that comes first is answered without it. A compaction that completes meanwhile settles these debts
 * with a continuation of its own, which waits for that prompt too. What a person ended, as with ESC, is not owed: its
 * request only has to stay out of the history.
 */
export function owedContinuation(messages: SessionV1.WithParts[]): Owed | undefined {
  const summary = MessageV2.newestSummary(messages)?.info
  const last = MessageV2.latest(messages).assistant
  const canceled = canceledBy(messages, last)
  const debts = messages.flatMap((msg): Debt[] => {
    const info = msg.info
    if (info.role !== "user" || (summary && compareMessageTime(info, summary) <= 0)) return []
    if (waitsForPrompt(msg)) {
      const ended = continuationPart(msg)?.metadata?.[ENDED] === true
      return [{ info, owner: info, resume: !ended, ended, stored: true, waits: true, recovered: recoveredBy(msg) }]
    }
    const stamp = canceledStamp(msg)
    if (stamp === undefined && canceled?.info.id !== info.id) return []
    const part = compactionRequest(msg)
    if (!part) return []
    const before = MessageV2.latest(messages.filter((item) => compareMessageTime(item.info, info) < 0)).assistant
    const worked = MessageV2.latest(messages.filter((item) => compareMessageTime(item.info, info) < 0 &&
      !(item.info.role === "assistant" && item.info.summary && (item.info.error || !item.info.finish)))).assistant
    const owner = messages.find((item) => item.info.id === (part.continuation_message_id ?? before?.parentID))?.info
    return [{
      info,
      owner: owner?.role === "user" ? owner : undefined,
      // Work a person rejected or ended does not come back, whatever asked for the compaction.
      resume: !worked?.ended && (part.auto || stamp === "resume" || (stamp === undefined && !last?.summary)),
      ended: stamp === "end",
      stored: stamp !== undefined,
      waits: false,
      recovered: [],
    }]
  }).sort((left, right) => compareMessageTime(left.info, right.info))
  const oldest = debts[0]
  if (!oldest) return
  const step = MessageV2.latest(messages.filter((msg) => !debts.some((debt) => isAttemptOf(debt.info, msg.info)))).assistant
  const newest = debts.at(-1) ?? oldest
  const interrupted = debts.slice(debts.findLastIndex((debt) => debt.ended) + 1).findLast((debt) => debt.resume)
  return {
    debts,
    step,
    after: step ? messages.find((msg) => msg.info.id === step.parentID)?.info ?? step : oldest.info,
    resume: interrupted !== undefined,
    ended: newest.ended && (!step || compareMessageTime(newest.info, step) > 0),
    owner: (interrupted ?? oldest).owner ?? (interrupted ?? oldest).info,
  }
}

// The compaction a cancel stopped before it could be stamped: the one whose attempt was aborted, or one requested
// while the aborted step still ran.
function canceledBy(messages: SessionV1.WithParts[], last: SessionV1.Assistant | undefined) {
  if (!last || !MessageV2.isCanceled(last)) return
  if (last.summary) return messages.find((msg) => msg.info.id === last.parentID)
  const request = messages.findLast((msg) => msg.info.role === "user" && compareMessageTime(msg.info, last) > 0 &&
    msg.info.time.created <= (last.time.completed ?? last.time.created) && compactionRequest(msg))
  const owner = request && compactionRequest(request)?.continuation_message_id
  return owner && owner !== last.parentID ? undefined : request
}

function compactionRequest(msg: SessionV1.WithParts) {
  return MessageV2.ownedCompactionPart(msg.parts) ??
    msg.parts.find((item): item is SessionV1.CompactionPart => item.type === "compaction")
}

/** The compactions still waiting to start after the last step: a cancel there finds no attempt to abort. */
export function pendingCompactions(messages: SessionV1.WithParts[], canceled: { readonly at: number; readonly endsTurn: boolean }) {
  const last = MessageV2.latest(messages).assistant
  // One requested while an aborted step still ran is found by that step (`canceledBy`), which does not say whether a
  // person ended the turn.
  const covered = !canceled.endsTurn && last && MessageV2.isCanceled(last) ? last.time.completed ?? last.time.created : -1
  return messages.filter((msg) => msg.info.role === "user" && (!last || compareMessageTime(msg.info, last) > 0) &&
    msg.info.time.created > covered && msg.info.time.created <= canceled.at &&
    compactionRequest(msg) !== undefined &&
    (canceled.endsTurn ? canceledStamp(msg) !== "end" : canceledStamp(msg) === undefined))
}

function isAttemptOf(request: SessionV1.User, info: SessionV1.Info) {
  return info.role === "assistant" && !!info.summary && (!!info.error || !info.finish) && info.parentID === request.id
}

/** The history without the debts: neither the canceled requests with their attempts nor continuations that wait. */
export function withoutOwed(messages: SessionV1.WithParts[], owed: Owed) {
  return messages.filter(({ info }) => !owed.debts.some((debt) => info.id === debt.info.id || isAttemptOf(debt.info, info)))
}

/** The history without the continuations of ended work. A summary's kept tail can still hold one, which no debt names. */
export function withoutEnded(messages: SessionV1.WithParts[]) {
  return messages.filter((msg) => continuationPart(msg)?.metadata?.[ENDED] !== true)
}

type Boundary =
  | {
      readonly kind: "canceled"
      readonly owed: Owed
      /** What a machine's turn in progress runs on. A person's prompt it does not read waits for its end. */
      readonly running?: Profile
    }
  | {
      readonly kind: "summarized"
      readonly summary: SessionV1.Assistant
      readonly notes: readonly SessionV1.TextPart[]
      readonly queued: readonly SessionV1.WithParts[]
      readonly resume: boolean
      /** A person ended the work before it. Only what came in since is to be answered. */
      readonly answersOnly?: boolean
      /** What the turn it cut into ran on. */
      readonly turn?: Profile
      /** The continuation waits for a person's prompt: always after a cancel, for a debt only while none is queued. */
      readonly waits?: "canceled" | "owed"
      readonly replay?: UserMessage
      /** Requests to go on that no step has read. The one written now takes their place. */
      readonly replaced: readonly SessionV1.WithParts[]
      /** The provider refused the request it cut into as too large. Media count for that, and are gone afterwards. */
      readonly tooLarge?: false | "media" | "tokens"
      readonly tailStart?: { readonly part: SessionV1.CompactionPart; readonly id: MessageID }
      /** A prompt that no step has answered stays in the kept part, so its answer is not a plugin's to decide. */
      readonly unanswered?: boolean
    }

type Asked = Pick<SessionV1.User, "promptOptions" | "format" | "system">

type Input = {
  readonly sessionID: SessionID
  readonly source: SessionV1.User
  readonly rule: QueueRule
  readonly origin?: SessionV1.PromptOrigin
  /** What the interrupted turn asked for beyond its profile; it goes with the continuation while that profile does. */
  readonly asked?: Asked
  readonly claim?: (messages: SessionV1.WithParts[], commit: boolean) => SessionV1.WithParts[]
  readonly onContinuation?: (part: SessionV1.TextPart) => void
  /** Told once the boundary is stored: the new ID of each input it stored again behind itself. */
  readonly onMoved?: (moves: ReadonlyMap<string, MessageID>) => void
  /** Told once the boundary is stored: the new ID of the prompt it asks again. */
  readonly onReplayed?: (from: MessageID, to: MessageID) => void
  readonly onCommit?: () => void
  /** Told once the boundary is stored: the mark that says this engine goes on with the turn, or none when another one does. */
  readonly onFinished?: (mark: SessionV1.TextPart | undefined) => void
  /** The continuation of a linked turn: it stays on that turn's route, and no prompt waiting behind it takes it over. */
  readonly linked?: boolean
  /** What keeps the compaction's request open; the commit closes it. */
  readonly open?: SessionV1.TextPart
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

/** Whether the request of this summary already has another one that finished, which only another engine can have stored. */
const summarizedElsewhere = Effect.fnUntraced(function* (summary: SessionV1.Assistant) {
  const { db } = yield* Database.Service
  const other = yield* db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(and(
      eq(MessageTable.session_id, summary.sessionID),
      // Every attempt is stored behind its request, so only what came since is read.
      gte(MessageTable.time_created, sql`(select time_created from message where id = ${summary.parentID})`),
      ne(MessageTable.id, summary.id),
      sql`json_extract(${MessageTable.data}, '$.parentID') = ${summary.parentID}`,
      sql`json_extract(${MessageTable.data}, '$.summary') = 1`,
      sql`json_extract(${MessageTable.data}, '$.finish') is not null`,
      sql`json_extract(${MessageTable.data}, '$.error') is null`,
    ))
    .limit(1)
    .get()
    .pipe(Effect.orDie)
  return other !== undefined
})

/**
 * Stores what follows a compaction. `idle`: nothing was to be stored. `superseded`: another engine compacted the session at
 * the same time and was first. Its summary counts and it goes on with the turn, so this one stores only that its own is over:
 * with a second continuation both would do the work, and prompts the other one moved would be answered twice.
 */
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
    const after = boundary.kind === "canceled" ? boundary.owed.after.id : boundary.summary.id
    const late = yield* promptsAfter(sessionID, after)
    const initial = boundary.kind === "summarized"
      ? yield* Effect.forEach(boundary.queued, ({ info }) =>
          MessageV2.get({ sessionID, messageID: info.id }).pipe(Effect.catchTag("NotFoundError", () => Effect.void)),
        )
      : []
    const pending = [...new Map([...initial.filter((msg) => msg !== undefined), ...late].map((msg) => [msg.info.id, msg])).values()]
      .sort((left, right) => compareMessageTime(left.info, right.info))
    const queue = (input.claim?.(pending, false) ?? pending).filter(isRequeueable)
    const prompts = queue.filter(isExplicitInput)
    const explicit = prompts[0]
    const taker = input.linked
      ? undefined
      : takerOf(input.rule, prompts.map((msg) => msg.info), boundary.kind === "canceled" ? boundary.running ?? input.source : boundary.turn)
    // A person's next prompt brings canceled work back. That of a linked turn goes on on its own route, not on the prompt's.
    if (boundary.kind === "canceled" && (input.linked
      ? !explicit || boundary.running !== undefined
      : !taker || (boundary.running && !readsMidTurn(input.rule, taker, boundary.running)))) return "idle" as const
    const abort = yield* SessionAbort.Current
    const aborted = abort?.metadata?.cause === "cancel"
    // Stored with the continuation: the cancel's own marks come in a later write, which a killed engine never makes.
    const ended = aborted && abort?.canceled?.endsTurn === true
    const replacement = taker && (boundary.kind === "canceled" || !sameProfile(taker, input.source)) ? taker : undefined
    const profile = replacement ?? input.source
    const asked = replacement ?? input.asked
    const resumed = boundary.kind === "summarized" && boundary.resume
    const replay = boundary.kind === "summarized" && boundary.resume ? boundary.replay : undefined
    const waiting = boundary.kind === "summarized" &&
      (aborted || boundary.waits === "canceled" || (boundary.waits === "owed" && !explicit))
    // A replayed prompt is itself the interrupted work, so only a turn that changes profile needs the continuation too.
    const continues = resumed && (!replay || replacement !== undefined)
    // Canceled work that is still owed is not part of a replayed prompt.
    const owed = resumed && boundary.waits === "owed"
    const unanswered = boundary.kind === "summarized" && boundary.unanswered === true
    if (continues && !waiting && !owed && !unanswered && enabled === undefined) {
      return { restore: profile } as const
    }
    // `experimental.compaction.autocontinue` decides what follows a completed summary. Work a person canceled comes back
    // because they asked for more, so the plugin is not asked about it.
    // The same goes for a request to go on that this one replaces.
    const replaced = boundary.kind === "summarized" ? boundary.replaced : []
    const carry = boundary.kind === "canceled" || (resumed && waiting) || owed ||
      (continues && (enabled !== false || replaced.length > 0))
    const requeue = boundary.kind === "summarized" && !boundary.resume && boundary.queued.length === 0 ? [] : queue
    const tailStart = boundary.kind === "summarized" ? boundary.tailStart : undefined
    if (carry || replay || requeue.length || tailStart) input.claim?.(queue, true)

    return yield* DatabaseTransaction.batch(database.db, Effect.gen(function* () {
      yield* session.requireExecutionHome(sessionID)
      const committed = input.onCommit
      if (committed) yield* DatabaseTransaction.afterCommit(Effect.sync(committed))
      const finished = input.onFinished
      if (boundary.kind === "summarized" && (yield* summarizedElsewhere(boundary.summary))) {
        yield* session.updateMessage(MessageV2.cutOffSummary(boundary.summary, "Another OpenCode process finished this compaction first"))
        if (input.open) yield* session.updatePart(closedPart(input.open))
        if (finished) yield* DatabaseTransaction.afterCommit(Effect.sync(() => finished(undefined)))
        return "superseded" as const
      }
      if (boundary.kind === "summarized") {
        for (const note of boundary.notes) yield* session.updatePart(note)
        yield* session.updateMessage(boundary.summary)
      }
      if (input.open) {
        const mark = yield* session.updatePart(finishedPart(input.open))
        if (finished) yield* DatabaseTransaction.afterCommit(Effect.sync(() => finished(mark)))
      }
      if (tailStart) yield* session.updatePart({ ...tailStart.part, tail_start_id: tailStart.id })
      const copies = new Map<string, MessageID>()
      const created = yield* MessageV2.nextTime(sessionID)
      let continuation: SessionV1.TextPart | undefined
      if (replay) {
        const to = yield* copyPrompt(replay, created, { profile: replacement })
        const replayed = input.onReplayed
        if (replayed) yield* DatabaseTransaction.afterCommit(Effect.sync(() => replayed(replay.info.id, to)))
      }
      // A linked turn goes on before anything that waited, a delivery that chose its own model included.
      const next = input.linked ? requeue[0] : explicit
      for (const msg of requeue) {
        if (carry && msg.info.id === next?.info.id) continuation = yield* writeContinuation(input, profile, asked, waiting, ended, created)
        const movedID = yield* copyPrompt(msg, created)
        copies.set(msg.info.id, movedID)
      }
      const moved = input.onMoved
      if (moved && copies.size) yield* DatabaseTransaction.afterCommit(Effect.sync(() => moved(copies)))
      if (copies.size) yield* session.recordPromptMoves(sessionID, copies)
      for (const msg of requeue) yield* session.removeMessage({ sessionID, messageID: msg.info.id })
      if (carry && !next) continuation = yield* writeContinuation(input, profile, asked, waiting, ended, created)
      if (continuation) {
        const tail = requeue.findLast((msg) => isExplicitInput(msg) && !sameProfile(msg.info, profile))
        const end = tail && copies.get(tail.info.id)
        const part = end
          ? yield* session.updatePart({ ...continuation, metadata: { ...continuation.metadata, compaction_queue_end: end } })
          : continuation
        const notify = input.onContinuation
        if (notify) yield* DatabaseTransaction.afterCommit(Effect.sync(() => notify(part)))
      }
      for (const msg of replaced) yield* session.removeMessage({ sessionID, messageID: msg.info.id })
      // A continuation that waited is written again next to the prompt it waited for.
      if (boundary.kind === "canceled") for (const debt of boundary.owed.debts)
        if (debt.waits) yield* session.removeMessage({ sessionID, messageID: debt.info.id })
      const pause = copies.size ? yield* pauses.get(sessionID) : undefined
      if (pause?.held?.some((item) => copies.has(item.messageID))) {
        yield* pauses.write(sessionID, {
          ...pause,
          held: pause.held.map((item) => ({ ...item, messageID: copies.get(item.messageID) ?? item.messageID })),
        })
      }
      return "written" as const
    })).pipe(Effect.catchTag("SqlError", Effect.die), Effect.uninterruptible)
  }))
  const prepared = yield* write()
  if (typeof prepared === "string") return prepared
  // Only a write that does not know yet whether to go on asks for that.
  const settle = (enabled: boolean) => write(enabled).pipe(Effect.map((outcome) => typeof outcome === "string" ? outcome : "idle" as const))
  const model = yield* provider.getModel(prepared.restore.model.providerID, prepared.restore.model.modelID).pipe(
    Effect.catchIf(Provider.ModelNotFoundError.isInstance, () => Effect.void),
  )
  if (!model) return yield* settle(false)
  const info = yield* provider.getProvider(model.providerID)
  const output = yield* plugin.trigger("experimental.compaction.autocontinue", {
    sessionID, model, agent: prepared.restore.agent,
    message: { ...input.source, ...prepared.restore },
    provider: { source: info.source, info, options: info.options },
    overflow: boundary.kind === "summarized" && !!boundary.tooLarge,
  }, { enabled: true }).pipe(
    // The summary already hides the queued prompts, so a hook that fails must not keep them from being stored again.
    Effect.catchCauseIf((cause) => !Cause.hasInterrupts(cause), (cause) =>
      Effect.logWarning("autocontinue hook failed, going on", { "session.id": sessionID, cause: Cause.pretty(cause) }).pipe(
        Effect.as({ enabled: true }),
      )),
  )
  return yield* settle(output.enabled)
})

const copyPrompt = Effect.fnUntraced(function* (
  msg: UserMessage,
  created: number,
  replay?: { readonly profile?: Profile },
) {
  const session = yield* Session.Service
  // A replay is the interrupted work itself, which has to run: how its prompt was admitted no longer applies, and one that
  // came in as a note asks for a turn now.
  const { noReply, profileChosen, ...info } = msg.info
  const id = MessageID.ascending()
  yield* session.updateMessage({
    ...info,
    ...(noReply !== undefined && { noReply: noReply && !replay }),
    ...(!replay && profileChosen && { profileChosen }),
    ...(replay?.profile && { agent: replay.profile.agent, model: replay.profile.model }),
    id,
    vibeterm: MachineProvenance.copy(msg.info, id),
    promptOrigin: MessageV2.storedPromptOrigin(msg.info),
    time: { ...msg.info.time, created },
  })
  const parts = msg.parts.filter((part) => part.type !== "compaction").map((part) => ({ part, id: PartID.ascending() }))
  const ids = new Map<string, PartID>(parts.map((item) => [item.part.id, item.id]))
  for (const item of parts) {
    const part = item.part
    const copied = replay && part.type === "file" && MessageV2.isMedia(part.mime)
      ? { type: "text" as const, text: `[Attached ${part.mime}: ${part.filename ?? "file"}]` }
      : rebindReceipt(part, ids)
    yield* session.updatePart({ ...copied, id: item.id, messageID: id, sessionID: msg.info.sessionID })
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

const writeContinuation = Effect.fnUntraced(function* (input: Input, profile: Profile, asked: Asked | undefined, waits: boolean,
  ended: boolean, created: number) {
  const session = yield* Session.Service
  const { sessionID, boundary } = input
  const message = yield* session.createMessage({
    id: MessageID.ascending(), role: "user", sessionID, time: { created },
    agent: profile.agent, model: profile.model, promptOrigin: input.origin,
    ...(asked?.promptOptions !== undefined && { promptOptions: asked.promptOptions }),
    ...(asked?.format !== undefined && { format: asked.format }),
    ...(asked?.system !== undefined && { system: asked.system }),
  })
  const overflow = boundary.kind === "summarized" && boundary.tooLarge === "media"
    ? "The previous request exceeded the provider's size limit due to large media attachments. The conversation was compacted and media files were removed from context. If the user was asking about attached images or files, explain that the attachments were too large to process and suggest they try again with smaller or fewer files.\n\n"
    : ""
  const next = boundary.kind === "summarized" && boundary.answersOnly
    ? "The user ended the work before the summary. Do not take that work up again. Answer what came in after they ended it, and then stop."
    : "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed."
  const recovered = boundary.kind === "canceled"
    ? boundary.owed.debts.flatMap((debt) => [debt.info.id, ...debt.recovered])
    : boundary.replaced.flatMap(recoveredBy)
  return yield* session.updatePart({
    id: PartID.ascending(), messageID: message.id, sessionID, type: "text", synthetic: true,
    metadata: {
      compaction_continue: true,
      ...(recovered.length && { compaction_recovered: recovered }),
      ...(waits && { [WAITING]: true }),
      ...(waits && ended && { [ENDED]: true }),
      ...(input.linked && { [LINKED]: true }),
    },
    text: overflow + next,
    time: { start: created, end: created },
  })
})
