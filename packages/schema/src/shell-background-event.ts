export * as ShellBackgroundEvent from "./shell-background-event"

import { Schema } from "effect"
import { define, inventory } from "./event"
import { NonNegativeInt, optional } from "./schema"
import { SessionID } from "./session-id"

/** What a command's result does to its session: start a turn, the default, or wait for the session's next message. */
export const Wake = Schema.Literals(["turn", "queue"])
export type Wake = typeof Wake.Type

/** What runs in the background: a bash command, or with `tool` another tool's call that took too long to wait for. */
const work = {
  /** The tool, when it is not bash. `command` then says what it was asked. */
  tool: optional(Schema.String),
  /** What names the call to a person, such as its description or an address. Absent for bash: its command does. */
  title: optional(Schema.String),
  /** When it began, in milliseconds since the epoch. */
  startedAt: optional(NonNegativeInt),
}

/**
 * Work now running in the background, or a bash command an earlier opencode started that this one follows from here on.
 * `outputPath` is empty when its output is only known at its end.
 */
export const Started = define({
  type: "shell.background.started",
  schema: {
    sessionID: SessionID,
    messageID: Schema.String,
    callID: Schema.String,
    id: Schema.String,
    command: Schema.String,
    ...work,
    outputPath: Schema.String,
    /** `time`: it ran for `tool_background.after`. `stopped`: a person ended the turn while it was changing something. */
    reason: Schema.Literals(["requested", "timeout", "user", "message", "time", "stopped"]),
    /** The longest it may run, counted from its start, or null for no limit. */
    timeoutMs: Schema.NullOr(NonNegativeInt),
    cancelToolReceipt: optional(Schema.Literal(1)),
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
 * Background work ended. `output` is the tail of what it put out; the whole output is in `outputPath`, if it has one.
 * "lost": a command no longer runs and nothing can say how it ended; with `neverStarted`, nothing of it ever ran. An exit
 * whose opencode died right after publishing it is published
 * again by the next one, under the same `id`.
 */
export const Exited = define({
  type: "shell.background.exited",
  schema: {
    sessionID: SessionID,
    id: Schema.String,
    command: Schema.String,
    ...work,
    /** `unknown`: nothing waited for its end, so it may have done its work. */
    status: Schema.Literals(["completed", "failed", "timeout", "cancelled", "lost", "unknown"]),
    /** The turn was stopped while it ran, so its end must not start another one. */
    turnStopped: optional(Schema.Boolean),
    reportedBy: optional(Schema.Literal("background_cancel")),
    exitCode: optional(Schema.Int),
    neverStarted: optional(Schema.Literal(true)),
    durationMs: NonNegativeInt,
    /** When it ended, which can be long before a session that was closed hears of it. */
    endedAt: optional(NonNegativeInt),
    wake: optional(Wake),
    outputPath: Schema.String,
    output: Schema.String,
    /** `output` is not all of it. */
    outputCut: optional(Schema.Boolean),
    finalLines: optional(Schema.Struct(lineBatch)),
  },
})

export const Definitions = inventory(Started, Kept, Lines, Exited)
