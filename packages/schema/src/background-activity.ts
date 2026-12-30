export * as BackgroundActivityEvent from "./background-activity"

import { Schema } from "effect"
import { define, inventory } from "./event"
import { NonNegativeInt, optional } from "./schema"
import { SessionID } from "./session-id"

/** What an item's result does to the session: starts a turn, or waits to be read with the next message. */
export type Wake = Schema.Schema.Type<typeof Wake>
export const Wake = Schema.Literals(["turn", "queue"]).annotate({ identifier: "BackgroundWake" })

/** Something that runs for a session outside its turn: a background command, a subagent, a monitor. */
export interface Item extends Schema.Schema.Type<typeof Item> {}
export const Item = Schema.Struct({
  id: Schema.String,
  /** The tool that started it. */
  tool: Schema.String,
  /** Its description or command. */
  title: Schema.String,
  /** The session it runs in, for a subagent that has one. */
  childSessionID: optional(SessionID),
  /** Names the current run of that session. A continued subagent keeps its ID, so a stop can say which run it means. */
  run: optional(Schema.String),
  startedAt: NonNegativeInt,
  endedAt: optional(NonNegativeInt),
  /** An ended item is listed only until the model has read its result. */
  status: Schema.Literals(["running", "paused", "completed", "failed", "cancelled"]),
  /** Why it is in this status, such as the reason of a pause. */
  note: optional(Schema.String),
  /** Absent when nobody delivers its result, so there is nothing to choose. */
  wake: optional(Wake),
  /** Its result was handed over with this `wake`, which no longer changes. */
  wakeFixed: optional(Schema.Boolean),
  /** The message that carries its result, once that is stored in the session. */
  resultMessageID: optional(Schema.String),
  /** A queued item whose failure starts a turn all the same. */
  failureStartsTurn: optional(Schema.Boolean),
}).annotate({ identifier: "BackgroundItem" })

/** What a switch really did. `late`: the result had already reached the session, and `wake` is how it did. */
export interface Switched extends Schema.Schema.Type<typeof Switched> {}
export const Switched = Schema.Struct({ wake: Wake, late: Schema.Boolean }).annotate({
  identifier: "BackgroundWakeSwitched",
})

/** The session's background items changed, or the model may have read a result they wait for; list them again. */
export const Changed = define({
  type: "session.background.changed",
  schema: { sessionID: SessionID },
})

export const Definitions = inventory(Changed)
