export * as BackgroundActivity from "./activity"

import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { MessageTable } from "@opencode-ai/core/session/sql"
import { BackgroundActivityEvent } from "@opencode-ai/schema/background-activity"
import { and, eq, gt, sql } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Plugin } from "@/plugin"
import { MessageV2 } from "@/session/message-v2"
import { SessionPrompt } from "@/session/prompt"
import { MessageID, type SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { ShellID } from "@/tool/shell/id"
import { ShellJobRecord } from "@/tool/shell/job-record"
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
    const sessions = yield* Session.Service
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

    const resultOf = (sessionID: SessionID, messageID: string) =>
      MessageV2.get({ sessionID, messageID: MessageID.make(messageID) }).pipe(
        Effect.provideService(Database.Service, { db }),
        Effect.map(({ info }) => (info.role === "user" ? info : undefined)),
        Effect.catchTag("NotFoundError", () => Effect.succeed(undefined)),
      )

    const list = Effect.fn("BackgroundActivity.list")(function* (sessionID: SessionID) {
      const commands = (yield* Effect.forEach(
        (yield* jobs.list()).filter(
          (job) =>
            job.type === ShellID.ToolID &&
            (job.status === "running" || job.status === "cancelled") &&
            job.metadata?.background === true &&
            job.metadata.parentSessionId === sessionID,
        ),
        Effect.fnUntraced(function* (job) {
          const record = yield* ShellJobRecord.find(job.id)
          // A command that may outlive its opencode can run on for a while after its job was cancelled.
          if (job.status === "cancelled" && record?.state !== "stopping") return []
          const item: BackgroundActivityEvent.Item = {
            id: job.id,
            tool: job.type,
            title: job.title ?? "",
            // The job of a command followed again after a restart began with that restart.
            startedAt: record?.startedAt ?? job.started_at,
            status: "running",
          }
          return [item]
        }),
      )).flat()
      const output = yield* plugin.trigger("background.list", { sessionID }, { items: commands })
      const items = output.items.filter(isItem)
      if (items.length < output.items.length)
        yield* Effect.logWarning("a plugin listed malformed background items", {
          sessionID,
          dropped: output.items.length - items.length,
        })
      const unread = yield* Effect.filter(items, (item) =>
        item.resultMessageID === undefined
          ? Effect.succeed(true)
          : isRead(sessionID, item.resultMessageID).pipe(Effect.map((read) => !read)),
      )
      return yield* Effect.forEach(unread, (item) =>
        item.wake !== "queue" || item.resultMessageID === undefined
          ? Effect.succeed(item)
          : resultOf(sessionID, item.resultMessageID).pipe(
              Effect.map((result) => (result && result.noReply !== true ? { ...item, wake: "turn" as const } : item)),
            ),
      )
    })

    const changed = Effect.fn("BackgroundActivity.changed")(function* (sessionID: SessionID) {
      yield* events.publish(BackgroundActivityEvent.Changed, { sessionID })
    })

    const setWake: Interface["setWake"] = Effect.fn("BackgroundActivity.setWake")(function* (input) {
      const item = (yield* list(input.sessionID)).find((item) => item.id === input.id)
      if (item?.wake && item.resultMessageID !== undefined) {
        if (input.wake === "queue") return { wake: item.wake, late: item.wake === "turn" }
        const send = prompt.sendNow(input.sessionID).pipe(
          Effect.as("sent" as const),
          Effect.catchTag("SessionSendNowRefusedError", (error) =>
            error.reason === "busy" || error.reason === "empty" ? Effect.succeed(error.reason) : Effect.fail(error),
          ),
        )
        const outcome = yield* send
        if (outcome === "busy") {
          // The running turn may be in its last step, which leaves notes for the next turn, so this is no note anymore.
          const result = yield* resultOf(input.sessionID, item.resultMessageID)
          if (result) {
            const { noReply: _note, ...asked } = result
            yield* sessions.updateMessage(asked)
          }
          // That turn may have ended meanwhile.
          yield* send
        }
        // With nothing left unread, a turn already read it.
        const late = outcome === "empty"
        yield* changed(input.sessionID)
        return { wake: "turn", late }
      }
      const unanswered: { wake?: BackgroundActivityEvent.Wake; late?: boolean } = {}
      const output = yield* plugin.trigger("background.wake", input, unanswered)
      if (output.wake === undefined) return
      // For whoever follows the command after a restart. One that ended meanwhile has no use for it.
      const wake = output.wake
      if (item?.tool === ShellID.ToolID && item.status === "running")
        yield* Effect.try({ try: () => ShellJobRecord.setWake(input.id, wake), catch: (error) => error }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("what a command's result does could not be stored for a restart", { id: input.id, error }),
          ),
        )
      yield* changed(input.sessionID)
      return { wake: output.wake, late: output.late === true }
    })

    return Service.of({ list, setWake, changed })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [BackgroundJob.node, Plugin.node, EventV2Bridge.node, SessionPrompt.node, Session.node, Database.node],
})
