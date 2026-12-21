import { Database } from "@opencode-ai/core/database/database"
import { Effect, Option } from "effect"
import { hostname } from "node:os"
import { OwnerQuiescence } from "@/owner/quiescence"
import { writeExactOwner, type ExactOwnerFence } from "./exact-owner-fence"
import { MessageHistoryState } from "./message-history-state"
import { ParkedChildResubmission } from "./parked-child-resubmission"
import { SessionPause } from "./pause"
import { resolveResubmittedText } from "./resubmitted-text"
import type { SessionID } from "./schema"
import type { Session } from "./session"

const client = "parked-child-recovery"
export function isRecovery(pause: SessionPause.Info | undefined) {
  return pause?.source.kind === "api" && pause.source.client === client
}

export function ownerGone(owner: SessionPause.Info["waiter"]) {
  if (!owner || owner.host !== hostname()) return false
  if (owner.pid === process.pid) return owner.owner === OwnerQuiescence.status().ownerID
  try {
    process.kill(owner.pid, 0)
    return false
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH"
  }
}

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
}, deps: { readonly sessions: Session.Interface; readonly pauses: SessionPause.Interface }) {
  if (!input.current()) return
  const database = yield* Database.Service
  const { db } = database
  const before = Option.getOrUndefined(yield* deps.sessions.get(input.sessionID).pipe(Effect.option))
  if (!before) return
  const candidate = ParkedChildResubmission.receipts(before)?.find(({ state }) => state !== "settled")
  const eligible = (receipt: ParkedChildResubmission.Receipt) => input.changedSource
    ? receipt.state === "pending" && receipt.waiterID === input.changedSource.waiterID && receipt.fingerprint === input.changedSource.fingerprint
    : ownerGone(receipt.waiterOwner)
  if (!candidate || !eligible(candidate)) return
  const fence = input.fence ?? { ...candidate.fence, deadlineMs: Date.now() + 10_000 }
  yield* writeExactOwner(db, input.sessionID, fence, (deadline) => Effect.gen(function* () {
    const session = yield* deps.sessions.requireExecutionHome(input.sessionID)
    const journal = ParkedChildResubmission.receipts(session)
    const open = journal?.filter(({ state }) => state !== "settled")
    const receipt = open?.length === 1 ? open[0] : undefined
    if (!journal || !receipt || receipt.fingerprint !== candidate.fingerprint || !eligible(receipt) ||
        !session.parentID || session.revert || (yield* deps.pauses.get(input.sessionID)) ||
        Option.isNone(yield* MessageHistoryState.assertWritable(session).pipe(Effect.option))) return
    const history = yield* deps.sessions.messages({ sessionID: input.sessionID })
    const user = history.find(({ info }) => info.id === receipt.messageID)?.info
    const attempts = history.filter(({ info }) => info.role === "assistant" && info.parentID === receipt.messageID)
    const emptyAttempts = attempts.every(({ info, parts }) => info.role === "assistant" && info.structured === undefined &&
      !info.finish && parts.every(({ type }) => type === "step-start" || type === "step-finish"))
    const source = yield* resolveResubmittedText({ sessionID: input.sessionID, messageID: receipt.sourceID }).pipe(Effect.option)
    const digest = Option.isSome(source) ? ParkedChildResubmission.sourceDigest(source.value) : undefined
    const canRetry = user?.role === "user" && user.resubmittedFrom === receipt.sourceID && !!receipt.refusedAssistantID &&
      emptyAttempts && digest !== undefined && (input.changedSource || digest === receipt.sourceDigest)
    if (!input.current() || !deadline()) return
    const recovery = input.changedSource ? "source-changed" : receipt.state === "pending" ? "never-dispatched" : "outcome-unknown"
    const reason = recovery === "source-changed" ? "The original input changed after admission. The selected provider was not sent the request." :
      recovery === "never-dispatched" ? "The previous owner stopped before dispatch." :
        "The previous request may already have run. It was not sent again."
    const now = Date.now()
    if (canRetry) {
      for (const attempt of attempts) yield* deps.sessions.removeMessage({ sessionID: input.sessionID, messageID: attempt.info.id })
    }
    yield* ParkedChildResubmission.write(deps.sessions, session, journal.map((entry) =>
      entry === receipt ? { ...entry, state: "settled", recovery } : entry))
    yield* deps.pauses.write(input.sessionID, {
      at: now, mode: "soft", state: "paused", stoppedAt: now, source: { kind: "api", client }, reason,
      ...(canRetry && receipt.refusedAssistantID && { error: {
        code: SessionPause.REFUSAL_CODE, message: reason, api_error: null, model: receipt.selection.model,
        retryMessageID: receipt.messageID, resubmissionEvidence: { kind: input.changedSource ? "source-changed" : "orphan-no-output", retryUserID: receipt.messageID,
          refusedAssistantID: receipt.refusedAssistantID, sourceDigest: digest },
      } }),
    })
  }).pipe(Effect.provideService(Database.Service, database)))
})

export * as ParkedChildRecovery from "./parked-child-recovery"
