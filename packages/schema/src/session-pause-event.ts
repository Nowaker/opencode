export * as SessionPauseEvent from "./session-pause-event"

import { Schema } from "effect"
import { define, inventory } from "./event"
import { NonNegativeInt, optional } from "./schema"
import { SessionID } from "./session-id"

/** Who asked for a pause, an unpause or a discard. Stored as sent. */
export interface Source extends Schema.Schema.Type<typeof Source> {}
export const Source = Schema.Struct({
  kind: Schema.Literals(["tui", "tool", "api"]),
  sessionID: optional(Schema.String),
  sessionTitle: optional(Schema.String),
  machine: optional(Schema.String),
  tool: optional(Schema.String),
  client: optional(Schema.String),
}).annotate({ identifier: "SessionPauseSource" })

export interface NoticeSource extends Schema.Schema.Type<typeof NoticeSource> {}
export const NoticeSource = Schema.Struct({
  ...Source.fields,
  /**
   * Who acted, as far as the engine has proof. A prompt that lifts a pause has `human` or `machine`, and only when
   * proven. A TUI action always has it, so that it differs from a notice an older engine wrote. It is written as
   * `unknown`, which does not mean that it was not a person, and changes once if the TUI measured the key or click: to
   * `human`, or to `untrusted` when tmux recorded that it did not come from a terminal of its own, as with `send-keys`
   * or typing through another tmux.
   */
  origin: optional(Schema.Literals(["human", "machine", "untrusted", "unknown"])),
}).annotate({ identifier: "SessionPauseNoticeSource" })

/** A prompt that arrived while the session was paused and waits for unpause. */
export interface Held extends Schema.Schema.Type<typeof Held> {}
export const Held = Schema.Struct({
  messageID: Schema.String,
  at: NonNegativeInt,
  /** The prompt's first text part `metadata.vibeterm`, copied as it was sent. */
  delivery: optional(Schema.Unknown),
}).annotate({ identifier: "SessionPauseHeld" })

/**
 * Meridian's terminal refusal when no Claude account can serve a request, as far as it reached opencode. Fields keep
 * Meridian's names. Inside a stream the Anthropic SDK keeps only the message, so `incident_id` is then read from the
 * message's trailing "(incident inc_...)" token, and the other Meridian fields are absent.
 */
export interface Refusal extends Schema.Schema.Type<typeof Refusal> {}
export const Refusal = Schema.Struct({
  /** `step_failed` is no refusal of Meridian's: a plugin asked to wait out another failure, for the reason in `message`. */
  code: Schema.Literals(["no_routable_account", "loaner_tier_unavailable", "step_failed"]),
  message: Schema.String,
  incident_id: optional(Schema.String),
  request_id: optional(Schema.String),
  /** Omitted when Meridian sent null: no reset is known. */
  reset_at: optional(Schema.String),
  profiles: optional(Schema.Array(Schema.Unknown)),
  /**
   * The route the refused step was sent on: what is refused is one provider and model (a pool, a CVP requirement,
   * a pinned account), not the session. A prompt naming another route is not held by the park. Absent in a park an
   * older build wrote, and once a person's pause took the park over: that one holds every route. Only a tier park
   * names the variant, and omits it when the step had none.
   */
  model: optional(Schema.Struct({ providerID: Schema.String, modelID: Schema.String, variant: optional(Schema.String) })),
  /**
   * The provider error opencode recorded for the failed step, before the step was dropped: its name and HTTP status.
   * A park an older build wrote holds the whole error, response body and headers included.
   */
  api_error: Schema.Unknown,
}).annotate({ identifier: "SessionPauseRefusal" })

/** An engine a pause names. */
const Engine = Schema.Struct({
  owner: Schema.String,
  pid: NonNegativeInt,
  host: Schema.String,
  /** Its Vibeterm machine identity, which survives hostname changes. */
  machineId: optional(Schema.String),
  /** Its process start time (epoch ms): a reused pid started at another time is another process. */
  startedAt: optional(NonNegativeInt),
  /** The same on Linux, as the kernel counts it: from this boot, so that setting the clock does not move it. */
  boot: optional(Schema.Struct({ id: Schema.String, startTicks: NonNegativeInt })),
})

/**
 * The durable pause of a session, stored in `session.metadata.pause`. `pending` while the current step still drains,
 * `paused` once the loop stopped at the step boundary; a `pending` pause with no running loop reads as paused.
 */
export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  at: NonNegativeInt,
  mode: Schema.Literal("soft"),
  state: Schema.Literals(["pending", "paused"]),
  source: Source,
  reason: optional(Schema.String),
  /** Epoch milliseconds. The caller's scheduler, not the engine, lifts this pause. */
  until: optional(NonNegativeInt),
  stoppedAt: optional(NonNegativeInt),
  /** When the engine ends this pause by itself. Without it only an unpause does. */
  resumeAt: optional(NonNegativeInt),
  /** The pause cut a turn between two steps. `stoppedAt` alone only says that a loop stopped, also one with nothing to do. */
  cutTurn: optional(Schema.Boolean),
  /** The ancestor session whose pause this one inherited. */
  root: optional(Schema.String),
  /**
   * The pause a person's pause took over. Subagents that inherited that one are moved to this pause one by one, so an
   * engine that stops halfway leaves some behind. The end of this pause releases those too.
   */
  replaced: optional(Schema.Struct({ at: NonNegativeInt, source: Source })),
  held: optional(Schema.Array(Held)),
  /** The refusal that parked the session: its step is dropped and runs again on unpause. */
  error: optional(Refusal),
  /**
   * Set on a pause written after a resubmitted subagent input lost its engine. `never-dispatched` and `source-changed`
   * were never sent and can be sent again; `outcome-unknown` may already have run, so it is never sent again.
   */
  recovery: optional(Schema.Literals(["never-dispatched", "outcome-unknown", "source-changed"])),
  /**
   * The engine whose subagent loop waits in this pause for an unpause. An unpause served elsewhere leaves the turn to
   * that engine while it lives, and resumes it itself once that engine is gone.
   */
  waiter: optional(Engine),
  /**
   * While `state` is `pending`: the engine that runs the step. Once that one is gone without having stopped, nothing
   * runs in the session. Absent in the record of an older engine, of which that cannot be told.
   */
  runner: optional(Engine),
}).annotate({ identifier: "SessionPause" })

export const Updated = define({
  type: "session.pause.updated",
  schema: {
    sessionID: SessionID,
    pause: Schema.NullOr(Info),
  },
})

/** An unpause started the loop that answers the prompts held while paused. */
export const Released = define({
  type: "session.pause.released",
  schema: {
    sessionID: SessionID,
    held: Schema.Array(Held),
  },
})

export const Definitions = inventory(Updated, Released)
