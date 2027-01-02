import { Database } from "@opencode-ai/core/database/database"
import { EventV2 } from "@opencode-ai/core/event"
import { MessageTable, SessionTable } from "@opencode-ai/core/session/sql"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { and, desc, eq, isNotNull, isNull, or, sql } from "drizzle-orm"
import { Effect, Option } from "effect"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { hostname } from "node:os"
import { Engine } from "@/owner/engine"
import { OwnerQuiescence } from "@/owner/quiescence"
import { currentFence, sameAuthority, writeExactOwner, type ExactOwnerFence } from "./exact-owner-fence"
import { MessageHistoryState } from "./message-history-state"
import { ParkedChildResubmission } from "./parked-child-resubmission"
import { SessionPause } from "./pause"
import { resolveResubmittedText, type ResubmittedText } from "./resubmitted-text"
import type { MessageID, SessionID } from "./schema"
import type { Session } from "./session"

const client = "parked-child-recovery"
// OMO matches error text for transient failures ("not found", "try again", "quota", status numbers): keep those out.
const RELAUNCH = "so the step may already have run. It was not sent again. Relaunch the subagent."
const OUTCOME_UNKNOWN = `The engine running this subagent stopped after sending its input, ${RELAUNCH}`
/** The linked input was never sent, but its source changed since admission, so it cannot be sent as it was. */
export const NOT_RESENDABLE = "This subagent's resubmitted input can no longer be sent as it was. Relaunch the subagent."
/** The route refused the input, but its refusal does not prove the step never ran. */
export const REFUSED_UNPROVEN = `The model's route refused this subagent's resubmitted input without proof that it had not run, ${RELAUNCH}`
/**
 * A pause that stops a child whose linked input may already have run: nothing lifts it, and the run it stops ends with
 * its reason, which tells the parent to relaunch. It keeps the prompts the pause it replaces held.
 */
export function outcomeUnknownPause(replaced: SessionPause.Info | undefined, reason = OUTCOME_UNKNOWN): SessionPause.Info {
  return finalPause(replaced, "outcome-unknown", reason)
}

/** A recovery pause nothing lifts, keeping the prompts the pause it replaces held. */
export function finalPause(replaced: SessionPause.Info | undefined, recovery: NonNullable<SessionPause.Info["recovery"]>,
  reason: string): SessionPause.Info {
  const at = Date.now()
  return { at, mode: "soft", state: "paused", stoppedAt: at, source: { kind: "api", client }, reason, recovery,
    ...(replaced?.held && { held: replaced.held }) }
}

export function isRecovery(pause: SessionPause.Info | undefined) {
  return pause?.source.kind === "api" && pause.source.client === client
}

/** A recovery pause nothing lifts: its input may have run, or can no longer be sent as it was. The parent has to relaunch. */
export function isFinal(pause: SessionPause.Info | undefined) {
  return isRecovery(pause) && pause?.error?.resubmissionEvidence === undefined
}

/**
 * Answers, inside the write that makes `pause` final, every prompt it would leave waiting for a run that never comes,
 * and gives back the pause to write. `linkedID` is the linked input the pause stops. `history`, when given, is the
 * session's whole history as the write found it, so the stored rows are not read again under the lock.
 */
export type AnswerStranded = (session: Session.Info, pause: SessionPause.Info, linkedID: MessageID,
  history?: readonly SessionV1.WithParts[]) => Effect.Effect<SessionPause.Info>

type Deps = { readonly sessions: Session.Interface; readonly pauses: SessionPause.Interface; readonly answerStranded: AnswerStranded }

// `ps` reports elapsed time in whole seconds and the runtime starts a moment after exec.
const START_TOLERANCE_MS = 10_000

export function localOwner(): NonNullable<SessionPause.Info["waiter"]> {
  const machineId = process.env.VIBETERM_MACHINE_ID?.trim()
  const startedAt = ownStart()
  const { boot } = Engine.self()
  return { owner: OwnerQuiescence.status().ownerID, pid: process.pid, host: hostname(), ...(machineId && { machineId }),
    ...(startedAt !== undefined && { startedAt }), ...(boot && { boot }) }
}

// Elapsed time as `ps` prints it: [[dd-]hh:]mm:ss.
function processStartedAt(pid: number) {
  try {
    const elapsed = execFileSync("ps", ["-o", "etime=", "-p", String(pid)], { encoding: "utf8", timeout: 2_000,
      stdio: ["ignore", "pipe", "ignore"] }).trim()
    const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(elapsed)
    if (!match) return undefined
    const [, days = "0", hours = "0", minutes, seconds] = match
    return Date.now() - (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000
  } catch {
    return undefined
  }
}

// The process's own start, as another process reads it, or none when `ps` cannot say: a worker's
// `performance.timeOrigin` is the worker's start, which would make this live owner look replaced. Read once, when first
// needed: every opencode process loads this module, and few ever pause a session. Whoever may name this engine under the write
// lock calls this before taking it.
let readStart: { readonly at: number | undefined } | undefined
export const ownStart = () => (readStart ??= { at: processStartedAt(process.pid) }).at

type Owner = NonNullable<SessionPause.Info["waiter"]>

/** By machine identity, or by hostname for an owner written before identities were recorded. */
function onThisMachine(owner: Owner) {
  const machineId = process.env.VIBETERM_MACHINE_ID?.trim()
  return owner.machineId !== undefined ? machineId !== undefined && owner.machineId === machineId : owner.host === hostname()
}

/**
 * Whether the engine a pause names is gone, so that nobody goes on with the step it ran or the turn it waited in. An
 * engine that had this process's number is: only one runs in a process at a time. `movedHere` decides about one of
 * another machine, whose process nobody can ask from here. Without a machine ID on either side the host tells which
 * machine it is: an engine started outside Vibeterm has none, and would else take a living one here for one that is away.
 */
export function pauseEngineGone(engine: Owner, movedHere: boolean) {
  const here = process.env.VIBETERM_MACHINE_ID?.trim() ? onThisMachine(engine) : engine.host === hostname()
  return here ? engine.pid === process.pid || processGone(engine) : movedHere
}

/**
 * Whether the engine named in a receipt or pause is proven gone. Only an owner on this machine can be judged, and a
 * hostname does not prove that for one with a machine ID: another machine can have the same.
 */
export function ownerGone(owner: SessionPause.Info["waiter"]) {
  return owner !== undefined && onThisMachine(owner) && processGone(owner)
}

/**
 * Asks this machine's processes. This process itself counts as gone for the caller to check that no local loop or waiter
 * still holds the session. An owner whose number is in use and whose start cannot be compared may live: it is left alone
 * until that process ends.
 */
function processGone(owner: Owner) {
  const own = owner.pid === process.pid
  if (own && owner.owner === OwnerQuiescence.status().ownerID) return true
  if (!own) {
    try {
      process.kill(owner.pid, 0)
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH") return true
    }
  }
  if (process.platform === "linux") {
    // `ps` counts from a boot time that moves when the clock is set, so it would take a living owner for a later process.
    const here = Engine.self().boot
    if (!owner.boot || !here) return false
    if (owner.boot.id !== here.id) return true
    const running = own ? here : Engine.bootOf(owner.pid)
    return running !== undefined && running.startTicks !== owner.boot.startTicks
  }
  if (owner.startedAt === undefined) return false
  const running = own ? ownStart() : processStartedAt(owner.pid)
  return running !== undefined && Math.abs(running - owner.startedAt) > START_TOLERANCE_MS
}

// A receipt an unpause reopened; the next loop of the engine that reopened it adopts it as its handoff.
const UNPAUSE_WAITER = "unpause:"

/** A recovery pause an explicit unpause may lift: its input was never sent and still matches what was admitted. */
export function unpausable(pause: SessionPause.Info | undefined) {
  return isRecovery(pause) && pause?.recovery === "never-dispatched" &&
    pause.error?.resubmissionEvidence?.kind === "never-dispatched" && pause.error.retryMessageID !== undefined
}

/**
 * The claimed receipt a pause proves was never sent: its linked input's first step was refused before inference on
 * the receipt's route, and the source text then matched the one admitted. Settling it failed, so it is reopened instead.
 */
export function refusedUnsent(session: Session.Info, pause: SessionPause.Info | undefined) {
  const evidence = pause?.error?.resubmissionEvidence
  if (isRecovery(pause) || evidence?.kind !== "first-step-no-effects" || pause?.error?.retryMessageID !== evidence.retryUserID) return
  return ParkedChildResubmission.receipts(session)?.find((receipt) => receipt.state === "claimed" &&
    receipt.messageID === evidence.retryUserID && receipt.sourceDigest === evidence.sourceDigest)
}

/** An unpause of this pause sends the receipt's input once on the receipt's own route. */
export function reopensReceipt(session: Session.Info, pause: SessionPause.Info | undefined) {
  return unpausable(pause) || refusedUnsent(session, pause) !== undefined
}

export function reopenedHere(receipt: ParkedChildResubmission.Receipt) {
  return receipt.state === "pending" && receipt.waiterID.startsWith(UNPAUSE_WAITER) &&
    receipt.waiterOwner?.owner === OwnerQuiescence.status().ownerID
}

// How long before its linked input a row stored after that input may be stamped: the clock can be set back after the
// admission. The bound starts from the earlier of the input's time and the receipt's admission.
const STORED_SINCE_MARGIN_MS = 60 * 60 * 1000

/** The time from which every row stored since a receipt's linked input was admitted is stamped; none for an old receipt. */
export function storedFrom(receipt: Pick<ParkedChildResubmission.Receipt, "admittedAt">, linkedCreated: number) {
  return receipt.admittedAt === undefined ? undefined : Math.min(linkedCreated, receipt.admittedAt) - STORED_SINCE_MARGIN_MS
}

/**
 * The rows of a session that may have been stored since a receipt's linked input, through the session/time index. Every
 * reply to it is among them, so a lookup of one under the write lock reads the linked turn's rows, not the json of every
 * row of a long child. A receipt from before `admittedAt` was recorded bounds nothing: the whole session is read.
 */
export function storedSince(sessionID: SessionID, receipt: Pick<ParkedChildResubmission.Receipt, "messageID" | "admittedAt">) {
  const session = eq(MessageTable.session_id, sessionID)
  if (receipt.admittedAt === undefined) return session
  return and(session, sql`${MessageTable.time_created} >= (SELECT min(linked.time_created, ${receipt.admittedAt}) - ${STORED_SINCE_MARGIN_MS}
    FROM ${MessageTable} AS linked WHERE linked.id = ${receipt.messageID})`)
}

/** Whether a step of the refused input is stored although the pause says it is gone: a synced copy can bring one back. */
const attempted = (db: Database.Interface["db"], sessionID: SessionID, pause: SessionPause.Info, receipt: ParkedChildResubmission.Receipt) =>
  db.select({ id: MessageTable.id }).from(MessageTable).where(and(
    storedSince(sessionID, receipt),
    or(eq(MessageTable.id, pause.error?.resubmissionEvidence?.refusedAssistantID ?? receipt.messageID),
      sql`json_extract(${MessageTable.data}, '$.parentID') = ${receipt.messageID}`),
  )).get().pipe(Effect.orDie, Effect.map((row) => row !== undefined))

/** Reopens the receipt an unpause of this pause sends, for this engine, inside the unpause's transaction. Answers its waiter ID. */
export const reopen = Effect.fnUntraced(function* (db: Database.Interface["db"], sessions: Session.Interface,
  session: Session.Info, pause: SessionPause.Info) {
  if (MessageHistoryState.sourceHold(session)) return undefined
  const journal = ParkedChildResubmission.receipts(session)
  const unsent = refusedUnsent(session, pause)
  const receipt = unsent ?? journal?.find((entry) => entry.messageID === pause.error?.retryMessageID && entry.state === "settled" &&
    entry.recovery === "never-dispatched")
  const fence = yield* currentFence(db, session.id, Date.now() + 10_000).pipe(Effect.orDie)
  // A receipt under another authority may have been sent from the old home since: it is never sent from here.
  if (!journal || !receipt || !fence || !sameAuthority(receipt.fence, fence)) return undefined
  if (unsent && (yield* attempted(db, session.id, pause, unsent))) return undefined
  const { recovery: _settled, ...open } = receipt
  const waiterID = `${UNPAUSE_WAITER}${randomUUID()}`
  yield* ParkedChildResubmission.write(sessions, session, journal.map((entry) => entry.messageID === receipt.messageID
    ? { ...open, state: "pending" as const, waiterID, waiterOwner: localOwner(), fence }
    : entry))
  return waiterID
})

/**
 * Turns a pause that would send a receipt's input into an outcome-unknown recovery once the input can never be sent from
 * here: the session's authority moved, so the old home may have sent it since, or a step of it is stored after all. The
 * parent is then told to relaunch instead of being refused unpause after unpause. It runs before every unpause, prompt
 * and loop start, so it takes the write lock only for a pause it will replace, and checks again under it.
 */
export const retireUnsendable = Effect.fnUntraced(function* (sessionID: SessionID, deps: Deps) {
  const { db } = yield* Database.Service
  const unsendable = Effect.fnUntraced(function* (session: Session.Info, pause: SessionPause.Info | undefined) {
    if (!pause || !reopensReceipt(session, pause)) return undefined
    const receipt = ParkedChildResubmission.receipts(session)?.find((entry) => entry.messageID === pause.error?.retryMessageID &&
      (entry.state === "claimed" || (entry.state === "settled" && entry.recovery === "never-dispatched")))
    const fence = receipt && (yield* currentFence(db, sessionID, Date.now() + 10_000).pipe(Effect.orDie))
    if (!receipt || !fence) return undefined
    if (!sameAuthority(receipt.fence, fence)) return receipt
    return receipt.state === "claimed" && (yield* attempted(db, sessionID, pause, receipt)) ? receipt : undefined
  })
  const observed = Option.getOrUndefined(yield* deps.sessions.get(sessionID).pipe(Effect.option))
  if (observed && MessageHistoryState.sourceHold(observed)) return "held" as const
  const paused = observed && SessionPause.read(observed.metadata)
  if (!observed || !paused || !reopensReceipt(observed, paused)) return false
  // The unpause that may follow names this engine in the receipt it reopens.
  ownStart()
  if (!(yield* unsendable(observed, paused))) return false
  return yield* deps.pauses.mutate({ sessionID }, (pause) => Effect.gen(function* () {
    const session = yield* deps.sessions.get(sessionID).pipe(Effect.orDie)
    const journal = ParkedChildResubmission.receipts(session)
    const receipt = yield* unsendable(session, pause)
    if (!journal || !receipt) return false
    yield* ParkedChildResubmission.write(deps.sessions, session, journal.map((entry) => entry.messageID === receipt.messageID
      ? { ...entry, state: "settled" as const, recovery: "outcome-unknown" as const } : entry))
    yield* deps.pauses.write(sessionID, yield* deps.answerStranded(session, outcomeUnknownPause(pause), receipt.messageID))
    return true
  })).pipe(Effect.catchTag("ProtectedMessageHistoryError", () => Effect.succeed("held" as const)), Effect.orDie)
})

export const mayArm = Effect.fnUntraced(function* (
  request: ParkedChildResubmission.ParkedChildResubmissionInput,
  pauses: SessionPause.Interface,
) {
  const { db } = yield* Database.Service
  const result = yield* writeExactOwner(db, request.sessionID, request.fence, () =>
    Effect.gen(function* () {
      const row = yield* db.select({ metadata: SessionTable.metadata }).from(SessionTable)
        .where(eq(SessionTable.id, request.sessionID)).get()
      if (MessageHistoryState.sourceHold({ id: request.sessionID, metadata: row?.metadata ?? undefined })) return false
      const pause = yield* pauses.get(request.sessionID)
      const evidence = pause?.error?.resubmissionEvidence
      return isRecovery(pause) && pause?.at === request.expectedPauseAt && request.expectedPauseSource.client === client &&
        evidence?.retryUserID === request.retryUserID && evidence.refusedAssistantID === request.refusedAssistantID &&
        (!pause.waiter || ownerGone(pause.waiter))
    }),
  )
  return result.kind === "claimed" && result.value
})

/** The claimed handoff's first step, refused before inference with no effects: it was never run. */
type Refused = {
  readonly receipt: ParkedChildResubmission.Receipt
  readonly refusal: SessionPause.Refusal
  readonly model: NonNullable<SessionPause.Refusal["model"]>
  readonly refusedAssistantID: MessageID
}

export const reconcile = Effect.fnUntraced(function* (input: {
  readonly sessionID: SessionID
  readonly fence?: ExactOwnerFence
  readonly current: () => boolean
  /** Whether an unpause here is still handing the receipt it reopened to a run: it is about to be sent, not lost. */
  readonly awaitsRun?: (receipt: ParkedChildResubmission.Receipt) => boolean
  readonly changedSource?: ParkedChildResubmission.Receipt
  readonly refused?: Refused
}, deps: Deps) {
  type Outcome = "reconciled" | "none" | "busy" | "owner-alive" | "wrong-home" | "expired" | "held"
  const database = yield* Database.Service
  const { db } = database
  for (let attempt = 0; attempt < 3; attempt++) {
    // Every slow read (the `ps` liveness probe, history, source text) runs here, outside the writer lock. The
    // sequence moves on any session, message or part write, so an unchanged one inside the lock proves them current.
    const sequence = yield* EventV2.latestSequence(db, input.sessionID)
    const before = Option.getOrUndefined(yield* deps.sessions.get(input.sessionID).pipe(Effect.option))
    if (!before) return "none" as Outcome
    if (MessageHistoryState.sourceHold(before)) return "held" as Outcome
    if (!input.current()) return "busy" as Outcome
    const candidate = ParkedChildResubmission.receipts(before)?.find(({ state }) => state !== "settled")
    if (!candidate) {
      const retired = yield* retireUnsendable(input.sessionID, deps)
      return (retired === "held" ? retired : retired ? "reconciled" : "none") as Outcome
    }
    if (input.awaitsRun?.(candidate)) return "busy" as Outcome
    const fence = input.fence ?? (yield* currentFence(db, input.sessionID, Date.now() + 10_000).pipe(Effect.orDie))
    if (!fence) return yield* heldOrWrongHome(input.sessionID, deps.sessions)
    // The receipt's own fence no longer holds after a takeover: the old home may have claimed and sent it unseen here.
    const moved = !sameAuthority(candidate.fence, fence)
    const eligible = input.changedSource
      ? candidate.state === "pending" && candidate.waiterID === input.changedSource.waiterID &&
        candidate.fingerprint === input.changedSource.fingerprint
      : input.refused
        ? candidate.state === "claimed" && !moved && candidate.waiterID === input.refused.receipt.waiterID &&
          candidate.fingerprint === input.refused.receipt.fingerprint
        : moved || ownerGone(candidate.waiterOwner)
    if (!eligible) return "owner-alive" as Outcome
    const history = yield* deps.sessions.messages({ sessionID: input.sessionID })
    const source = yield* resolveResubmittedText({ sessionID: input.sessionID, messageID: candidate.sourceID }).pipe(Effect.option)
    const result = yield* writeExactOwner(db, input.sessionID, fence, (deadline) => settle({ ...input, sequence, candidate,
      moved, history, source: Option.getOrUndefined(source), deadline }, deps)).pipe(Effect.provideService(Database.Service, database))
    if (result.kind === "wrong-home") return yield* heldOrWrongHome(input.sessionID, deps.sessions)
    if (result.kind !== "claimed") return result.kind
    if (result.value !== "changed") return result.value
  }
  return "busy" as Outcome
})

const heldOrWrongHome = Effect.fnUntraced(function* (sessionID: SessionID, sessions: Session.Interface) {
  const session = Option.getOrUndefined(yield* sessions.get(sessionID).pipe(Effect.option))
  return session && MessageHistoryState.sourceHold(session) ? "held" as const : "wrong-home" as const
})

const settle = Effect.fnUntraced(function* (input: {
  readonly sessionID: SessionID
  readonly current: () => boolean
  readonly changedSource?: ParkedChildResubmission.Receipt
  readonly refused?: Refused
  readonly sequence: number
  readonly candidate: ParkedChildResubmission.Receipt
  readonly moved: boolean
  readonly history: readonly SessionV1.WithParts[]
  readonly source: readonly ResubmittedText[] | undefined
  readonly deadline: () => boolean
}, deps: Deps) {
  type Outcome = "reconciled" | "none" | "busy" | "expired" | "changed" | "held"
  const { db } = yield* Database.Service
  const { candidate, moved, history, deadline } = input
  if (input.sequence !== (yield* EventV2.latestSequence(db, input.sessionID))) return "changed" as Outcome
  const session = yield* deps.sessions.requireExecutionHome(input.sessionID)
  if (MessageHistoryState.sourceHold(session)) return "held" as Outcome
  const journal = ParkedChildResubmission.receipts(session)
  const open = journal?.filter(({ state }) => state !== "settled")
  const receipt = open?.length === 1 ? open[0] : undefined
  const existing = yield* deps.pauses.get(input.sessionID)
  // A dead owner's claimed receipt under the Meridian park of its own linked step. A person's or parent's pause that took
  // the refusal's proof stays theirs, and lifting it reopens the receipt; only a takeover, after which it can never
  // reopen, or a refusal of an input that can no longer be sent replaces it.
  const parked = existing && !input.changedSource && !input.refused && receipt?.state === "claimed" &&
    existing.error?.retryMessageID === receipt.messageID &&
    (SessionPause.isPark(existing) ||
      (moved && refusedUnsent(session, existing)?.messageID === receipt.messageID)) ? existing.error : undefined
  const another = existing !== undefined && !parked
  if (!journal || !receipt || JSON.stringify(receipt) !== JSON.stringify(candidate) ||
      !session.parentID || session.revert || (another && !input.refused) ||
      Option.isNone(yield* MessageHistoryState.assertWritable(session).pipe(Effect.option))) return "none" as Outcome
  const parkedEvidence = parked?.resubmissionEvidence
  const refusedFirstStep = parkedEvidence?.kind === "first-step-no-effects" && parkedEvidence.retryUserID === receipt.messageID
  if (parked && !refusedFirstStep) {
    // A later step was refused after the linked input ran: the park stays and the turn goes on when it lifts.
    if (!input.current()) return "busy" as Outcome
    if (!deadline()) return "expired" as Outcome
    yield* ParkedChildResubmission.write(deps.sessions, session, journal.map((entry) =>
      entry === receipt ? { ...entry, state: "settled" as const } : entry))
    return "reconciled" as Outcome
  }
  const refused = input.refused ?? (parked && parkedEvidence
    ? { receipt, refusal: parked, model: parked.model ?? receipt.selection.model, refusedAssistantID: parkedEvidence.refusedAssistantID }
    : undefined)
  const user = history.find(({ info }) => info.id === receipt.messageID)?.info
  const attempts = history.filter(({ info }) => info.role === "assistant" && info.parentID === receipt.messageID)
  const emptyAttempts = attempts.every(({ info, parts }) => info.role === "assistant" && info.structured === undefined &&
    !info.finish && parts.every(({ type }) => type === "step-start" || type === "step-finish"))
  const digest = input.source && ParkedChildResubmission.sourceDigest(input.source)
  if (!input.current()) return "busy" as Outcome
  if (!deadline()) return "expired" as Outcome
  const recovery = input.changedSource ? "source-changed" :
      !moved && (refused || receipt.state === "pending") ? "never-dispatched" : "outcome-unknown"
  const refusedAssistantID = refused?.refusedAssistantID ?? receipt.refusedAssistantID
  const resendable = recovery !== "outcome-unknown" && user?.role === "user" && user.resubmittedFrom === receipt.sourceID &&
    refusedAssistantID !== undefined && emptyAttempts && digest !== undefined &&
    (recovery === "source-changed" || digest === receipt.sourceDigest)
  // A person's or parent's pause takes a refusal's proof, and lifting it sends the input once. An input that can no
  // longer be sent as admitted leaves that pause nothing to lift, so the relaunch pause replaces it.
  if (another && (resendable || isRecovery(existing))) return "none" as Outcome
  const reason = recovery === "outcome-unknown"
    ? OUTCOME_UNKNOWN
    : !resendable
      ? NOT_RESENDABLE
      : recovery === "source-changed"
        ? "The original input changed after admission. The selected provider was not sent the request."
        : refused
          ? "The route chosen for this subagent's resubmitted input refused it before sending. Resubmit it on another route, or unpause to try this one once more."
          : "The engine running this subagent stopped before sending its input. Unpause to send it once on its chosen route, or resubmit it on another."
  const now = Date.now()
  if (resendable) {
    for (const attempt of attempts) yield* deps.sessions.removeMessage({ sessionID: input.sessionID, messageID: attempt.info.id })
  }
  yield* ParkedChildResubmission.write(deps.sessions, session, journal.map((entry) =>
    entry === receipt ? { ...entry, state: "settled", recovery, ...(refusedAssistantID && { refusedAssistantID }) } : entry))
  const next: SessionPause.Info = {
    at: now, mode: "soft", state: "paused", stoppedAt: now, source: { kind: "api", client }, reason, recovery,
    ...(existing?.held && { held: existing.held }),
    ...(resendable && { error: {
      ...(refused ? refused.refusal : { code: SessionPause.REFUSAL_CODE, message: reason, api_error: null }),
      model: refused?.model ?? receipt.selection.model,
      retryMessageID: receipt.messageID, resubmissionEvidence: { kind: recovery, retryUserID: receipt.messageID,
        refusedAssistantID, sourceDigest: digest },
    } }),
  }
  // The history was read before the lock, and the unchanged event sequence above proves no row was written since: a
  // prompt stored in between moved the sequence, and this settle went again with a history that has it.
  yield* deps.pauses.write(input.sessionID, resendable ? next : yield* deps.answerStranded(session, next, receipt.messageID, history))
  return "reconciled" as Outcome
})

export type Recovered =
  | { readonly kind: "paused"; readonly recovery: NonNullable<SessionPause.Info["recovery"]>; readonly pauseAt: number; readonly resendable: boolean }
  | { readonly kind: "idle" }
  | { readonly kind: "running" }
  | { readonly kind: "refused"; readonly code: "owner-alive" | "wrong-home" | "expired" | "unverified" }

export function recovered(pause: SessionPause.Info | undefined): Recovered {
  if (!isRecovery(pause) || !pause?.recovery) return { kind: "idle" }
  return { kind: "paused", recovery: pause.recovery, pauseAt: pause.at, resendable: pause.error?.resubmissionEvidence !== undefined }
}

export const openReceiptSessions = Effect.fnUntraced(function* (db: Database.Interface["db"], limit: number) {
  const rows = yield* db.select({ id: SessionTable.id }).from(SessionTable).where(and(
    isNotNull(SessionTable.parent_id),
    isNull(SessionTable.workspace_id),
    isNull(SessionTable.time_archived),
    sql`json_valid(${SessionTable.metadata}) AND EXISTS (
      SELECT 1 FROM json_each(${SessionTable.metadata}, '$.parkedChildResubmissions.receipts') AS receipt
      WHERE json_extract(receipt.value, '$.state') <> 'settled')`,
  )).orderBy(desc(SessionTable.time_updated)).limit(limit).all()
  return rows.map(({ id }) => id)
})

export * as ParkedChildRecovery from "./parked-child-recovery"
