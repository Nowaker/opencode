import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { EventV2 } from "@opencode-ai/core/event"
import { EventManifest } from "@/event-manifest"
import { InstanceDisposed } from "@/server/event"
import "@opencode-ai/core/account"
import "@/server/event"
import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import semver from "semver"
import { described } from "./metadata"
import { OwnerQuiescence } from "@/owner/quiescence"
import { ConflictError } from "../errors"
import { SessionStatusEvent } from "@opencode-ai/schema/session-status-event"

const GlobalHealth = Schema.Struct({
  healthy: Schema.Literal(true),
  version: Schema.String,
  sessionUnpauseSelection: Schema.Literal(true),
  autoSwitch: Schema.optionalKey(Schema.Literal(1)),
  cybersecPreservation: Schema.optionalKey(Schema.Literal(1)),
  nextTurnProfile: Schema.optionalKey(Schema.Literal(1)),
  messageCut: Schema.optionalKey(Schema.Literal(1)).annotate({
    description:
      "Serves `cut` on summarize and `exact` on revert. A server without it ignores both fields and compacts or reverts more than was asked",
  }),
  openQuestionList: Schema.optionalKey(Schema.Literal(1)).annotate({
    description:
      "The TUI draws a `vibeterm-questions` block that ends an answer as a list. An older one shows its comment markers",
  }),
  mcpTools: Schema.optionalKey(Schema.Literal(1)).annotate({
    description:
      "Serves `GET /mcp/{name}/tools`. A server without it answers that path with the web UI, or forwards it there",
  }),
  "inbox.admission.unpaused-guard.v1": Schema.optionalKey(Schema.Literal(true)),
  "session.unpause.archived-guard.v2": Schema.optionalKey(Schema.Literal(true)),
  "session.auto-switch.continues-after-tool-call.v1": Schema.optionalKey(Schema.Literal(true)),
  "session.pause.until.v1": Schema.optionalKey(Schema.Literal(true)),
  "session.title.generate.v1": Schema.optionalKey(Schema.Literal(true)).annotate({
    description: "Serves `/session-title/model` and `/session-title/generate`, and takes `titleModel` when a session is created",
  }),
})

const SyncEventSchemas = EventManifest.Latest.values()
  .flatMap((definition) => {
    if (!definition.durable) return []
    return [
      Schema.Struct({
        type: Schema.Literal("sync"),
        id: EventV2.ID,
        syncEvent: Schema.Struct({
          type: Schema.Literal(EventV2.versionedType(definition.type, definition.durable.version)),
          id: EventV2.ID,
          seq: Schema.Finite,
          aggregateID: Schema.String,
          data: definition.data,
        }),
      }).annotate({ identifier: `SyncEvent.${definition.type}` }),
    ]
  })
  .toArray()

const GlobalEventSchema = Schema.Struct({
  directory: Schema.String,
  project: Schema.optional(Schema.String),
  workspace: Schema.optional(Schema.String),
  payload: Schema.Union([
    ...EventManifest.Latest.values()
      .map((definition) =>
        Schema.Struct({ id: EventV2.ID, type: Schema.Literal(definition.type), properties: definition.data }),
      )
      .toArray(),
    InstanceDisposed,
    ...SyncEventSchemas,
  ]),
}).annotate({ identifier: "GlobalEvent" })

export const GlobalUpgradeInput = Schema.Struct({
  target: Schema.String.check(
    Schema.makeFilter((value) => (semver.valid(value) === null ? "Expected a semantic version" : undefined)),
  ),
})

const GlobalUpgradeResult = Schema.Union([
  Schema.Struct({
    success: Schema.Literal(true),
    version: Schema.String,
  }),
  Schema.Struct({
    success: Schema.Literal(false),
    error: Schema.String,
  }),
])

const GlobalMemoryStats = Schema.Struct({
  process: Schema.Struct({
    rss: Schema.Number,
    heap_total: Schema.Number,
    heap_used: Schema.Number,
    external: Schema.Number,
    array_buffers: Schema.Number,
  }),
  jsc_heap: Schema.Struct({
    heap_size: Schema.Number,
    heap_capacity: Schema.Number,
    extra_memory_size: Schema.Number,
    object_count: Schema.Number,
    protected_object_count: Schema.Number,
    global_object_count: Schema.Number,
    object_type_counts: Schema.Record(Schema.String, Schema.Number),
  }),
  jsc_memory: Schema.Struct({
    current: Schema.Number,
    peak: Schema.Number,
    current_commit: Schema.Number,
    peak_commit: Schema.Number,
    page_faults: Schema.Number,
  }),
  captured_at: Schema.String,
})

const BusySpan = Schema.Struct({
  id: Schema.Finite,
  name: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  session: Schema.optionalKey(Schema.String),
  parent: Schema.optionalKey(Schema.Finite),
  since: Schema.Finite,
  background: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "BusySpan" })

const BusyFinished = Schema.Struct({
  id: Schema.Finite,
  name: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  session: Schema.optionalKey(Schema.String),
  parent: Schema.optionalKey(Schema.Finite),
  start: Schema.Finite,
  end: Schema.Finite,
  outcome: Schema.Literals(["ok", "error", "interrupt"]),
  background: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "BusyFinished" })

const GlobalBusy = Schema.Struct({
  pid: Schema.Finite,
  open: Schema.Array(BusySpan),
  stages: Schema.Record(Schema.String, SessionStatusEvent.Stage),
  recent: Schema.Array(BusyFinished),
  blocks: Schema.Array(SessionStatusEvent.StageBlock),
  stateFile: Schema.Struct({ path: Schema.String, log: Schema.String, failure: Schema.optionalKey(Schema.String) }),
}).annotate({ identifier: "GlobalBusy" })

export const GlobalPaths = {
  health: "/global/health",
  event: "/global/event",
  config: "/global/config",
  dispose: "/global/dispose",
  upgrade: "/global/upgrade",
  memory: "/global/memory",
  busy: "/global/busy",
  quiescence: "/global/quiescence",
} as const

export const GlobalApi = HttpApi.make("global").add(
  HttpApiGroup.make("global")
    .add(
      HttpApiEndpoint.get("quiescenceStatus", GlobalPaths.quiescence, {
        success: OwnerQuiescence.Status,
      }).annotateMerge(OpenApi.annotations({ identifier: "global.quiescence.status", summary: "Get owner admission status" })),
      HttpApiEndpoint.post("quiescenceAcquire", GlobalPaths.quiescence, {
        success: OwnerQuiescence.Capability,
        error: ConflictError,
      }).annotateMerge(OpenApi.annotations({ identifier: "global.quiescence.acquire", summary: "Seal an idle process owner" })),
      HttpApiEndpoint.delete("quiescenceRelease", GlobalPaths.quiescence, {
        payload: OwnerQuiescence.Capability,
        success: Schema.Boolean,
        error: ConflictError,
      }).annotateMerge(OpenApi.annotations({ identifier: "global.quiescence.release", summary: "Release an owner seal by capability" })),
      HttpApiEndpoint.get("health", GlobalPaths.health, {
        success: described(GlobalHealth, "Health information"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.health",
          summary: "Get health",
          description: "Get health information about the OpenCode server.",
        }),
      ),
      HttpApiEndpoint.get("event", GlobalPaths.event, {
        success: GlobalEventSchema,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.event",
          summary: "Get global events",
          description: "Subscribe to global events from the OpenCode system using server-sent events.",
        }),
      ),
      HttpApiEndpoint.get("configGet", GlobalPaths.config, {
        success: described(ConfigV1.Info, "Get global config info"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.config.get",
          summary: "Get global configuration",
          description: "Retrieve the current global OpenCode configuration settings and preferences.",
        }),
      ),
      HttpApiEndpoint.patch("configUpdate", GlobalPaths.config, {
        payload: ConfigV1.Info,
        success: described(ConfigV1.Info, "Successfully updated global config"),
        error: HttpApiError.BadRequest,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.config.update",
          summary: "Update global configuration",
          description: "Update global OpenCode configuration settings and preferences.",
        }),
      ),
      HttpApiEndpoint.post("dispose", GlobalPaths.dispose, {
        success: described(Schema.Boolean, "Global disposed"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.dispose",
          summary: "Dispose instance",
          description: "Clean up and dispose all OpenCode instances, releasing all resources.",
        }),
      ),
      HttpApiEndpoint.post("upgrade", GlobalPaths.upgrade, {
        payload: GlobalUpgradeInput,
        success: described(GlobalUpgradeResult, "Upgrade result"),
        error: HttpApiError.BadRequest,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.upgrade",
          summary: "Upgrade opencode",
          description: "Upgrade opencode to the specified version.",
        }),
      ),
      HttpApiEndpoint.get("memory", GlobalPaths.memory, {
        success: described(GlobalMemoryStats, "Process + JSC memory diagnostics"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.memory",
          summary: "Get memory diagnostics",
          description:
            "Returns process.memoryUsage(), bun:jsc.heapStats(), bun:jsc.memoryUsage(). Use to diagnose RSS bloat by comparing JS heap to RSS - a large gap indicates native (off-heap) memory growth.",
        }),
      ),
      HttpApiEndpoint.get("busy", GlobalPaths.busy, {
        success: described(GlobalBusy, "What this process is busy with"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "global.busy",
          summary: "Get busy work",
          description:
            "Returns every piece of work this process has open (turn steps, snapshots, plugin hooks, model requests, tool calls, HTTP requests), the stage of each session with open work, and the most recently finished work with its outcome.",
        }),
      ),
    )
    .annotateMerge(OpenApi.annotations({ title: "global", description: "Global server routes." })),
)
