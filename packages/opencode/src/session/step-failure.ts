import { SessionV1 } from "@opencode-ai/core/v1/session"
import type { StepFailure as Failure, StepFailureDecision as Decision, StepRetry } from "@opencode-ai/plugin"
import { Cause, Effect, Option, Schema } from "effect"
import { Plugin } from "@/plugin"
import { NonNegativeInt } from "@opencode-ai/core/schema"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { SessionPause } from "./pause"

/*
 * What a plugin wants done about a step that failed for good: wait and try it again, or go on with another model. The
 * plugin knows the errors; this module only asks it, and takes no answer that opencode could not carry out.
 */

/** Models in a row a turn may be moved to without a step that ends whole: a plugin must not send it round in a circle. */
export const REROUTE_LIMIT = 4
// The turn stands still meanwhile, and a plugin that hangs must not hold it.
const ANSWER_LIMIT = "15 seconds"

const Reason = Schema.NonEmptyString
const decode = Schema.decodeUnknownOption(Schema.Union([
  Schema.Struct({ kind: Schema.Literal("wait"), until: Schema.optional(NonNegativeInt), reason: Reason }),
  Schema.Struct({
    kind: Schema.Literal("reroute"),
    model: Schema.Struct({ providerID: ProviderV2.ID, modelID: ModelV2.ID, variant: Schema.optional(Schema.String) }),
    reason: Reason,
  }),
]))

export type Answer = Effect.Success<ReturnType<typeof ask>>

/** The plugin's decision, or none: also when it throws, hangs or answers with something else than a decision. */
export const ask = Effect.fn("StepFailure.ask")(function* (plugin: Plugin.Interface, failure: Failure) {
  const output: { decision?: Decision } = {}
  // A copy: the same error is stored and published if the plugin decides nothing.
  const answered = yield* Effect.suspend(() => plugin.trigger("experimental.session.step.failed", structuredClone(failure), output)).pipe(
    Effect.timeout(ANSWER_LIMIT),
    Effect.as(true),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning("plugin did not decide on a failed step", {
            "session.id": failure.sessionID, cause: Cause.pretty(cause),
          }).pipe(Effect.as(false))),
    Effect.orDie,
  )
  // One that failed or came too late may have left half an answer.
  if (!answered || output.decision === undefined) return undefined
  const decision = Option.getOrUndefined(decode(output.decision))
  if (!decision) yield* Effect.logWarning("plugin's decision on a failed step is malformed", { "session.id": failure.sessionID })
  return decision
})

/** Why a plugin puts off the try whose time has come, or none: also when it throws or hangs, or a wait could last for good. */
export const postponed = Effect.fn("StepFailure.postponed")(function* (plugin: Plugin.Interface, retry: StepRetry) {
  const output: { postpone?: string } = {}
  return yield* plugin.trigger("experimental.session.step.retry", retry, output).pipe(
    Effect.timeout(ANSWER_LIMIT),
    Effect.map(() => (typeof output.postpone === "string" && output.postpone ? output.postpone : undefined)),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning("plugin did not say whether to try a failed step again", {
            "session.id": retry.sessionID, cause: Cause.pretty(cause),
          }).pipe(Effect.as(undefined))),
    Effect.orDie,
  )
})

/** What the pause keeps of a failure it waits out. */
export function refusal(error: { readonly name: string; readonly data?: unknown }, reason: string): SessionPause.Refusal {
  return { code: SessionPause.STEP_FAILED_CODE, message: reason, api_error: SessionPause.errorSummary(error) }
}

/** When the newest step was over that did not break off: what failed since then failed in a row. */
export function lastStepAt(messages: readonly SessionV1.WithParts[]) {
  return messages.reduce<number | undefined>((latest, { info, parts }) => {
    if (info.role !== "assistant" || !info.finish || info.error || parts.some((part) => part.type === "retry")) return latest
    return Math.max(latest ?? 0, info.time.completed ?? info.time.created)
  }, undefined)
}

export * as StepFailure from "./step-failure"
