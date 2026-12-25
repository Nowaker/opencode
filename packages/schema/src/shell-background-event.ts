export * as ShellBackgroundEvent from "./shell-background-event"

import { Schema } from "effect"
import { define, inventory } from "./event"
import { NonNegativeInt, optional } from "./schema"
import { SessionID } from "./session-id"

/** What a command's result does to its session: start a turn, the default, or wait for the session's next message. */
export const Wake = Schema.Literals(["turn", "queue"])
export type Wake = typeof Wake.Type

/** A bash command now running in the background, or one an earlier opencode started that this one follows from here on. */
export const Started = define({
  type: "shell.background.started",
  schema: {
    sessionID: SessionID,
    messageID: Schema.String,
    callID: Schema.String,
    id: Schema.String,
    command: Schema.String,
    outputPath: Schema.String,
    reason: Schema.Literals(["requested", "timeout", "user"]),
    /** The longest it may run, counted from its start, or null for no limit. */
    timeoutMs: Schema.NullOr(NonNegativeInt),
    cancelToolReceipt: optional(Schema.Literal(1)),
    startedAt: optional(NonNegativeInt),
    wake: optional(Wake),
  },
})

/** This background command keeps running when its opencode ends; the next one to open its session follows it again. */
export const Kept = define({
  type: "shell.background.kept",
  schema: {
    sessionID: SessionID,
    id: Schema.String,
  },
})

const lineBatch = {
  sequence: Schema.Int,
  lines: Schema.Array(Schema.String),
  suppressed: NonNegativeInt,
}

export const Lines = define({
  type: "shell.background.lines",
  schema: {
    sessionID: SessionID,
    id: Schema.String,
    outputPath: Schema.String,
    ...lineBatch,
  },
})

/**
 * A background bash command ended. `output` is the tail of what it printed; the whole output is in `outputPath`. "lost":
 * it no longer runs and nothing can say how it ended; with `neverStarted`, nothing of it ever ran. An exit whose opencode died right after publishing it is published
 * again by the next one, under the same `id`.
 */
export const Exited = define({
  type: "shell.background.exited",
  schema: {
    sessionID: SessionID,
    id: Schema.String,
    command: Schema.String,
    status: Schema.Literals(["completed", "failed", "timeout", "cancelled", "lost"]),
    reportedBy: optional(Schema.Literal("background_cancel")),
    exitCode: optional(Schema.Int),
    neverStarted: optional(Schema.Literal(true)),
    durationMs: NonNegativeInt,
    /** When it ended, which can be long before a session that was closed hears of it. */
    endedAt: optional(NonNegativeInt),
    wake: optional(Wake),
    outputPath: Schema.String,
    output: Schema.String,
    finalLines: optional(Schema.Struct(lineBatch)),
  },
})

export const Definitions = inventory(Started, Kept, Lines, Exited)
