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
  /** The cancel behind `metadata`, which is copied into the stored error and so keeps only what belongs there. */
  canceled?: { readonly at: number; readonly endsTurn: boolean }
}

/** Records a cancel, unless something stopped the run before it. */
export function markCanceled(state: State, options: CancelOptions = {}) {
  if (state.metadata) return
  const { endsTurn = false, ...asked } = options
  state.metadata = { cause: "cancel", ...asked }
  state.canceled = { at: Date.now(), endsTurn }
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

export * as SessionAbort from "./abort"
