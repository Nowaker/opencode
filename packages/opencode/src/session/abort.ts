import { Context, Effect } from "effect"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import type { DisposeReason } from "@/effect/instance-registry"

export interface CancelOptions {
  readonly requester?: typeof SessionV1.AbortRequester.Type
}

export type Metadata =
  | { readonly cause: "cancel"; readonly requester?: typeof SessionV1.AbortRequester.Type }
  | { readonly cause: "dispose"; readonly dispose?: DisposeReason }

export interface State {
  metadata?: Metadata
  /** The cancel behind `metadata`, which is copied into the stored error and so keeps only what belongs there. */
  canceled?: { readonly at: number }
}

/** Records a cancel, unless something stopped the run before it. */
export function markCanceled(state: State, options: CancelOptions = {}) {
  if (state.metadata) return
  state.metadata = { cause: "cancel", ...options }
  state.canceled = { at: Date.now() }
}

export const Current = Context.Reference<State | undefined>("~opencode/SessionAbort", { defaultValue: () => undefined })

export const metadata = Effect.gen(function* () {
  const current = yield* Current
  if (!current) return undefined
  return current.metadata ?? ({ cause: "dispose" } satisfies Metadata)
})

export * as SessionAbort from "./abort"
