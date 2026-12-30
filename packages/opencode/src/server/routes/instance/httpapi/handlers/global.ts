import { Config } from "@/config/config"
import { Busy } from "@/busy"
import { OwnerQuiescence } from "@/owner/quiescence"
import { ConflictError } from "../errors"
import { GlobalBus, type GlobalEvent as GlobalBusEvent } from "@/bus/global"
import { EventV2 } from "@opencode-ai/core/event"
import { Installation } from "@/installation"
import { disposeAllInstancesAndEmitGlobalDisposed } from "@/server/global-lifecycle"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { heapStats, memoryUsage as jscMemoryUsage } from "bun:jsc"
import { Effect, Queue, Scope } from "effect"
import * as Stream from "effect/Stream"
import { HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import * as Sse from "effect/unstable/encoding/Sse"
import { RootHttpApi } from "../api"
import { GlobalUpgradeInput } from "../groups/global"

function eventData(data: unknown): Sse.Event {
  return {
    _tag: "Event",
    event: "message",
    id: undefined,
    data: JSON.stringify(data),
  }
}

function eventResponse() {
  return Effect.gen(function* () {
    yield* Effect.logInfo("global event connected")
    const events = Stream.callback<GlobalBusEvent>((queue) => {
      const handler = (event: GlobalBusEvent) => Queue.offerUnsafe(queue, event)
      return Effect.acquireRelease(
        Effect.sync(() => GlobalBus.on("event", handler)),
        () => Effect.sync(() => GlobalBus.off("event", handler)),
      )
    })
    const heartbeat = Stream.tick("10 seconds").pipe(
      Stream.drop(1),
      Stream.map(() => ({ payload: { id: EventV2.ID.create(), type: "server.heartbeat", properties: {} } })),
    )

    return HttpServerResponse.stream(
      Stream.make({ payload: { id: EventV2.ID.create(), type: "server.connected", properties: {} } }).pipe(
        Stream.concat(events.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }))),
        Stream.map(eventData),
        Stream.pipeThroughChannel(Sse.encode()),
        Stream.encodeText,
        Stream.ensuring(Effect.logInfo("global event disconnected")),
      ),
      {
        contentType: "text/event-stream",
        headers: {
          "Cache-Control": "no-cache, no-transform",
          "X-Accel-Buffering": "no",
          "X-Content-Type-Options": "nosniff",
        },
      },
    )
  })
}

export const globalHandlers = HttpApiBuilder.group(RootHttpApi, "global", (handlers) =>
  Effect.gen(function* () {
    const config = yield* Config.Service
    const installation = yield* Installation.Service
    const scope = yield* Scope.Scope

    const health = Effect.fn("GlobalHttpApi.health")(function* () {
      return {
        healthy: true,
        version: InstallationVersion,
        sessionUnpauseSelection: true,
        autoSwitch: 1,
        cybersecPreservation: 1,
        nextTurnProfile: 1,
        messageCut: 1,
        openQuestionList: 1,
        mcpTools: 1,
        "inbox.admission.unpaused-guard.v1": true,
        "session.unpause.archived-guard.v2": true,
        // Vibeterm also looks for this name in the compiled binary, so it must not appear in a build that can't do it.
        "session.auto-switch.continues-after-tool-call.v1": true,
        "session.pause.until.v1": true,
        "session.title.generate.v1": true,
      } as const
    })

    const event = Effect.fn("GlobalHttpApi.event")(function* () {
      return yield* eventResponse()
    })

    const configGet = Effect.fn("GlobalHttpApi.configGet")(function* () {
      return yield* config.inspectGlobal()
    })

    const configUpdate = Effect.fn("GlobalHttpApi.configUpdate")(function* (ctx) {
      const result = yield* config.updateGlobal(ctx.payload)
      if (result.changed) yield* OwnerQuiescence.fork(disposeAllInstancesAndEmitGlobalDisposed({ reason: "config" }), scope)
      return result.info
    }, Effect.uninterruptible, OwnerQuiescence.activity)

    const dispose = Effect.fn("GlobalHttpApi.dispose")(function* () {
      yield* disposeAllInstancesAndEmitGlobalDisposed({ reason: "api" })
      return true
    })

    const upgrade = Effect.fn("GlobalHttpApi.upgrade")(function* (ctx: { payload: typeof GlobalUpgradeInput.Type }) {
      const method = yield* installation.method()
      if (method === "unknown") {
        return HttpServerResponse.jsonUnsafe(
          { success: false as const, error: "Unknown installation method" },
          { status: 400 },
        )
      }
      const target = ctx.payload.target
      const result = yield* installation.upgrade(method, target).pipe(
        Effect.as({ success: true as const, version: target }),
        Effect.catch((err) =>
          Effect.succeed({
            success: false as const,
            error: err instanceof Error ? err.message : String(err),
          }),
        ),
      )
      if (!result.success) return HttpServerResponse.jsonUnsafe(result, { status: 500 })
      GlobalBus.emit("event", {
        directory: "global",
        payload: {
          type: Installation.Event.Updated.type,
          properties: { version: target },
        },
      })
      return HttpServerResponse.jsonUnsafe(result)
    }, OwnerQuiescence.activity)

    const memory = Effect.fn("GlobalHttpApi.memory")(function* () {
      const proc = process.memoryUsage()
      const jscHeap = heapStats()
      const jscMem = jscMemoryUsage()
      return {
        process: {
          rss: proc.rss,
          heap_total: proc.heapTotal,
          heap_used: proc.heapUsed,
          external: proc.external,
          array_buffers: proc.arrayBuffers,
        },
        jsc_heap: {
          heap_size: jscHeap.heapSize,
          heap_capacity: jscHeap.heapCapacity,
          extra_memory_size: jscHeap.extraMemorySize,
          object_count: jscHeap.objectCount,
          protected_object_count: jscHeap.protectedObjectCount,
          global_object_count: jscHeap.globalObjectCount,
          object_type_counts: jscHeap.objectTypeCounts,
        },
        jsc_memory: {
          current: jscMem.current,
          peak: jscMem.peak,
          current_commit: jscMem.currentCommit,
          peak_commit: jscMem.peakCommit,
          page_faults: jscMem.pageFaults,
        },
        captured_at: new Date().toISOString(),
      }
    })

    return handlers
      .handle("quiescenceStatus", () => Effect.sync(OwnerQuiescence.status))
      .handle("quiescenceAcquire", () => Effect.try({
        try: OwnerQuiescence.acquire,
        catch: (error) => {
          if (error instanceof OwnerQuiescence.Busy) return new ConflictError({ message: "Owner has active admissions", resource: "owner" })
          if (error instanceof OwnerQuiescence.Sealed) return new ConflictError({ message: "Owner is already sealed", resource: "owner" })
          throw error
        },
      }))
      .handle("quiescenceRelease", ({ payload }) => Effect.try({
        try: () => { OwnerQuiescence.release(payload); return true },
        catch: (error) => {
          if (error instanceof OwnerQuiescence.Stale) return new ConflictError({ message: "Stale owner capability", resource: "owner" })
          throw error
        },
      }))
      .handle("health", health)
      .handleRaw("event", event)
      .handle("configGet", configGet)
      .handle("configUpdate", configUpdate)
      .handle("dispose", dispose)
      .handle("upgrade", upgrade)
      .handle("memory", memory)
      .handle("busy", () => Effect.sync(() => ({ pid: process.pid, ...Busy.snapshot(), stateFile: Busy.stateFile() })))
  }),
)
