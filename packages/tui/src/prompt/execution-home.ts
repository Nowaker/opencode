import { Schema } from "effect"

/*
 * The engine refuses a prompt, command or shell run on a copy of a session whose execution home is another
 * machine with a typed 409 body. A refusal whose home could not be confirmed is `ambiguous-session-authority`, with
 * no home. Both are the server's final answer: nothing was stored.
 */
const Elsewhere = Schema.Struct({
  code: Schema.Literal("execution-home-elsewhere"),
  sessionId: Schema.String,
  machineId: Schema.String,
  machine: Schema.NullOr(Schema.String),
  hostname: Schema.NullOr(Schema.String),
  message: Schema.String,
})
const Unconfirmed = Schema.Struct({
  code: Schema.Literal("ambiguous-session-authority"),
  sessionId: Schema.String,
  message: Schema.String,
})
const isDivergence = Schema.is(Schema.Union([Elsewhere, Unconfirmed]))

export type ExecutionHomeDivergence = typeof Elsewhere.Type | typeof Unconfirmed.Type

/** The refusal body itself, not a copy, so whoever consumes it sees every field the engine sent. */
export function executionHomeDivergence(error: unknown): ExecutionHomeDivergence | undefined {
  return isDivergence(error) ? error : undefined
}

/** What a person who typed the refused prompt is told: where the session runs, and how to move it here. */
export function divergenceNotice(refusal: ExecutionHomeDivergence, restored: string) {
  const move = `To run it here, move the session here with vt-transfer-session ${refusal.sessionId} or the vibeterm_transfer_session tool.`
  if (!("machineId" in refusal))
    return `Not sent - ${restored}. This session's execution home could not be confirmed, and sending here could make its history diverge. ${move}`
  return `Not sent - ${restored}. This session's execution home is ${home(refusal)}; sending here would make its history diverge. ${move}`
}

function home(refusal: typeof Elsewhere.Type) {
  if (refusal.machine && refusal.hostname && refusal.machine !== refusal.hostname)
    return `${refusal.machine} (${refusal.hostname})`
  return refusal.machine ?? refusal.hostname ?? refusal.machineId
}
