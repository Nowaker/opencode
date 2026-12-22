import { Database } from "@opencode-ai/core/database/database"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { and, desc, isNotNull, isNull, sql } from "drizzle-orm"
import { Effect, Option } from "effect"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { hostname } from "node:os"
import { OwnerQuiescence } from "@/owner/quiescence"
import { currentFence, sameAuthority, writeExactOwner, type ExactOwnerFence } from "./exact-owner-fence"
import { MessageHistoryState } from "./message-history-state"
import { ParkedChildResubmission } from "./parked-child-resubmission"
import { SessionPause } from "./pause"
import { resolveResubmittedText } from "./resubmitted-text"
import type { MessageID, SessionID } from "./schema"
import type { Session } from "./session"

const client = "parked-child-recovery"
export function isRecovery(pause: SessionPause.Info | undefined) {
  return pause?.source.kind === "api" && pause.source.client === client
}

const startedAt = Math.round(performance.timeOrigin)
// `ps` reports elapsed time in whole seconds and the runtime starts a moment after exec.
const START_TOLERANCE_MS = 10_000

export function localOwner(): NonNullable<SessionPause.Info["waiter"]> {
  const machineId = process.env.VIBETERM_MACHINE_ID?.trim()
  return { owner: OwnerQuiescence.status().ownerID, pid: process.pid, host: hostname(), ...(machineId && { machineId }), startedAt }
}

// Elapsed time as `ps` prints it: [[dd-]hh:]mm:ss.
function processStartedAt(pid: number) {
  try {
    const elapsed = execFileSync("ps", ["-o", "etime=", "-p", String(pid)], { encoding: "utf8", timeout: 2_000 }).trim()
    const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(elapsed)
    if (!match) return undefined
    const [, days = "0", hours = "0", minutes, seconds] = match
    return Date.now() - (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000
  } catch {
    return undefined
  }
}

/**
 * Whether the engine named in a receipt or pause is proven gone. Only an owner on this machine can be judged: by
 * machine identity, or by hostname for an owner written before identities were recorded. Its own process counts as
 * gone for the caller to check that no local loop or waiter still holds the session.
 */
export function ownerGone(owner: SessionPause.Info["waiter"]) {
  if (!owner) return false
  const machineId = process.env.VIBETERM_MACHINE_ID?.trim()
  if (owner.machineId !== undefined ? !machineId || owner.machineId !== machineId : owner.host !== hostname()) return false
  if (owner.pid === process.pid)
    return owner.owner === OwnerQuiescence.status().ownerID ||
      (owner.startedAt !== undefined && Math.abs(owner.startedAt - startedAt) > START_TOLERANCE_MS)
  try {
    process.kill(owner.pid, 0)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return true
  }
  if (owner.startedAt === undefined) return false
  const running = processStartedAt(owner.pid)
  return running !== undefined && Math.abs(running - owner.startedAt) > START_TOLERANCE_MS
}

// A receipt an unpause reopened; the next loop of the engine that reopened it adopts it as its handoff.
const UNPAUSE_WAITER = "unpause:"

/** A recovery pause an explicit unpause may lift: its input was never sent and still matches what was admitted. */
export function unpausable(pause: SessionPause.Info | undefined) {
  return isRecovery(pause) && pause?.recovery === "never-dispatched" &&
    pause.error?.resubmissionEvidence?.kind === "never-dispatched" && pause.error.retryMessageID !== undefined
}

export function reopenedHere(receipt: ParkedChildResubmission.Receipt) {
  return receipt.state === "pending" && receipt.waiterID.startsWith(UNPAUSE_WAITER) &&
    receipt.waiterOwner?.owner === OwnerQuiescence.status().ownerID
}

/** Reopens the never-dispatched receipt of an unpausable pause for this engine, inside the unpause's transaction. */
export const reopen = Effect.fnUntraced(function* (db: Database.Interface["db"], sessions: Session.Interface,
  session: Session.Info, pause: SessionPause.Info) {
  const journal = ParkedChildResubmission.receipts(session)
  const receipt = journal?.find((entry) => entry.messageID === pause.error?.retryMessageID && entry.state === "settled" &&
    entry.recovery === "never-dispatched")
  const fence = yield* currentFence(db, session.id, Date.now() + 10_000).pipe(Effect.orDie)
  if (!journal || !receipt || !fence) return false
  const { recovery: _settled, ...open } = receipt
  yield* ParkedChildResubmission.write(sessions, session, journal.map((entry) => entry === receipt
    ? { ...open, state: "pending" as const, waiterID: `${UNPAUSE_WAITER}${randomUUID()}`, waiterOwner: localOwner(), fence }
    : entry))
  return true
})

export const mayArm = Effect.fnUntraced(function* (
  request: ParkedChildResubmission.ParkedChildResubmissionInput,
  pauses: SessionPause.Interface,
) {
  const { db } = yield* Database.Service
  const result = yield* writeExactOwner(db, request.sessionID, request.fence, () =>
    pauses.get(request.sessionID).pipe(Effect.map((pause) => {
      const evidence = pause?.error?.resubmissionEvidence
      return isRecovery(pause) && pause?.at === request.expectedPauseAt && request.expectedPauseSource.client === client &&
        evidence?.retryUserID === request.retryUserID && evidence.refusedAssistantID === request.refusedAssistantID &&
        (!pause.waiter || ownerGone(pause.waiter))
    })),
  )
  return result.kind === "claimed" && result.value
})

export const reconcile = Effect.fnUntraced(function* (input: {
  readonly sessionID: SessionID
  readonly fence?: ExactOwnerFence
  readonly current: () => boolean
  readonly changedSource?: ParkedChildResubmission.Receipt
  /** The claimed handoff's first step, refused before inference with no effects: it was never run. */
  readonly refused?: {
    readonly receipt: ParkedChildResubmission.Receipt
    readonly refusal: SessionPause.Refusal
    readonly model: NonNullable<SessionPause.Refusal["model"]>
    readonly refusedAssistantID: MessageID
  }
}, deps: { readonly sessions: Session.Interface; readonly pauses: SessionPause.Interface }) {
  type Outcome = "reconciled" | "none" | "busy" | "owner-alive" | "wrong-home" | "expired"
  if (!input.current()) return "busy" as Outcome
  const database = yield* Database.Service
  const { db } = database
  const before = Option.getOrUndefined(yield* deps.sessions.get(input.sessionID).pipe(Effect.option))
  if (!before) return "none" as Outcome
  const candidate = ParkedChildResubmission.receipts(before)?.find(({ state }) => state !== "settled")
  if (!candidate) return "none" as Outcome
  const fence = input.fence ?? (yield* currentFence(db, input.sessionID, Date.now() + 10_000).pipe(Effect.orDie))
  if (!fence) return "wrong-home" as Outcome
  // The receipt's own fence no longer holds after a takeover: the old home may have claimed and sent it unseen here.
  const moved = (receipt: ParkedChildResubmission.Receipt) => !sameAuthority(receipt.fence, fence)
  const eligible = (receipt: ParkedChildResubmission.Receipt) => input.changedSource
    ? receipt.state === "pending" && receipt.waiterID === input.changedSource.waiterID && receipt.fingerprint === input.changedSource.fingerprint
    : input.refused
      ? receipt.state === "claimed" && !moved(receipt) && receipt.waiterID === input.refused.receipt.waiterID &&
        receipt.fingerprint === input.refused.receipt.fingerprint
      : moved(receipt) || ownerGone(receipt.waiterOwner)
  if (!eligible(candidate)) return "owner-alive" as Outcome
  const result = yield* writeExactOwner(db, input.sessionID, fence, (deadline) => Effect.gen(function* () {
    const session = yield* deps.sessions.requireExecutionHome(input.sessionID)
    const journal = ParkedChildResubmission.receipts(session)
    const open = journal?.filter(({ state }) => state !== "settled")
    const receipt = open?.length === 1 ? open[0] : undefined
    const existing = yield* deps.pauses.get(input.sessionID)
    // A dead owner's claimed receipt under the Meridian park of its own linked step.
    const parked = existing && !input.changedSource && !input.refused && receipt?.state === "claimed" &&
      existing.source.kind === "api" && existing.source.client === SessionPause.REFUSAL_CODE &&
      existing.error?.retryMessageID === receipt.messageID ? existing.error : undefined
    if (!journal || !receipt || receipt.fingerprint !== candidate.fingerprint || !eligible(receipt) ||
        !session.parentID || session.revert || (existing && !parked) ||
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
    const history = yield* deps.sessions.messages({ sessionID: input.sessionID })
    const user = history.find(({ info }) => info.id === receipt.messageID)?.info
    const attempts = history.filter(({ info }) => info.role === "assistant" && info.parentID === receipt.messageID)
    const emptyAttempts = attempts.every(({ info, parts }) => info.role === "assistant" && info.structured === undefined &&
      !info.finish && parts.every(({ type }) => type === "step-start" || type === "step-finish"))
    const source = yield* resolveResubmittedText({ sessionID: input.sessionID, messageID: receipt.sourceID }).pipe(Effect.option)
    const digest = Option.isSome(source) ? ParkedChildResubmission.sourceDigest(source.value) : undefined
    if (!input.current()) return "busy" as Outcome
    if (!deadline()) return "expired" as Outcome
    const recovery = input.changedSource ? "source-changed" :
      refused || (receipt.state === "pending" && !moved(receipt)) ? "never-dispatched" : "outcome-unknown"
    const refusedAssistantID = refused?.refusedAssistantID ?? receipt.refusedAssistantID
    const resendable = recovery !== "outcome-unknown" && user?.role === "user" && user.resubmittedFrom === receipt.sourceID &&
      refusedAssistantID !== undefined && emptyAttempts && digest !== undefined &&
      (recovery === "source-changed" || digest === receipt.sourceDigest)
    const reason = recovery === "outcome-unknown"
      ? "The engine running this subagent stopped after sending its input, so the step may already have run. It was not sent again. Cancel and relaunch the subagent."
      : !resendable
        ? "The engine running this subagent stopped and its input can no longer be sent as it was. Cancel and relaunch the subagent."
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
    yield* deps.pauses.write(input.sessionID, {
      at: now, mode: "soft", state: "paused", stoppedAt: now, source: { kind: "api", client }, reason, recovery,
      ...(resendable && { error: {
        ...(refused ? refused.refusal : { code: SessionPause.REFUSAL_CODE, message: reason, api_error: null }),
        model: refused?.model ?? receipt.selection.model,
        retryMessageID: receipt.messageID, resubmissionEvidence: { kind: recovery, retryUserID: receipt.messageID,
          refusedAssistantID, sourceDigest: digest },
      } }),
    })
    return "reconciled" as Outcome
  }).pipe(Effect.provideService(Database.Service, database)))
  return result.kind === "claimed" ? result.value : result.kind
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
