import { Context, Effect } from "effect"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import type { DisposeReason } from "@/effect/instance-registry"
import type { MessageID } from "./schema"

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
  /** The background commands a message moved there during the run, each with its call. A cancel that ends the turn ends them. */
  moved?: Map<string, { readonly messageID: MessageID; readonly callID: string }>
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

export * as SessionAbort from "./abort"
