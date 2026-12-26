import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Effect } from "effect"
import { isRecord } from "@/util/record"
import { LiveEvents } from "./live-events"
import type { Session } from "./session"

/*
 * A tool result can end the turn (`endTurn`), as the model's own final answer would. The step's message then finishes
 * with `stop`, and the call is marked as the one that ended it: a `stop` with any other tool call still owes the model
 * that call's result. Both the request and the mark sit in `metadata.engine`, which is the engine's own, so they survive
 * a restart. The request is stored with the result itself: an engine that dies right after it leaves enough for the next
 * one to end the turn instead of asking the model again.
 */

function engineOf(part: SessionV1.ToolPart) {
  if (part.state.status !== "completed") return undefined
  const engine: unknown = part.state.metadata.engine
  return isRecord(engine) ? engine : undefined
}

/** Whether this call ended its turn, so nothing waits for its result. */
export function ended(part: SessionV1.ToolPart) {
  return engineOf(part)?.endedTurn === true
}

/** What a tool, or a plugin after it, says of a call, without the two keys that only the engine sets. */
export function toolMetadata(metadata: Record<string, any>): Record<string, any> {
  const engine: unknown = metadata.engine
  if (!isRecord(engine) || !("endTurn" in engine || "endedTurn" in engine)) return metadata
  const { endTurn: _endTurn, endedTurn: _endedTurn, ...own } = engine
  return { ...metadata, engine: own }
}

/** The metadata a completed call is stored with: the tool's own, what the engine kept there, and a request to end the turn. */
export function resultMetadata(
  output: { readonly metadata: Record<string, any>; readonly endTurn?: boolean },
  engine: unknown,
): Record<string, any> {
  const metadata = toolMetadata(output.metadata)
  if (engine === undefined && !output.endTurn) return metadata
  return { ...metadata, engine: { ...(isRecord(engine) && engine), ...(output.endTurn && { endTurn: true }) } }
}

/**
 * The call whose result asked to end the turn, if that has not happened yet. Next to another call the request is ignored,
 * because the model has to see that call's result. Calls the provider ran itself do not count: their results are in the
 * step already.
 */
export function requested(parts: readonly SessionV1.Part[]) {
  const calls = parts.filter(
    (part): part is SessionV1.ToolPart => part.type === "tool" && !part.metadata?.providerExecuted,
  )
  const call = calls[0]
  return calls.length === 1 && call && engineOf(call)?.endTurn === true && !ended(call) ? call : undefined
}

/** Ends the turn at `message` with `call`. The mark and the finish are stored together, as neither means anything alone. */
export const settle = Effect.fnUntraced(function* (input: {
  readonly sessions: Session.Interface
  readonly message: SessionV1.Assistant
  readonly call: SessionV1.ToolPart
}) {
  const { sessions, message, call } = input
  if (call.state.status !== "completed") return
  const { state } = call
  const { db } = yield* Database.Service
  const live = yield* LiveEvents.Service
  yield* live.guard(
    message.sessionID,
    DatabaseTransaction.batch(
      db,
      Effect.gen(function* () {
        yield* sessions.updatePart({
          ...call,
          state: { ...state, metadata: { ...state.metadata, engine: { ...state.metadata.engine, endedTurn: true } } },
        })
        yield* sessions.updateMessage({
          ...message,
          finish: "stop",
          time: { ...message.time, completed: message.time.completed ?? Date.now() },
        })
      }),
    ).pipe(Effect.catchTag("SqlError", Effect.die)),
  )
})

export * as TurnEnd from "./turn-end"
