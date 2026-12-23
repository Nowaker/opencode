export * as TuiEvent from "./tui-event"

import { Effect, Option, Schema } from "effect"
import { optional } from "./schema"
import { Event } from "./event"
import { PositiveInt } from "./schema"
import { SessionID } from "./session-id"

const DEFAULT_TOAST_DURATION = 5000

export const PromptAppend = Event.define({ type: "tui.prompt.append", schema: { text: Schema.String } })

export const CommandExecute = Event.define({
  type: "tui.command.execute",
  schema: {
    command: Schema.Union([
      Schema.Literals([
        "session.list",
        "session.new",
        "session.share",
        "session.interrupt",
        "session.compact",
        "session.page.up",
        "session.page.down",
        "session.line.up",
        "session.line.down",
        "session.half.page.up",
        "session.half.page.down",
        "session.first",
        "session.last",
        "prompt.clear",
        "prompt.submit",
        "agent.cycle",
      ]),
      Schema.String,
    ]),
  },
})

export const ToastPart = Schema.Union([
  Schema.String,
  Schema.Struct({
    agent: Schema.String.annotate({ description: "Exact agent name, drawn as the TUI is set to draw agent names" }),
    before: optional(Schema.String).annotate({ description: "Text before the name, dropped with it" }),
    after: optional(Schema.String).annotate({ description: "Text after the name, dropped with it" }),
  }),
])
export type ToastPart = typeof ToastPart.Type

export const ToastShow = Event.define({
  type: "tui.toast.show",
  schema: {
    title: optional(Schema.String),
    message: Schema.String,
    // Unreadable parts are dropped rather than refusing the toast: `message` always says the same in full.
    parts: optional(
      Schema.Array(ToastPart).pipe(Schema.catchDecoding(() => Effect.succeed(Option.some<ToastPart[]>([])))),
    ).annotate({
      description:
        "The message again, split where it names agents, for a TUI that can shorten or hide them. Anything else shows the message, which must be complete on its own",
    }),
    variant: Schema.Literals(["info", "success", "warning", "error"]),
    duration: PositiveInt.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_TOAST_DURATION))).annotate({
      description: "Duration in milliseconds",
    }),
  },
})

export const SessionSelect = Event.define({
  type: "tui.session.select",
  schema: {
    sessionID: SessionID.annotate({ description: "Session ID to navigate to" }),
  },
})

export const Definitions = Event.inventory(PromptAppend, CommandExecute, ToastShow, SessionSelect)
