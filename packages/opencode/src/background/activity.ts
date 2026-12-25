export * as BackgroundActivity from "./activity"

import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { BackgroundActivityEvent } from "@opencode-ai/schema/background-activity"
import { Context, Effect, Layer, Schema } from "effect"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Plugin } from "@/plugin"
import type { SessionID } from "@/session/schema"
import { ShellID } from "@/tool/shell/id"
import { BackgroundJob } from "./job"

export interface Interface {
  /** What runs for the session outside its turn: its own commands and whatever plugins run. */
  readonly list: (sessionID: SessionID) => Effect.Effect<BackgroundActivityEvent.Item[]>
  /** Asks an item's owner to change what its result does. Undefined when no owner knows the item. */
  readonly setWake: (input: {
    sessionID: SessionID
    id: string
    wake: BackgroundActivityEvent.Wake
  }) => Effect.Effect<BackgroundActivityEvent.Switched | undefined>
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
      return items
    })

    const changed = Effect.fn("BackgroundActivity.changed")(function* (sessionID: SessionID) {
      yield* events.publish(BackgroundActivityEvent.Changed, { sessionID })
    })

    const setWake: Interface["setWake"] = Effect.fn("BackgroundActivity.setWake")(function* (input) {
      const output = yield* plugin.trigger("background.wake", input, {})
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
  deps: [BackgroundJob.node, Plugin.node, EventV2Bridge.node],
})
