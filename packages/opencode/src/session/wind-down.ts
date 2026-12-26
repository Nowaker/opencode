import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { Effect, Schema } from "effect"
import { SessionID } from "./schema"
import type { Runner } from "@/effect/runner"
import type { SessionAbort } from "./abort"
import type { ExactOwnerFence } from "./exact-owner-fence"
import type { SessionRunState } from "./run-state"
import { SessionPause } from "./pause"
import { SessionStatus } from "./status"

/*
 * A wind down asks the running turn to finish, for a caller that needs the session's slot. The model reads that in one
 * request; nothing is stored, held or stopped. What ends the turn in time is an ordinary pause, set by the caller, which
 * names the wind down it is for.
 *
 * The model is told in a system reminder because Meridian leaves those out when it compares a request with the
 * conversation it knows. A plain message that is missing from the next request makes it send the whole conversation again.
 */

export const FINISH =
  "This session has to give its slot to more important work. Finish the piece of work you are on, leave it in a state that you can go on from later, and end your turn. Do not start anything new."
export const CARRY_ON = "You no longer have to finish and end your turn. Carry on with your work."

export const Info = SessionStatus.WindDown
export type Info = SessionStatus.WindDown

/** Names the turn it is for, and proves the caller's view of who runs it, as an exact abort does. */
export type Input = {
  readonly sessionID: SessionID
  readonly target: Runner.ExactTarget
  readonly fence: ExactOwnerFence
  readonly source?: SessionPause.Source
  readonly reason?: string
}
export type Result =
  | { readonly kind: "accepted"; readonly windDown: Info; readonly changed: boolean }
  | SessionRunState.ExactRefusal
  /** The native LLM runtime builds its request before it is sent, so what was taken back meanwhile would still go out. */
  | { readonly kind: "refused"; readonly code: "unsupported" }

/**
 * A pause named a wind down that no longer counts (`over`: its turn ended, or it was canceled or replaced), or that this
 * engine does not know (`unknown`: another one had it, perhaps one that is gone).
 */
export class RefusedError extends Schema.TaggedErrorClass<RefusedError>()("WindDownRefusedError", {
  sessionID: SessionID,
  reason: Schema.Literals(["over", "unknown"]),
}) {}

/** What one step tells the model behind its messages. */
export interface Reminder {
  /** What the attempt about to go out has to say, by what holds at that moment. */
  readonly take: () => string | undefined
  /** That attempt brought output, so the model has read it. */
  readonly answered: () => void
  /** The step is over, and what the model answered is in the history. */
  readonly kept: () => void
}

/** `ending` once its turn is over, by its own decision or a Stop, and `abort.metadata` once something has stopped it. */
type Run = { readonly ending?: boolean; readonly abort?: SessionAbort.State }
type Entry = { readonly info: Info; readonly run: Run; said: boolean }

// Of how many sessions an ended wind down is remembered. One whose model still has to be told to carry on always is.
const REMEMBERED = 1_000

export function make(status: SessionStatus.Interface, running: (sessionID: SessionID) => Run | undefined) {
  const entries = new Map<SessionID, Entry>()
  /**
   * What outlives a wind down: the number of the session's last one, to tell one that is over from one never heard of,
   * whether the model has read that it should finish and nothing has taken that back, and whether it is `canceled`: its
   * turn was cut, or somebody has let the session go or started something else in it, so no pause at rest may name it any
   * more. What cannot be rolled back puts a new entry here, which a cancel that is rolled back does not touch.
   */
  const remembered = new Map<SessionID, { readonly last: number; told: boolean; canceled: boolean }>()
  let last = 0

  const goesOn = (run: Run | undefined): run is Run => !!run && !run.ending && run.abort?.metadata === undefined

  /**
   * The wind down of the turn that runs here, if it still counts, or only if it is the one of `at`. This alone decides:
   * whether the model is told, whether a pause may name it, and whether there is one to cancel. One that is unknown,
   * canceled or replaced, or whose turn has ended or was stopped, counts for nothing. A pause and what cancels a wind down
   * ask while they hold the database's write lock, so one of them comes first.
   */
  const live = (sessionID: SessionID, at?: number) => {
    const entry = entries.get(sessionID)
    if (!entry || entry.run !== running(sessionID) || !goesOn(entry.run)) return undefined
    return at === undefined || at === entry.info.at ? entry : undefined
  }

  const named = (sessionID: SessionID, at: number) =>
    Effect.suspend(() => {
      const entry = live(sessionID, at)
      return entry ? Effect.succeed(entry.info) : refuse(sessionID, at)
    })

  const refuse = (sessionID: SessionID, at: number) =>
    Effect.fail(new RefusedError({ sessionID, reason: at <= (remembered.get(sessionID)?.last ?? -1) ? "over" : "unknown" }))

  /** Succeeds if the turn of the wind down `at` has ended by itself, and nobody has let the session go, also not since. */
  const ended = (sessionID: SessionID, at: number) =>
    Effect.suspend(() => {
      const known = remembered.get(sessionID)
      const cut = entries.get(sessionID)?.run.abort?.metadata !== undefined
      return known?.last === at && !known.canceled && !cut && !live(sessionID) ? Effect.void : refuse(sessionID, at)
    })

  const show = (sessionID: SessionID) => Effect.suspend(() => status.setWindDown(sessionID, live(sessionID)?.info))

  /** Changes memory only, for a caller that must not wait here. It shows the change itself. */
  const start = (sessionID: SessionID, asked: { readonly source: SessionPause.Source; readonly reason?: string }) => {
    const run = running(sessionID)
    if (!goesOn(run)) return undefined
    const known = live(sessionID)
    if (known) return { windDown: known.info, changed: false }
    last = Math.max(Date.now(), last + 1)
    const windDown: Info = { at: last, source: asked.source, ...(asked.reason !== undefined && { reason: asked.reason }) }
    entries.set(sessionID, { info: windDown, run, said: false })
    const told = remembered.get(sessionID)?.told ?? false
    remembered.delete(sessionID)
    remembered.set(sessionID, { last, told, canceled: false })
    for (const [oldest, { told }] of remembered) {
      if (remembered.size <= REMEMBERED) break
      if (!told && !entries.has(oldest)) remembered.delete(oldest)
    }
    return { windDown, changed: true }
  }

  /**
   * Called under the write lock. Answers whether a turn was still asked to finish, by the wind down of `at` if that is
   * given. It counts no more from here on, or again if the transaction is rolled back, unless its turn has ended or another
   * one has come since. One whose turn has ended is noted as canceled too: no pause may name it any more.
   */
  const cancel = (sessionID: SessionID, at?: number) =>
    Effect.gen(function* () {
      const known = remembered.get(sessionID)
      if (known && !known.canceled && (at === undefined || at === known.last)) {
        known.canceled = true
        yield* DatabaseTransaction.onRollback(() => void (known.canceled = false))
      }
      const entry = live(sessionID, at)
      if (!entry) return false
      entries.delete(sessionID)
      yield* DatabaseTransaction.onRollback(() => {
        if (remembered.get(sessionID)?.last === entry.info.at && running(sessionID) === entry.run) entries.set(sessionID, entry)
      })
      yield* DatabaseTransaction.afterCommit(show(sessionID))
      return true
    })

  /** Another turn or a shell command begins here. A pause at rest was decided on the turn before it, so it would hit this one. */
  const followed = (sessionID: SessionID) => {
    const known = remembered.get(sessionID)
    if (known) remembered.set(sessionID, { ...known, canceled: true })
  }

  /** Its turn is being stopped, or, given `at`, nobody knows whether that one was really asked for. */
  const stop = (sessionID: SessionID, at?: number) =>
    Effect.suspend(() => {
      if (at === undefined || at === remembered.get(sessionID)?.last) followed(sessionID)
      const entry = entries.get(sessionID)
      if (!entry || (at !== undefined && at !== entry.info.at)) return Effect.void
      entries.delete(sessionID)
      return show(sessionID)
    })

  /** A turn that a pause cut goes on later, and what its model was told has to be taken back then. */
  const runEnded = (sessionID: SessionID, run: Run, paused: boolean) =>
    Effect.suspend(() => {
      const known = remembered.get(sessionID)
      const asked = entries.get(sessionID)?.run === run
      if (known)
        remembered.set(sessionID, {
          ...known,
          told: known.told && paused,
          canceled: known.canceled || (asked && (paused || run.abort?.metadata !== undefined)),
        })
      if (asked) entries.delete(sessionID)
      return show(sessionID)
    })

  const reminder = (sessionID: SessionID): Reminder => {
    let taken: Pick<Reminder, "answered" | "kept"> | undefined
    const tell = (told: boolean) => {
      const known = remembered.get(sessionID)
      if (known) known.told = told
    }
    const take = () => {
      const entry = live(sessionID)
      if (entry) {
        taken = entry.said ? undefined : { answered: () => tell(true), kept: () => void (entry.said = true) }
        return taken && wrap(FINISH)
      }
      taken = remembered.get(sessionID)?.told ? { answered: () => {}, kept: () => tell(false) } : undefined
      return taken && wrap(CARRY_ON)
    }
    return { take, answered: () => taken?.answered(), kept: () => taken?.kept() }
  }

  return { named, refuse, ended, show, start, cancel, followed, stop, runEnded, reminder }
}

const wrap = (text: string) => `<system-reminder>\n${text}\n</system-reminder>`

export * as WindDown from "./wind-down"
