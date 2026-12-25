export * as BackgroundActivity from "./activity"

import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { MessageTable } from "@opencode-ai/core/session/sql"
import { BackgroundActivityEvent } from "@opencode-ai/schema/background-activity"
import { and, eq, gt, sql } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Plugin } from "@/plugin"
import { SessionPrompt } from "@/session/prompt"
import { MessageID, type SessionID } from "@/session/schema"
import { ShellID } from "@/tool/shell/id"
import { BackgroundJob } from "./job"

export interface Interface {
  /** What runs for the session outside its turn: its own commands and whatever plugins run. */
  readonly list: (sessionID: SessionID) => Effect.Effect<BackgroundActivityEvent.Item[]>
  /**
   * Changes what an item's result does: its owner's to change until the result is stored in the session, and a turn to
   * start from then on. Undefined when no owner knows the item.
   */
  readonly setWake: (input: {
    sessionID: SessionID
    id: string
    wake: BackgroundActivityEvent.Wake
  }) => Effect.Effect<
    BackgroundActivityEvent.Switched | undefined,
    Effect.Error<ReturnType<SessionPrompt.Interface["sendNow"]>>
  >
  /** Tells viewers to list the session's items again. */
  readonly changed: (sessionID: SessionID) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/BackgroundActivity") {}

const isItem = Schema.is(BackgroundActivityEvent.Item)

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const jobs = yield* BackgroundJob.Service
    const plugin = yield* Plugin.Service
    const events = yield* EventV2Bridge.Service
    const prompt = yield* SessionPrompt.Service
    const { db } = yield* Database.Service

    // Any step that began after the result was stored had it in its input.
    const isRead = (sessionID: SessionID, messageID: string) =>
      db
        .select({ id: MessageTable.id })
        .from(MessageTable)
        .where(
          and(
            eq(MessageTable.session_id, sessionID),
            gt(MessageTable.id, MessageID.make(messageID)),
            sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
          ),
        )
        .limit(1)
        .all()
        .pipe(
          Effect.orDie,
          Effect.map((rows) => rows.length > 0),
        )

    const list = Effect.fn("BackgroundActivity.list")(function* (sessionID: SessionID) {
      const commands = (yield* jobs.list())
        .filter(
          (job) =>
            job.type === ShellID.ToolID &&
            job.status === "running" &&
            job.metadata?.background === true &&
            job.metadata.parentSessionId === sessionID,
        )
        .map(
          (job): BackgroundActivityEvent.Item => ({
            id: job.id,
            tool: job.type,
            title: job.title ?? "",
            startedAt: job.started_at,
            status: "running",
          }),
        )
      const output = yield* plugin.trigger("background.list", { sessionID }, { items: commands })
      const items = output.items.filter(isItem)
      if (items.length < output.items.length)
        yield* Effect.logWarning("a plugin listed malformed background items", {
          sessionID,
          dropped: output.items.length - items.length,
        })
      return yield* Effect.filter(items, (item) =>
        item.resultMessageID === undefined
          ? Effect.succeed(true)
          : isRead(sessionID, item.resultMessageID).pipe(Effect.map((read) => !read)),
      )
    })

    const changed = Effect.fn("BackgroundActivity.changed")(function* (sessionID: SessionID) {
      yield* events.publish(BackgroundActivityEvent.Changed, { sessionID })
    })

    const setWake: Interface["setWake"] = Effect.fn("BackgroundActivity.setWake")(function* (input) {
      const item = (yield* list(input.sessionID)).find((item) => item.id === input.id)
      if (item?.wake && item.resultMessageID !== undefined) {
        if (input.wake === "queue") return { wake: item.wake, late: item.wake === "turn" }
        const late = yield* prompt.sendNow(input.sessionID).pipe(
          Effect.as(false),
          Effect.catchTag("SessionSendNowRefusedError", (error) => {
            // The running turn reads it at its next step; with nothing left unread, one already has.
            if (error.reason === "busy" || error.reason === "empty") return Effect.succeed(error.reason === "empty")
            return Effect.fail(error)
          }),
        )
        yield* changed(input.sessionID)
        return { wake: "turn", late }
      }
      const unanswered: { wake?: BackgroundActivityEvent.Wake; late?: boolean } = {}
      const output = yield* plugin.trigger("background.wake", input, unanswered)
      if (output.wake === undefined) return
      yield* changed(input.sessionID)
      return { wake: output.wake, late: output.late === true }
    })

    return Service.of({ list, setWake, changed })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [BackgroundJob.node, Plugin.node, EventV2Bridge.node, SessionPrompt.node, Database.node],
})
