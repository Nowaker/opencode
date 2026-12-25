import { Context, Effect } from "effect"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import type { DisposeReason } from "@/effect/instance-registry"

export interface CancelOptions {
  readonly requester?: typeof SessionV1.AbortRequester.Type
  /**
   * A person wants the turn to end. An abort alone does not say so: a forced restart or a recovery aborts a turn to go
   * on with it.
   */
  readonly endsTurn?: boolean
}

export type Metadata =
  | { readonly cause: "cancel"; readonly requester?: typeof SessionV1.AbortRequester.Type }
  | { readonly cause: "dispose"; readonly dispose?: DisposeReason }

export interface State {
  metadata?: Metadata
  /** The time of the newest row the run has read or stored. Once the clock was set back it is ahead of the clock. */
  newest?: number
  /**
   * The cancel behind `metadata`, which is copied into the stored error and so keeps only what belongs there. `newest` is
   * the one above as it was then: what the run stores or reads later may have come in after the cancel.
   */
  canceled?: { readonly at: number; readonly newest?: number; readonly endsTurn: boolean }
}

/** Records a cancel, unless something stopped the run before it. */
export function markCanceled(state: State, options: CancelOptions = {}) {
  if (state.metadata) return
  const { endsTurn = false, ...asked } = options
  state.metadata = { cause: "cancel", ...asked }
  state.canceled = { at: Date.now(), ...(state.newest !== undefined && { newest: state.newest }), endsTurn }
}

/**
 * Up to which time `rows` belong to the turn a cancel ended. A run dates its rows behind the history, so with the clock
 * set back they are ahead of the cancel's own time. Before a run has read anything only the clock can tell: rows ahead of
 * it are from before it was set back.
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

export * as SessionAbort from "./abort"
