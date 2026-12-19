// Opencode publish boundary for core events. Attach routed instance location
// so direct EventV2 consumers can isolate directory/workspace streams.
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { InstanceRef, WorkspaceRef } from "@/effect/instance-ref"
import { GlobalBus } from "@/bus/global"
import { EventV2 } from "@opencode-ai/core/event"
import { Location } from "@opencode-ai/core/location"
import { Project } from "@opencode-ai/core/project"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { Context, Effect, Layer } from "effect"
import { LiveEvents } from "@/session/live-events"
import { isRecord } from "@/util/record"

export class Service extends Context.Service<Service, EventV2.Interface>()("@opencode/EventV2Bridge") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2.Service
    const live = yield* LiveEvents.Service

    const publish: EventV2.Interface["publish"] = (definition, data, options) => {
      const work = Effect.gen(function* () {
        const payload = withoutLocalRoute(definition.type, data)
        if (options?.location) return yield* events.publish(definition, payload, options)
        const ctx = yield* InstanceRef
        if (!ctx) return yield* events.publish(definition, payload, options)
        const workspaceID = yield* WorkspaceRef
        return yield* events.publish(definition, payload, {
          ...options,
          location: new Location.Info({
            directory: AbsolutePath.make(ctx.directory),
            ...(workspaceID ? { workspaceID } : {}),
            project: { id: Project.ID.make(ctx.project.id), directory: AbsolutePath.make(ctx.worktree) },
          }),
        })
      })
      return isRecord(data) && typeof data.sessionID === "string" ? live.guard(data.sessionID, work) : work
    }

    const unsubscribe = yield* events.listen((event) =>
      Effect.gen(function* () {
        live.capture(event)
        const ctx = yield* InstanceRef
        const workspaceID = (yield* WorkspaceRef) ?? event.location?.workspaceID
        GlobalBus.emit("event", {
          directory: event.location?.directory ?? ctx?.directory,
          project: ctx?.project.id,
          workspace: workspaceID,
          payload: { id: event.id, type: event.type, properties: event.data },
        })
        if (event.durable === undefined) return
        GlobalBus.emit("event", {
          directory: event.location?.directory ?? ctx?.directory,
          project: ctx?.project.id,
          workspace: workspaceID,
          payload: {
            type: "sync",
            syncEvent: {
              id: event.id,
              type: EventV2.versionedType(event.type, event.durable.version),
              seq: event.durable.seq,
              aggregateID: event.durable.aggregateID,
              data: event.data,
            },
          },
        })
      }),
    )
    yield* Effect.addFinalizer(() => unsubscribe)

    return Service.of({ ...events, publish })
  }),
)

function withoutLocalRoute<A>(type: string, data: A): A {
  if (type !== "session.updated" && type !== "session.created") return data
  if (!isRecord(data) || !isRecord(data.info) || !isRecord(data.info.metadata) || !Object.hasOwn(data.info.metadata, "turnRoute"))
    return data
  const wire = structuredClone(data)
  if (isRecord(wire.info) && isRecord(wire.info.metadata)) delete wire.info.metadata.turnRoute
  return wire
}

export const node = LayerNode.make({ service: Service, layer: layer, deps: [EventV2.node, LiveEvents.node] })

export * as EventV2Bridge from "./event-v2-bridge"
