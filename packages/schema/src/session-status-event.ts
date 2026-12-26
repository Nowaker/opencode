export * as SessionStatusEvent from "./session-status-event"

import { Schema } from "effect"
import { optional } from "./schema"
import { Event } from "./event"
import { NonNegativeInt } from "./schema"
import { SessionID } from "./session-id"
import { SessionPauseEvent } from "./session-pause-event"

// A paused session keeps its status type; `paused` says it holds its wakes until unpause.
const paused = optional(SessionPauseEvent.Info)

/** The running turn was asked to finish and give up its slot. Gone once that turn ends or somebody cancels it. */
export interface WindDown extends Schema.Schema.Type<typeof WindDown> {}
export const WindDown = Schema.Struct({
  at: NonNegativeInt,
  source: SessionPauseEvent.Source,
  reason: optional(Schema.String),
}).annotate({ identifier: "SessionWindDown" })
const windDown = optional(WindDown)

// One open piece of work: `name` is `component.operation` (`snapshot.track`, `llm.wait`), `since` its start in epoch ms.
export const StageNode = Schema.Struct({
  name: Schema.String,
  detail: optional(Schema.String),
  since: NonNegativeInt,
}).annotate({ identifier: "SessionStageNode" })
export type StageNode = Schema.Schema.Type<typeof StageNode>

// What a busy session is doing right now: `path` runs from the outermost open work to the innermost, `also` lists
// other work running at the same time (a background snapshot beside the model request).
// The latest time the process's event loop was blocked during the innermost work: when it ended (`at`, epoch ms), for
// how long, and the work that held it (`sqlite.query select message · ... < http.request ...`).
export const StageBlock = Schema.Struct({
  at: NonNegativeInt,
  ms: NonNegativeInt,
  by: Schema.String,
}).annotate({ identifier: "SessionStageBlock" })
export type StageBlock = Schema.Schema.Type<typeof StageBlock>

export const Stage = Schema.Struct({
  path: Schema.Array(StageNode),
  also: optional(Schema.Array(StageNode)),
  blocked: optional(StageBlock),
}).annotate({ identifier: "SessionStage" })
export type Stage = Schema.Schema.Type<typeof Stage>

const stage = optional(Stage)

export const Info = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("idle"),
    paused,
  }),
  Schema.Struct({
    type: Schema.Literal("retry"),
    attempt: NonNegativeInt,
    message: Schema.String,
    action: optional(
      Schema.Struct({
        reason: Schema.String,
        provider: Schema.String,
        title: Schema.String,
        message: Schema.String,
        label: Schema.String,
        link: optional(Schema.String),
      }),
    ),
    next: NonNegativeInt,
    paused,
    windDown,
    stage,
  }),
  Schema.Struct({
    type: Schema.Literal("busy"),
    paused,
    windDown,
    stage,
  }),
]).annotate({ identifier: "SessionStatus" })
export type Info = Schema.Schema.Type<typeof Info>

export const Status = Event.define({
  type: "session.status",
  schema: {
    sessionID: SessionID,
    status: Info,
  },
})

// deprecated
export const Idle = Event.define({
  type: "session.idle",
  schema: {
    sessionID: SessionID,
  },
})

export const Definitions = Event.inventory(Status, Idle)
