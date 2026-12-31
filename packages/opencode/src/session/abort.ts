import { Context, Effect } from "effect"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import type { DisposeReason } from "@/effect/instance-registry"
import type { SessionID } from "./schema"

export interface CancelOptions {
  readonly requester?: typeof SessionV1.AbortRequester.Type
  /**
   * A person wants the turn to end. An abort alone does not say so: a forced restart or a recovery aborts a turn to go
   * on with it.
   */
  readonly endsTurn?: boolean
  /**
   * Meant for what runs beside a turn that rests in a pause, such as a `!` command or a `/compact`. When that is over
   * by the time the Stop arrives, nothing is ended. Whoever sends it can be behind: `SessionPrompt.cancel` ends a turn that
   * runs, or that an unpause has taken up, as without it.
   */
  readonly keepsPausedTurn?: boolean
}

export type Metadata =
  | { readonly cause: "cancel"; readonly requester?: typeof SessionV1.AbortRequester.Type; readonly endsTurn?: true }
  | { readonly cause: "dispose"; readonly dispose?: DisposeReason }

export interface State {
  /** The session whose run this is, for what `noteStored` knows of it. */
  readonly sessionID?: SessionID
  metadata?: Metadata
  /** The time of the newest row the run has read or stored. Once the clock was set back it is ahead of the clock. */
  newest?: number
  /**
   * The cancel behind `metadata`, which is copied into the stored error and so keeps only what belongs there. `newest` is
   * the newest row the run had seen or this engine had stored by then: what comes later may have come in after the cancel.
   */
  canceled?: { readonly at: number; readonly newest?: number; readonly endsTurn: boolean; readonly keepsPausedTurn?: true }
}

// The newest row this engine has stored in a session, while it is ahead of the clock. With a right clock there is none.
const storedAhead = new Map<SessionID, number>()

/** Told of every message once it is stored, so that a cancel knows the newest one without waiting for the database. */
export function noteStored(sessionID: SessionID, created: number) {
  if (created > Date.now() && created > (storedAhead.get(sessionID) ?? 0)) storedAhead.set(sessionID, created)
}

function newestAhead(sessionID: SessionID | undefined, now: number) {
  const created = sessionID && storedAhead.get(sessionID)
  if (!created || created > now) return created
  storedAhead.delete(sessionID)
}

/** A cancel that comes now, of the run `state` belongs to or, with nothing read, of a session without one. */
export function canceledNow(
  state: Pick<State, "sessionID" | "newest">,
  { endsTurn, keepsPausedTurn }: Pick<CancelOptions, "endsTurn" | "keepsPausedTurn">,
): NonNullable<State["canceled"]> {
  const at = Date.now()
  // What came in while a step ran, such as a /compact, is behind what the run has read, and is canceled with it.
  const newest = Math.max(state.newest ?? 0, newestAhead(state.sessionID, at) ?? 0)
  return { at, ...(newest > 0 && { newest }), endsTurn: endsTurn === true, ...(keepsPausedTurn && { keepsPausedTurn }) }
}

/** Records a cancel, unless something stopped the run before it. */
export function markCanceled(state: State, options: CancelOptions = {}) {
  if (state.metadata) return
  const { endsTurn, keepsPausedTurn, ...asked } = options
  state.metadata = { cause: "cancel", ...asked, ...(endsTurn && { endsTurn }) }
  state.canceled = canceledNow(state, { endsTurn, keepsPausedTurn })
}

/**
 * Up to which time `rows` belong to the turn a cancel ended. A run dates its rows behind the history, so with the clock
 * set back they are ahead of the cancel's own time. When a run had read nothing and this engine stored nothing ahead of the
 * clock either, only the clock can tell: rows ahead of it are from before it was set back.
 */
export function canceledUntil({ at, newest }: NonNullable<State["canceled"]>, rows: readonly { readonly created: number }[]) {
  if (newest !== undefined) return Math.max(at, newest)
  const last = rows.reduce((latest, { created }) => Math.max(latest, created), 0)
  return last > Date.now() ? last : at
}

export const Current = Context.Reference<State | undefined>("~opencode/SessionAbort", { defaultValue: () => undefined })

export const metadata = Effect.gen(function* () {
  const current = yield* Current
  if (!current) return undefined
  return current.metadata ?? ({ cause: "dispose" } satisfies Metadata)
})

/**
 * What a step cut off now says besides its error: that a person ended the turn there. Only the cancel that stopped this
 * run counts, so a Stop that comes after something else had stopped it leaves the step as it is.
 */
export const endedBy = Effect.map(Current, (state) => (state?.canceled?.endsTurn ? ("cancel" as const) : undefined))

/** Whether a person ended the turn, so that its work does not come back. */
export const endsTurn = Current.pipe(Effect.map((state) => state?.canceled?.endsTurn === true))

export * as SessionAbort from "./abort"
