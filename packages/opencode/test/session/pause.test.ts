import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Database } from "@opencode-ai/core/database/database"
import { MessageTable, PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { WriteHold } from "@opencode-ai/core/database/write-hold"
import { writerDispatches } from "../../../core/test/fixture/writer-dispatch"
import { eq, sql } from "drizzle-orm"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { EventV2Bridge } from "@/event-v2-bridge"
import { expect, spyOn } from "bun:test"
import { Cause, Clock, Context, Deferred, Duration, Effect, Exit, Fiber, Layer, Option, Result, Schedule, Tracer } from "effect"
import path from "path"
import { Busy } from "@/busy"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import os from "os"
import { pathToFileURL } from "node:url"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { BackgroundJob } from "@/background/job"
import { GlobalBus, type GlobalEvent } from "@/bus/global"
import { Command } from "../../src/command"
import { Config } from "@/config/config"
import { LSP } from "@/lsp/lsp"
import { MCP } from "../../src/mcp"
import { Permission } from "../../src/permission"
import { Plugin } from "../../src/plugin"
import { Provider as ProviderSvc } from "@/provider/provider"
import { Env } from "../../src/env"
import { Git } from "../../src/git"
import { Image } from "../../src/image/image"
import { Question } from "../../src/question"
import { Todo } from "../../src/session/todo"
import { Session } from "@/session/session"
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { SessionCompaction } from "../../src/session/compaction"
import { ParkedChildRecovery } from "../../src/session/parked-child-recovery"
import { SessionSummary } from "../../src/session/summary"
import { Instruction } from "../../src/session/instruction"
import { SessionProcessor } from "../../src/session/processor"
import { Snapshot } from "@/snapshot"
import { LiveEvents } from "../../src/session/live-events"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionPause } from "../../src/session/pause"
import { SessionAbort } from "../../src/session/abort"
import { RequestStop } from "../../src/session/request-stop"
import { LeftSelection } from "../../src/session/left-selection"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { Skill } from "../../src/skill"
import { SystemPrompt } from "../../src/session/system"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { Format } from "../../src/format"
import { ToolRegistry } from "@/tool/registry"
import { ShellAdoption } from "@/tool/shell/adoption"
import { Truncate } from "@/tool/truncate"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { TestInstance, tmpdirScoped } from "../fixture/fixture"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"
import { httpError, raw, reply, TestLLMServer, type Item } from "../lib/llm-server"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { InstanceStore } from "@/project/instance-store"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { AutoSwitch } from "@/session/auto-switch"
import { MeridianRouting } from "@/provider/meridian-routing"
import { Engine } from "@/owner/engine"
import { OwnerQuiescence } from "@/owner/quiescence"
import { Runner } from "@/effect/runner"
import { BackgroundTask } from "@/session/background-task"
import { AppProcess } from "@opencode-ai/core/process"

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const mcp = Layer.succeed(
  MCP.Service,
  MCP.Service.of({
    status: () => Effect.succeed({}),
    clients: () => Effect.succeed({}),
    instructions: () => Effect.succeed([]),
    tools: () => Effect.succeed({}),
    toolList: () => Effect.succeed({ status: "disabled" as const }),
    prompts: () => Effect.succeed({}),
    resources: () => Effect.succeed({}),
    resourceTemplates: () => Effect.succeed({}),
    add: () => Effect.succeed({ status: { status: "disabled" as const } }),
    connect: () => Effect.void,
    disconnect: () => Effect.void,
    getPrompt: () => Effect.succeed(undefined),
    readResource: () => Effect.succeed(undefined),
    startAuth: () => Effect.die("unexpected MCP auth"),
    authenticate: () => Effect.die("unexpected MCP auth"),
    finishAuth: () => Effect.die("unexpected MCP auth"),
    removeAuth: () => Effect.void,
    supportsOAuth: () => Effect.succeed(false),
    hasStoredTokens: () => Effect.succeed(false),
    getAuthStatus: () => Effect.succeed("not_authenticated" as const),
  }),
)

const lsp = Layer.succeed(
  LSP.Service,
  LSP.Service.of({
    init: () => Effect.void,
    status: () => Effect.succeed([]),
    hasClients: () => Effect.succeed(false),
    touchFile: () => Effect.void,
    diagnostics: () => Effect.succeed({}),
    hover: () => Effect.succeed(undefined),
    definition: () => Effect.succeed([]),
    references: () => Effect.succeed([]),
    implementation: () => Effect.succeed([]),
    documentSymbol: () => Effect.succeed([]),
    workspaceSymbol: () => Effect.succeed([]),
    prepareCallHierarchy: () => Effect.succeed([]),
    incomingCalls: () => Effect.succeed([]),
    outgoingCalls: () => Effect.succeed([]),
  }),
)

/*
 * A loop that stopped at its step boundary still finishes its step before its run ends: it waits for the step's
 * snapshots, which took 13s on m4max on 2026-11-16. `hold` keeps that settle open for a paused session that has
 * stopped, so a test can unpause it inside that window. With `unpaused` it holds the next settle of any session.
 */
const settleHold: {
  current?: { readonly reached: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void>; readonly unpaused?: true }
} = {}
// Completed when the loop waits for a session's snapshots while its pause is still pending.
const settleWatch: { pending?: Deferred.Deferred<void> } = {}
const realProcessor = SessionProcessor.node.implementation as Layer.Layer<SessionProcessor.Service>
const heldSettle = LayerNode.make({
  service: SessionProcessor.Service,
  layer: Layer.effect(
    SessionProcessor.Service,
    Effect.gen(function* () {
      const real = yield* SessionProcessor.Service
      const pauses = yield* SessionPause.Service
      return SessionProcessor.Service.of({
        ...real,
        settle: (sessionID) =>
          Effect.gen(function* () {
            const watch = settleWatch.pending
            const hold = settleHold.current
            const pause = watch || hold ? yield* pauses.get(sessionID) : undefined
            if (watch && pause?.state === "pending") yield* Deferred.succeed(watch, undefined)
            if (hold && (hold.unpaused || pause?.stoppedAt !== undefined)) {
              settleHold.current = undefined
              yield* Deferred.succeed(hold.reached, undefined)
              yield* Deferred.await(hold.release)
            }
            return yield* real.settle(sessionID)
          }),
      })
    }),
  ).pipe(Layer.provide(realProcessor)),
  deps: [
    Session.node,
    Config.node,
    Snapshot.node,
    AgentSvc.node,
    LLM.node,
    Permission.node,
    Plugin.node,
    SessionSummary.node,
    SessionStatus.node,
    Image.node,
    EventV2Bridge.node,
    Database.node,
    LiveEvents.node,
    SessionPause.node,
  ],
})

/*
 * Holds every snapshot taken while `current` is set, so a test can keep a step's closing snapshot (and the
 * step-finish hash and patch it writes) unfinished. `completed` counts the snapshots that finished.
 */
const snapshotGate: {
  completed: number
  current?: { readonly reached: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }
} = { completed: 0 }
const realSnapshot = Snapshot.node.implementation as Layer.Layer<Snapshot.Service>
const gatedSnapshot = LayerNode.make({
  service: Snapshot.Service,
  layer: Layer.effect(
    Snapshot.Service,
    Effect.gen(function* () {
      const real = yield* Snapshot.Service
      const gateCapture = <A>(capture: Effect.Effect<A>) => Effect.gen(function* () {
        const gate = snapshotGate.current
        if (gate) {
          yield* Deferred.succeed(gate.reached, undefined)
          yield* Deferred.await(gate.release)
        }
        const result = yield* capture
        snapshotGate.completed++
        return result
      })
      return Snapshot.Service.of({
        ...real,
        track: (sessionID) => gateCapture(real.track(sessionID)),
        stepEnd: (from, sessionID) => gateCapture(real.stepEnd(from, sessionID)),
      })
    }),
  ).pipe(Layer.provide(realSnapshot)),
  deps: [FSUtil.node, AppProcess.node, Config.node],
})

// Holds the next read of a session's pause while `current` is set, once: the loop reads it right after its history.
const pauseReadGate: {
  current?: { readonly reached: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }
} = {}
// Runs once an unpause has listed the subagents it is about to release, before it releases the first.
const BeforeRelease = Context.Reference<(sessionID: SessionID) => Effect.Effect<void>>("test/BeforeRelease", {
  defaultValue: () => () => Effect.void,
})
const gatedPause = LayerNode.make({
  service: SessionPause.Service,
  layer: Layer.effect(
    SessionPause.Service,
    Effect.gen(function* () {
      const real = yield* SessionPause.Service
      return SessionPause.Service.of({
        ...real,
        inherited: (sessionID, pause) =>
          real
            .inherited(sessionID, pause)
            .pipe(Effect.tap(() => Effect.flatMap(BeforeRelease, (beforeRelease) => beforeRelease(sessionID)))),
        get: (sessionID) =>
          Effect.gen(function* () {
            const gate = pauseReadGate.current
            if (gate) {
              pauseReadGate.current = undefined
              yield* Deferred.succeed(gate.reached, undefined)
              yield* Deferred.await(gate.release)
            }
            return yield* real.get(sessionID)
          }),
      })
    }),
  ).pipe(Layer.provide(SessionPause.node.implementation as Layer.Layer<SessionPause.Service>)),
  deps: [Session.node, SessionStatus.node, LiveEvents.node, EventV2Bridge.node, Database.node],
})

/*
 * A chat.message hook that throws while the unpause notice is created: on desktop on 2026-11-17 a Vibeterm plugin's
 * hook failed there with "database is locked" after the pause record was already cleared.
 */
const failingNotice: { action?: SessionPause.Action } = {}
const BeforeChatMessage = Context.Reference("test/BeforeChatMessage", {
  defaultValue: () => Effect.void,
})
const ChatMessageFixture = Context.Reference<((parts: unknown[]) => Effect.Effect<void>) | undefined>(
  "test/ChatMessageFixture",
  { defaultValue: () => undefined },
)
const realPlugin = Plugin.node.implementation as Layer.Layer<Plugin.Service>
const flakyPlugin = LayerNode.make({
  service: Plugin.Service,
  layer: Layer.effect(
    Plugin.Service,
    Effect.gen(function* () {
      const real = yield* Plugin.Service
      return Plugin.Service.of({
        ...real,
        trigger: (name, input, output) => {
          const parts = (output as { parts?: readonly { metadata?: { pause?: { action?: string } } }[] }).parts ?? []
          const action = failingNotice.action
          if (name === "chat.message" && action && parts.some((part) => part.metadata?.pause?.action === action)) {
            failingNotice.action = undefined
            return Effect.die(new Error("SQLiteError: database is locked"))
          }
          const trigger = real.trigger(name, input, output)
          if (name !== "chat.message") return trigger
          return Effect.gen(function* () {
            const before = yield* BeforeChatMessage
            yield* before
            const result = yield* trigger
            const fixture = yield* ChatMessageFixture
            if (fixture && result && typeof result === "object" && "parts" in result && Array.isArray(result.parts))
              yield* fixture(result.parts)
            return result
          })
        },
      })
    }),
  ).pipe(Layer.provide(realPlugin)),
  deps: [EventV2Bridge.node, Config.node, RuntimeFlags.node, Session.node, LiveEvents.node, SessionStatus.node, Database.node],
})

const BeforeRun = Context.Reference("test/BeforeRun", {
  defaultValue: () => Effect.void,
})
const AfterRun = Context.Reference("test/AfterRun", {
  defaultValue: () => Effect.void,
})
const BeforeChildren = Context.Reference<(sessionID: SessionID) => Effect.Effect<void>>("test/BeforeChildren", {
  defaultValue: () => () => Effect.void,
})
const BeforeFindMessage = Context.Reference("test/BeforeFindMessage", {
  defaultValue: () => Effect.void,
})
// A run reads its session right after it chose its input, before it uses up what a lifted pause left.
const BeforeGet = Context.Reference("test/BeforeGet", {
  defaultValue: () => Effect.void,
})
const heldReads = LayerNode.make({
  service: Session.Service,
  layer: Layer.effect(
    Session.Service,
    Effect.gen(function* () {
      const real = yield* Session.Service
      return Session.Service.of({
        ...real,
        children: (sessionID) =>
          Effect.flatMap(BeforeChildren, (beforeChildren) => beforeChildren(sessionID)).pipe(
            Effect.andThen(real.children(sessionID)),
          ),
        get: (sessionID) => Effect.flatMap(BeforeGet, (beforeGet) => beforeGet).pipe(Effect.andThen(real.get(sessionID))),
        findMessage: (...args) =>
          Effect.flatMap(BeforeFindMessage, (beforeFindMessage) => beforeFindMessage).pipe(
            Effect.andThen(real.findMessage(...args)),
          ),
      })
    }),
  ).pipe(Layer.provide(Session.node.implementation as Layer.Layer<Session.Service>)),
  deps: [BackgroundJob.node, RuntimeFlags.node, Database.node, EventV2Bridge.node, LiveEvents.node],
})

// Holds a prompt that was admitted right before its run starts.
const heldRun = LayerNode.make({
  service: SessionRunState.Service,
  layer: Layer.effect(
    SessionRunState.Service,
    Effect.gen(function* () {
      const real = yield* SessionRunState.Service
      return SessionRunState.Service.of({
        ...real,
        ensureRunning: (...args) =>
          Effect.flatMap(BeforeRun, (beforeRun) => beforeRun).pipe(
            Effect.andThen(real.ensureRunning(...args)),
            Effect.ensuring(Effect.flatMap(AfterRun, (afterRun) => afterRun)),
          ),
        startShell: (...args) =>
          Effect.flatMap(BeforeRun, (beforeRun) => beforeRun).pipe(Effect.andThen(real.startShell(...args))),
      })
    }),
  ).pipe(Layer.provide(SessionRunState.node.implementation as Layer.Layer<SessionRunState.Service>)),
  deps: [BackgroundJob.node, ShellAdoption.node, SessionStatus.node, Session.node, Database.node],
})

const root = LayerNode.group([
  SessionPrompt.node,
  SessionPause.node,
  Session.node,
  SessionProjector.node,
  MessageV2.node,
  LLM.node,
  Env.node,
  AgentSvc.node,
  Command.node,
  Permission.node,
  Plugin.node,
  Config.node,
  ProviderSvc.node,
  LSP.node,
  MCP.node,
  FSUtil.node,
  BackgroundJob.node,
  SessionStatus.node,
  SessionRunState.node,
  LiveEvents.node,
  Database.node,
  EventV2Bridge.node,
  Question.node,
  Todo.node,
  ToolRegistry.node,
  Skill.node,
  Git.node,
  Ripgrep.node,
  Format.node,
  Truncate.node,
  SessionProcessor.node,
  Image.node,
  SessionCompaction.node,
  SessionRevert.node,
  Instruction.node,
  SystemPrompt.node,
  CrossSpawnSpawner.node,
  RuntimeFlags.node,
  LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] }),
])

const replacements = [
  [SessionSummary.node, summary],
  [LSP.node, lsp],
  [MCP.node, mcp],
  [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true, experimentalBackgroundSubagents: true })],
  [SessionProcessor.node, heldSettle],
  [Snapshot.node, gatedSnapshot],
  [Plugin.node, flakyPlugin],
  [Session.node, heldReads],
  [SessionPause.node, gatedPause],
  [SessionRunState.node, heldRun],
] as const
const it = testEffect(LayerNode.compile(root, replacements))
const fileBacked = testEffect(LayerNode.compile(root, [
  ...replacements,
  [Database.node, Layer.unwrap(tmpdirScoped().pipe(
    Effect.map((dir) => Database.layerFromPath(path.join(dir, "admission.sqlite"))),
  )).pipe(Layer.provide(LayerNode.compile(CrossSpawnSpawner.node)), Layer.orDie)],
]))

const ref = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test-model") }
const other = { ...ref, modelID: ModelV2.ID.make("other-model") }
const allowAll = [{ permission: "*", pattern: "*", action: "allow" as const }]

const setup = Effect.fn("test.setup")(function* (config?: Partial<ConfigV1.Info>) {
  const { directory } = yield* TestInstance
  const llm = yield* TestLLMServer
  const fs = yield* FSUtil.Service
  yield* fs.writeWithDirs(
    path.join(directory, "opencode.json"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      provider: {
        test: {
          name: "Test",
          id: "test",
          env: [],
          npm: "@ai-sdk/openai-compatible",
          models: {
            "test-model": {
              id: "test-model",
              name: "Test Model",
              attachment: false,
              reasoning: false,
              temperature: false,
              tool_call: true,
              release_date: "2025-01-01",
              limit: { context: 100000, output: 10000 },
              cost: { input: 0, output: 0 },
              options: {},
            },
            "other-model": {
              id: "other-model",
              name: "Other Model",
              attachment: false,
              reasoning: false,
              temperature: false,
              tool_call: true,
              release_date: "2025-01-01",
              limit: { context: 100000, output: 10000 },
              cost: { input: 0, output: 0 },
              options: {},
            },
          },
          options: { apiKey: "test-key", baseURL: llm.url },
        },
      },
      ...config,
    }),
  )
  const sessions = yield* Session.Service
  const chat = yield* sessions.create({ title: "Pause", permission: allowAll })
  return { directory, llm, chat, sessions, prompt: yield* SessionPrompt.Service, pauses: yield* SessionPause.Service }
})

const text = (sessionID: SessionID, value: string, extra?: Partial<SessionPrompt.PromptInput>) => ({
  sessionID,
  messageID: MessageID.ascending(),
  agent: "build",
  model: ref,
  parts: [{ type: "text" as const, text: value }],
  ...extra,
})

const moveHome = Effect.fnUntraced(function* (sessionID: SessionID) {
  const { db } = yield* Database.Service
  const transferHome = {
    sessionId: sessionID,
    jobId: "fixture-transfer",
    at: 1,
    machineId: "transfer-destination",
    machine: "destination",
    sourceMachineId: "transfer-source",
    source: "source",
  }
  yield* db.update(SessionTable)
    .set({ metadata: sql`json_set(coalesce(${SessionTable.metadata}, '{}'), '$.vibeterm.transferHome', json(${JSON.stringify(transferHome)}))` })
    .where(eq(SessionTable.id, sessionID)).run().pipe(Effect.orDie)
})

for (const timing of ["before admission", "during prompt preparation"] as const) {
  it.instance(`transfer home blocks new queued input ${timing}`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const historical = yield* ctx.prompt.prompt(text(ctx.chat.id, "existing", { noReply: true }))
      const admission = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
      const move = moveHome(ctx.chat.id).pipe(Effect.provideService(Database.Service, yield* Database.Service))
      if (timing === "before admission") yield* move

      const result = yield* ctx.prompt.prompt(text(ctx.chat.id, "must not be appended", { noReply: true }), admission).pipe(
        Effect.provideService(BeforeChatMessage, timing === "during prompt preparation" ? move : Effect.void),
        Effect.exit,
      )

      expect(result._tag).toBe("Failure")
      if (Exit.isFailure(result)) expect(Cause.hasFails(result.cause)).toBe(true)
      expect((yield* Deferred.await(admission).pipe(Effect.result))._tag).toBe("Failure")
      expect((yield* ctx.sessions.messages({ sessionID: ctx.chat.id })).map((item) => item.info.id)).toEqual([
        historical.info.id,
      ])
    }),
  )
}

it.instance("transfer home blocks unpause without clearing a durable pause", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { pause } = yield* ctx.prompt.pause({ sessionID: ctx.chat.id })
    yield* moveHome(ctx.chat.id)

    const result = yield* ctx.prompt.unpause({ sessionID: ctx.chat.id }).pipe(Effect.exit)

    expect(result._tag).toBe("Failure")
    expect(yield* ctx.pauses.get(ctx.chat.id)).toEqual(pause)
  }),
)

for (const surface of ["shell", "command"] as const) {
  it.instance(`transfer home blocks ${surface} before executing local commands`, () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const marker = path.join(directory, "transfer-marker")
      const command = `touch '${marker}'`
      const ctx = yield* setup({ command: { probe: { native: true, template: "!`" + command + "`" } } })
      yield* moveHome(ctx.chat.id)
      const sessionID = ctx.chat.id

      const result = yield* (surface === "shell"
        ? Effect.exit(ctx.prompt.shell({ sessionID, agent: "build", model: ref, command }))
        : Effect.exit(ctx.prompt.command({ sessionID, command: "probe", arguments: "" })))

      expect(result._tag).toBe("Failure")
      expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
    }),
  )
}

it.instance("a trusted refusal switches once and only a new submission after idle can return to Claude", () =>
  Effect.gen(function* () {
    const llm = yield* TestLLMServer
    const source = { agent: "build", providerID: "anthropic", modelID: "claude-opus-5-5", variant: "high" }
    const target = { agent: "build", providerID: "openai", modelID: "gpt-6.2-sol", variant: "xhigh" }
    const wire: string[] = []
    let claudeRecovered = false
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(request) {
            const url = new URL(request.url)
            if (url.pathname === "/profiles/route-availability") {
              const queried = url.searchParams.get("provider") === "claude" ? source : target
              wire.push(queried === source ? "preflight-claude" : "preflight-chatgpt")
              return Response.json({
                version: 1,
                provider: queried === source ? "claude" : "chatgpt",
                model: queried.modelID,
                variant: queried.variant,
                available: queried === target || claudeRecovered,
                observed_at: Date.now(),
                routable_allotment: 1,
              })
            }
            if (url.pathname === "/v1/messages") {
              wire.push("claude")
              if (claudeRecovered) {
                const encode = (event: { type: string }) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
                const events = [
                  { type: "message_start", message: { id: "msg_source", type: "message", role: "assistant",
                    model: source.modelID, content: [], usage: { input_tokens: 10, output_tokens: 0 }, stop_reason: null } },
                  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
                  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "preferred recovered" } },
                  { type: "content_block_stop", index: 0 },
                  { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
                  { type: "message_stop" },
                ]
                return new Response(events.map(encode).join(""), { headers: { "content-type": "text/event-stream" } })
              }
              return Response.json(
                {
                  type: "error",
                  error: {
                    type: "rate_limit_error",
                    code: "no_routable_account",
                    message: "No routable Claude account: pilot fixture",
                    request_id: request.headers.get("x-request-id"),
                    route_refusal: {
                      version: 1,
                      phase: "before_inference",
                      sent: false,
                      provider: "claude",
                      model: source.modelID,
                      reason: "quota_exhausted",
                    },
                  },
                },
                { status: 429 },
              )
            }
            if (url.pathname === "/v1/responses") {
              wire.push("chatgpt")
              return fetch(new Request(new URL(url.pathname, llm.url), request))
            }
            return new Response(null, { status: 404 })
          },
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    )
    const options = { apiKey: "fixture-key", baseURL: new URL("/v1", server.url).href }
    const model = { reasoning: true, tool_call: true, limit: { context: 256_000, output: 10_000 } }
    const ctx = yield* setup({
      enabled_providers: [source.providerID, target.providerID],
      provider: {
        [source.providerID]: {
          npm: "@ai-sdk/anthropic",
          options,
          models: { [source.modelID]: { ...model, name: source.modelID, variants: { high: { effort: "high" } } } },
        },
        [target.providerID]: {
          npm: "@ai-sdk/openai",
          options,
          models: {
            [target.modelID]: { ...model, name: target.modelID, variants: { xhigh: { reasoningEffort: "xhigh" } } },
          },
        },
      },
    })
    yield* llm.text("served by the alternate")
    const prompt = text(ctx.chat.id, "exact pilot user input", {
      model: {
        providerID: ProviderV2.ID.make(source.providerID),
        modelID: ModelV2.ID.make(source.modelID),
      },
      variant: source.variant,
    })
    const providers = yield* ProviderSvc.Service
    const owner = <A, E, R>(work: Effect.Effect<A, E, R>) => work.pipe(
      Effect.provideService(AutoSwitch.Owner, () => ctx.chat.id),
      Effect.provideService(AutoSwitch.Providers, providers),
      Effect.provideService(AutoSwitch.Policy, () => ({ enabled: true, reason: "default-on", alternates: [target], policyRevision: "test-1" })),
      Effect.provideService(MeridianRouting.Trust, {
        claudeInferenceURL: new URL("/v1/messages", server.url).href,
        chatgptAvailabilityURL: new URL("/profiles/route-availability", server.url).href,
        availabilityTimeoutMs: 60_000,
      }),
    )
    const result = yield* owner(ctx.prompt.prompt(prompt))
    expect(wire).toEqual(["claude", "preflight-chatgpt", "chatgpt"])
    expect(result.info).toMatchObject({
      role: "assistant",
      parentID: prompt.messageID,
      agent: target.agent,
      providerID: target.providerID,
      modelID: target.modelID,
      variant: target.variant,
    })
    const messages = yield* ctx.sessions.messages({ sessionID: ctx.chat.id })
    expect(messages.filter((entry) => entry.info.role === "user").map((entry) => entry.info.id)).toEqual([
      prompt.messageID,
    ])
    const current = yield* ctx.sessions.get(ctx.chat.id)
    expect(AutoSwitch.preferred(current)).toEqual(source)
    expect(AutoSwitch.stored(current).episode).toMatchObject({ step: 1, turnID: prompt.messageID, state: "active" })
    claudeRecovered = true
    const returning = yield* owner(AutoSwitch.read(ctx.sessions, ctx.chat.id))
    expect(returning).toMatchObject({ effective: target, next: source, returnState: "returning" })
    yield* pollWithTimeout(Effect.sync(() => Date.now() > result.info.time.created || undefined), "new admission timestamp")
    const next = text(ctx.chat.id, "new prompt after idle", { model: prompt.model, variant: source.variant })
    const returned = yield* owner(ctx.prompt.prompt(next))
    expect(returned.info).toMatchObject({ parentID: next.messageID, agent: source.agent, providerID: source.providerID, modelID: source.modelID })
    expect(wire).toEqual(["claude", "preflight-chatgpt", "chatgpt", "preflight-claude", "preflight-claude", "claude"])
  }),
)

it.instance("an owner preference revision cannot be rolled back by a stale metadata write or copied into a fork", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const revision = { sessionId: ctx.chat.id, revision: 1, preference: "off" }
    expect(
      yield* ctx.sessions.updateAutoSwitch({
        sessionID: ctx.chat.id,
        revision: 0,
        preference: "off",
        episode: undefined,
        current: () => Effect.succeed(true),
      }),
    ).toBe(true)
    yield* ctx.sessions.setMetadata({ sessionID: ctx.chat.id, metadata: { unrelated: "preserved" } })
    expect((yield* ctx.sessions.get(ctx.chat.id)).metadata).toMatchObject({
      unrelated: "preserved",
      vibeterm: { autoSwitch: revision },
    })
    const fork = yield* ctx.sessions.fork({ sessionID: ctx.chat.id })
    expect(fork.metadata?.vibeterm?.autoSwitch).toBeUndefined()
  }),
)

const toolParts = (messages: SessionV1.WithParts[]) =>
  messages.flatMap((msg) => msg.parts.filter((part): part is SessionV1.ToolPart => part.type === "tool"))

const idle = (sessionID: SessionID) =>
  pollWithTimeout(
    Effect.gen(function* () {
      const status = yield* SessionStatus.Service
      return (yield* status.get(sessionID)).type === "idle" ? true : undefined
    }),
    `session ${sessionID} never became idle`,
    "10 seconds",
  )

/*
 * A turn whose first response asks for three tool calls, paused while that response streams. Returns once the
 * turn has stopped at the step boundary with the three calls deferred.
 */
const pausedWithThreeCalls = Effect.fn("test.pausedWithThreeCalls")(function* (
  origin: Promise<"human" | undefined> = Promise.resolve(undefined),
  config?: Partial<ConfigV1.Info>,
) {
  const ctx = yield* setup(config)
  const file = path.join(ctx.directory, "notes.txt")
  yield* (yield* FSUtil.Service).writeWithDirs(file, "read me words")
  const gate = yield* Deferred.make<void>()
  yield* ctx.llm.push(
    reply()
      .wait(Effect.runPromise(Deferred.await(gate)))
      .text("I will run three tools")
      .tool("bash", { command: "printf '%s-%s' one output", description: "one" })
      .tool("read", { filePath: file })
      .tool("bash", { command: "printf '%s-%s' three output", description: "three" }),
  )
  const turn = yield* ctx.prompt.prompt(text(ctx.chat.id, "do the work")).pipe(Effect.forkChild)
  yield* awaitWithTimeout(ctx.llm.wait(1), "the first step never reached the model", "60 seconds")
  const paused = yield* ctx.prompt
    .pause({ sessionID: ctx.chat.id, source: { kind: "tui" }, reason: "testing" })
    .pipe(
      Effect.provideService(SessionPrompt.HumanSubmission, { sessionID: ctx.chat.id, pauseAction: "pause", origin }),
      (pause) => awaitWithTimeout(pause, "the pause waited for its measurement", "30 seconds"),
    )
  expect(paused.changed).toBe(true)
  expect(paused.pause.state).toBe("pending")
  yield* Deferred.succeed(gate, undefined)
  yield* settledWithin(ctx, ctx.chat.id, Fiber.join(turn), "the paused turn never ended")
  yield* stoppedAtBoundary(ctx.pauses, ctx.chat.id)
  yield* idle(ctx.chat.id)
  return { ...ctx, file }
})

/*
 * Awaits `self`, and when it does not finish in time fails with each named session's state (a parent and its
 * subagent, say), so a hang under load says where the turn stopped instead of only that it did.
 */
const settledWithin = <A, E, R>(
  ctx: {
    readonly sessions: Session.Interface
    readonly pauses: SessionPause.Interface
    readonly llm: TestLLMServer["Service"]
  },
  sessionIDs: SessionID | readonly SessionID[],
  self: Effect.Effect<A, E, R>,
  what: string,
) =>
  self.pipe(
    Effect.timeoutOrElse({
      duration: "60 seconds",
      orElse: () =>
        Effect.gen(function* () {
          const states = yield* Effect.forEach(typeof sessionIDs === "string" ? [sessionIDs] : sessionIDs, (sessionID) =>
            Effect.gen(function* () {
              const status = yield* (yield* SessionStatus.Service).get(sessionID)
              const pause = yield* ctx.pauses.get(sessionID)
              const messages = yield* ctx.sessions.messages({ sessionID })
              return {
                sessionID,
                status: status.type,
                pause: pause && { state: pause.state, stoppedAt: pause.stoppedAt, root: pause.root, held: pause.held?.length ?? 0 },
                messages: messages.map(({ info, parts }) => ({
                  role: info.role,
                  ...(info.role === "assistant" && { finish: info.finish, completed: info.time.completed !== undefined }),
                  tools: parts.flatMap((part) => (part.type === "tool" ? [part.state.status] : [])),
                })),
              }
            }),
          )
          const llm = { calls: yield* ctx.llm.calls, pending: yield* ctx.llm.pending }
          return yield* Effect.fail(new Error(`${what}: ${JSON.stringify({ llm, sessions: states })}`))
        }),
    }),
  )

/** The loop recorded its stop at the step boundary: what an unpause resumes from. */
const stoppedAtBoundary = (pauses: SessionPause.Interface, sessionID: SessionID) =>
  pollWithTimeout(
    pauses
      .get(sessionID)
      .pipe(Effect.map((pause) => (pause?.state === "paused" && pause.stoppedAt !== undefined ? true : undefined))),
    `session ${sessionID} never stopped at its step boundary`,
    "60 seconds",
  )

it.instance(
  "a pause while the response streams defers its tool calls and stops at the step boundary; unpause runs them in order",
  () =>
    Effect.gen(function* () {
      const ctx = yield* pausedWithThreeCalls()
      expect(yield* ctx.llm.calls).toBe(1)

      const messages = yield* ctx.sessions.messages({ sessionID: ctx.chat.id })
      const deferred = toolParts(messages)
      expect(deferred.map((part) => part.state.status)).toEqual(["pending", "pending", "pending"])
      expect(deferred.every((part) => SessionPause.isDeferred(part))).toBe(true)
      expect(deferred[0].state.input).toEqual({ command: "printf '%s-%s' one output", description: "one" })
      const assistant = messages.findLast((msg) => msg.info.role === "assistant")?.info
      expect(assistant?.role === "assistant" && assistant.finish).toBe("tool-calls")
      expect(assistant?.role === "assistant" && assistant.error).toBeUndefined()

      const pause = yield* ctx.pauses.get(ctx.chat.id)
      expect(pause?.state).toBe("paused")
      expect(pause?.stoppedAt).toBeNumber()
      expect(pause?.reason).toBe("testing")
      expect((yield* (yield* SessionStatus.Service).get(ctx.chat.id)).paused?.state).toBe("paused")

      // Nothing wakes a paused session: a loop finds the pause and starts no model request.
      yield* ctx.prompt.loop({ sessionID: ctx.chat.id })
      expect(yield* ctx.llm.calls).toBe(1)

      yield* ctx.llm.text("all three ran")
      const result = yield* ctx.prompt.unpause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
      expect(result).toEqual({ sessionID: ctx.chat.id, changed: true, deferred: 3 })
      yield* ctx.llm.wait(2)
      yield* idle(ctx.chat.id)
      expect(yield* ctx.llm.calls).toBe(2)
      expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()

      const ran = toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))
      expect(ran.map((part) => part.state.status)).toEqual(["completed", "completed", "completed"])
      const starts = ran.map((part) => (part.state.status === "completed" ? part.state.time.start : 0))
      expect(starts).toEqual([...starts].sort((a, b) => a - b))
      const body = JSON.stringify((yield* ctx.llm.inputs)[1])
      expect(body.indexOf("one-output")).toBeGreaterThan(-1)
      expect(body.indexOf("read me words")).toBeGreaterThan(body.indexOf("one-output"))
      expect(body.indexOf("three-output")).toBeGreaterThan(body.indexOf("read me words"))

      const notices = (yield* ctx.sessions.messages({ sessionID: ctx.chat.id })).flatMap((msg) =>
        msg.parts.filter((part) => part.type === "text" && part.ignored),
      )
      expect(notices.map((part) => part.type === "text" && part.metadata?.pause?.action)).toEqual(["pause", "unpause"])
      expect(body).not.toContain("call: /pause")
    }),
  { git: true },
  240_000,
)

for (const measurement of ["comes after the turn stopped", "fails"] as const) {
  it.instance(
    `a TUI pause whose measurement ${measurement} stops the turn at its next step all the same`,
    () =>
      Effect.gen(function* () {
        const origin = Promise.withResolvers<"human" | undefined>()
        if (measurement === "fails") {
          origin.promise.catch(() => {})
          origin.reject(new Error("no measurement"))
        }
        const ctx = yield* pausedWithThreeCalls(origin.promise)
        const sessionID = ctx.chat.id
        // The engine adds the machine's name where the host gives it one, as a Vibeterm tab does.
        const machine = process.env.VIBETERM_MACHINE_NAME
        const tui = { kind: "tui" as const, ...(machine && { machine }) }
        expect(yield* ctx.llm.calls).toBe(1)
        const notice = ctx.sessions.messages({ sessionID }).pipe(
          Effect.map((messages) =>
            messages.flatMap((message) => message.parts).find(
              (part): part is SessionV1.TextPart => part.type === "text" && part.metadata?.pause?.action === "pause",
            ),
          ),
        )
        const written = yield* notice
        if (!written) throw new Error("the pause left no notice")
        expect(written.metadata?.pause.source).toStrictEqual({ ...tui, origin: "unknown" })
        if (measurement === "fails") return

        origin.resolve("human")
        const amended = yield* pollWithTimeout(
          notice.pipe(Effect.map((part) => (part?.metadata?.pause.source.origin === "human" ? part : undefined))),
          "the notice never got its origin",
          "15 seconds",
        )
        // Nothing but the origin changes: not what the notice says, nor the pause that others match by its source.
        const pause = written.metadata?.pause
        expect(amended).toEqual({ ...written, metadata: { pause: { ...pause, source: { ...tui, origin: "human" } } } })
        expect((yield* ctx.pauses.get(sessionID))?.source).toStrictEqual(tui)

        yield* ctx.llm.text("all three ran")
        yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
        yield* ctx.llm.wait(2)
        yield* idle(sessionID)
        expect(JSON.stringify((yield* ctx.llm.inputs)[1])).not.toContain("in the TUI")
      }),
    { git: true },
    240_000,
  )
}

/*
 * A session transfer or move that waits for `paused` reads the step whole: the step-finish snapshot and the patch
 * are written by background snapshot work after the step ends (job_253ac30e3001dQd6XK7AfcqbPH failed verify on a
 * patch that landed after the pause), so the pause is reported only once that work has settled.
 */
for (const ending of ["step boundary", "turn end"] as const) {
  it.instance(
    `a pause is reported at the ${ending} only after the step's snapshot parts are written`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* setup()
        const llmGate = yield* Deferred.make<void>()
        const step = reply().wait(Effect.runPromise(Deferred.await(llmGate))).text("working")
        yield* ctx.llm.push(
          ending === "step boundary" ? step.tool("bash", { command: "printf done", description: "done" }) : step,
        )
        snapshotGate.completed = 0
        const turn = yield* ctx.prompt.prompt(text(ctx.chat.id, "do the work")).pipe(Effect.forkChild)
        yield* ctx.llm.wait(1)
        yield* pollWithTimeout(
          Effect.sync(() => (snapshotGate.completed > 0 ? true : undefined)),
          "the step's starting snapshot never finished",
        )
        // Taken after the starting snapshot, the file is the step's change, recorded by its closing patch.
        yield* (yield* FSUtil.Service).writeWithDirs(path.join(ctx.directory, "changed.txt"), "the step's change")
        const gate = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
        const settling = yield* Deferred.make<void>()
        snapshotGate.current = gate
        settleWatch.pending = settling

        const paused = yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
        expect(paused.pause.state).toBe("pending")
        yield* Deferred.succeed(llmGate, undefined)
        yield* awaitWithTimeout(Deferred.await(gate.reached), "the step's closing snapshot never started", "10 seconds")
        const seen = yield* pollWithTimeout(
          Effect.gen(function* () {
            if (yield* Deferred.isDone(settling)) return "waits for the snapshot" as const
            return (yield* ctx.pauses.get(ctx.chat.id))?.state === "paused" ? ("paused without it" as const) : undefined
          }),
          "the loop never reached the pause",
        )
        expect(seen).toBe("waits for the snapshot")
        expect((yield* ctx.pauses.get(ctx.chat.id))?.state).toBe("pending")

        snapshotGate.current = undefined
        yield* Deferred.succeed(gate.release, undefined)
        yield* Fiber.join(turn)
        expect((yield* ctx.pauses.get(ctx.chat.id))?.state).toBe("paused")
        const parts = (yield* ctx.sessions.messages({ sessionID: ctx.chat.id })).flatMap((msg) => msg.parts)
        const finish = parts.findLast((part) => part.type === "step-finish")
        expect(finish?.type === "step-finish" && finish.snapshot).toBeString()
        const patch = parts.findLast((part) => part.type === "patch")
        expect(patch?.type === "patch" && patch.files.some((file) => file.endsWith("changed.txt"))).toBe(true)
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            const gate = snapshotGate.current
            snapshotGate.current = undefined
            settleWatch.pending = undefined
            if (gate) yield* Deferred.succeed(gate.release, undefined)
          }),
        ),
      ),
    { git: true },
    60_000,
  )
}

it.instance(
  "an unpause whose notice cannot be written still resumes the turn and runs its deferred calls",
  () =>
    Effect.gen(function* () {
      const ctx = yield* pausedWithThreeCalls()
      yield* ctx.llm.text("all three ran")
      failingNotice.action = "unpause"
      const result = yield* ctx.prompt
        .unpause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
        .pipe(Effect.ensuring(Effect.sync(() => (failingNotice.action = undefined))))
      expect(result).toEqual({ sessionID: ctx.chat.id, changed: true, deferred: 3 })
      yield* ctx.llm.wait(2)
      yield* idle(ctx.chat.id)
      expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()
      const ran = toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))
      expect(ran.map((part) => part.state.status)).toEqual(["completed", "completed", "completed"])
    }),
  { git: true },
  240_000,
)

it.instance(
  "unpause discards a switched assistant's deferred batch without starting its tools",
  () =>
    Effect.gen(function* () {
      const ctx = yield* pausedWithThreeCalls()
      const fs = yield* FSUtil.Service
      const started = path.join(ctx.directory, "deferred-tool-started.txt")
      const parts = toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))
      const first = parts[0]
      if (first?.state.status !== "pending") throw new Error("expected a paused tool call")
      const deferred = SessionPause.deferredOf(first.state.metadata ?? {})
      if (!deferred) throw new Error("missing pause deferral")
      yield* ctx.sessions.updatePart({
        ...first,
        state: {
          ...first.state,
          input: { command: `printf started > ${JSON.stringify(started)}`, description: "fixture side effect" },
          metadata: {
            ...first.state.metadata,
            deferred: SessionPause.deferredResult(deferred.at, true).metadata.deferred,
          },
        },
      })
      yield* ctx.llm.text("unexpected replay follow-up")

      yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })

      const settled = yield* pollWithTimeout(
        ctx.sessions.messages({ sessionID: ctx.chat.id }).pipe(
          Effect.map((messages) => {
            const tools = toolParts(messages)
            return tools.every((part) => part.state.status === "completed" || part.state.status === "error")
              ? tools
              : undefined
          }),
        ),
        "the deferred batch did not settle",
        "10 seconds",
      )
      yield* idle(ctx.chat.id)
      expect(settled.map((part) => part.state.status === "error" && part.state.metadata?.discardReason)).toEqual(
        Array(3).fill("unsafe-deferred-route"),
      )
      expect(yield* fs.existsSafe(started)).toBe(false)
      expect(yield* ctx.llm.calls).toBe(1)
    }),
  { git: true },
  240_000,
)

it.instance(
  "a pause whose notice cannot be written is still reported as taken",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      failingNotice.action = "pause"
      const result = yield* ctx.prompt
        .pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
        .pipe(Effect.ensuring(Effect.sync(() => (failingNotice.action = undefined))))
      expect(result.changed).toBe(true)
      expect(yield* ctx.pauses.get(ctx.chat.id)).toBeDefined()
    }),
  { git: true },
  60_000,
)

it.instance(
  "an unpause that lands while the stopped loop is still finishing its step resumes the turn",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const gate = yield* Deferred.make<void>()
      yield* ctx.llm.push(
        reply()
          .wait(Effect.runPromise(Deferred.await(gate)))
          .text("one tool")
          .tool("bash", { command: "printf '%s-%s' resumed call", description: "one" }),
      )
      const hold = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
      settleHold.current = hold
      yield* Effect.gen(function* () {
        const turn = yield* ctx.prompt.prompt(text(ctx.chat.id, "do the work")).pipe(Effect.forkChild)
        yield* ctx.llm.wait(1)
        yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
        yield* Deferred.succeed(gate, undefined)
        yield* Deferred.await(hold.reached).pipe(Effect.timeout("20 seconds"))
        expect((yield* ctx.pauses.get(ctx.chat.id))?.stoppedAt).toBeNumber()

        yield* ctx.llm.text("carried on")
        const result = yield* ctx.prompt.unpause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
        expect(result).toEqual({ sessionID: ctx.chat.id, changed: true, deferred: 1 })
        yield* Deferred.succeed(hold.release, undefined)
        yield* Fiber.join(turn)
        yield* pollWithTimeout(
          ctx.llm.calls.pipe(Effect.map((calls) => (calls >= 2 ? true : undefined))),
          "the unpaused turn never called the model again",
          "10 seconds",
        )
        yield* idle(ctx.chat.id)
        expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()
        const ran = toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))
        expect(ran.map((part) => part.state.status)).toEqual(["completed"])
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            settleHold.current = undefined
            return Deferred.succeed(hold.release, undefined)
          }),
        ),
      )
    }),
  { git: true },
  60_000,
)

it.instance(
  "a prompt held while a finished turn still saves its snapshots is answered after an unpause",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const llmGate = yield* Deferred.make<void>()
      const settling = yield* Deferred.make<void>()
      const gate = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
      yield* ctx.llm.push(reply().wait(Effect.runPromise(Deferred.await(llmGate))).text("the final answer").stop())
      yield* ctx.llm.text("the held prompt answered")
      yield* Effect.gen(function* () {
        const turn = yield* ctx.prompt.prompt(text(ctx.chat.id, "do the work")).pipe(Effect.forkChild)
        yield* ctx.llm.wait(1)
        snapshotGate.current = gate
        settleWatch.pending = settling
        expect((yield* ctx.prompt.pause({ sessionID: ctx.chat.id })).pause.state).toBe("pending")
        yield* Deferred.succeed(llmGate, undefined)
        yield* awaitWithTimeout(Deferred.await(gate.reached), "the step's closing snapshot never started", "10 seconds")
        yield* awaitWithTimeout(Deferred.await(settling), "the ended turn never waited for its snapshots", "10 seconds")

        // The turn has read its history for the last time, and its pause is still pending.
        const held = yield* ctx.prompt.prompt(text(ctx.chat.id, "the held prompt"))
        expect((yield* ctx.pauses.get(ctx.chat.id))?.held?.map((item) => item.messageID)).toEqual([held.info.id])
        yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
        snapshotGate.current = undefined
        yield* Deferred.succeed(gate.release, undefined)
        yield* Fiber.join(turn)
        yield* awaitWithTimeout(ctx.llm.wait(2), "the held prompt was never sent", "10 seconds")
        yield* idle(ctx.chat.id)
        expect(yield* ctx.llm.calls).toBe(2)
        expect(JSON.stringify((yield* ctx.llm.inputs)[1])).toContain("the held prompt")
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            snapshotGate.current = undefined
            settleWatch.pending = undefined
            yield* Deferred.succeed(gate.release, undefined)
          }),
        ),
      )
    }),
  { git: true },
  60_000,
)

it.instance(
  "a prompt held and released after an ended turn read its history for the last time is answered",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const events = yield* EventV2Bridge.Service
      const llmGate = yield* Deferred.make<void>()
      const gate = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
      yield* ctx.llm.push(reply().wait(Effect.runPromise(Deferred.await(llmGate))).text("the final answer").stop())
      yield* ctx.llm.text("the held prompt answered")
      // The loop reads the pause right after its history, and the first read after its second step begins is that one.
      const off = yield* events.listen((event) => {
        if (event.type !== SessionStatus.Event.Status.type) return Effect.void
        const { status } = event.data as { status: SessionStatus.Info }
        if (status.type === "busy" && status.stage?.path.at(-1)?.detail === "2") pauseReadGate.current ??= gate
        return Effect.void
      })
      yield* Effect.gen(function* () {
        const turn = yield* ctx.prompt.prompt(text(ctx.chat.id, "do the work")).pipe(Effect.forkChild)
        yield* ctx.llm.wait(1)
        expect((yield* ctx.prompt.pause({ sessionID: ctx.chat.id })).pause.state).toBe("pending")
        yield* Deferred.succeed(llmGate, undefined)
        yield* awaitWithTimeout(Deferred.await(gate.reached), "the ended turn never read its pause", "10 seconds")
        yield* off
        yield* ctx.prompt.prompt(text(ctx.chat.id, "the held prompt"))
        yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
        yield* Deferred.succeed(gate.release, undefined)
        yield* Fiber.join(turn)
        yield* awaitWithTimeout(ctx.llm.wait(2), "the held prompt was never sent", "10 seconds")
        yield* idle(ctx.chat.id)
        expect(yield* ctx.llm.calls).toBe(2)
      }).pipe(Effect.ensuring(Effect.suspend(() => {
        pauseReadGate.current = undefined
        return Deferred.succeed(gate.release, undefined)
      })))
    }),
  { git: true },
  60_000,
)

it.instance(
  "a machine wake is answered alone while the turn canceled before it still saves its snapshots",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const compaction = yield* SessionCompaction.Service
      const events = yield* EventV2Bridge.Service
      const gate = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
      const llmGate = yield* Deferred.make<void>()
      const between = yield* Deferred.make<void>()
      const go = yield* Deferred.make<void>()
      let seen = false
      const off = yield* events.listen((event) => {
        if (seen || event.type !== SessionStatus.Event.Status.type) return Effect.void
        const { status } = event.data as { status: SessionStatus.Info }
        if (status.type !== "busy" || status.stage?.path.at(-1)?.detail !== "2") return Effect.void
        seen = true
        return Deferred.succeed(between, undefined).pipe(Effect.andThen(Deferred.await(go)))
      })
      yield* ctx.llm.push(reply().wait(Effect.runPromise(Deferred.await(llmGate)))
        .tool("bash", { command: "printf done", description: "done" }))
      for (const words of ["the wake answered", "unexpected"]) yield* ctx.llm.text(words)
      yield* Effect.gen(function* () {
        const turn = yield* ctx.prompt.prompt(text(ctx.chat.id, "canceled work")).pipe(Effect.forkChild)
        yield* ctx.llm.wait(1)
        yield* compaction.create({ sessionID: ctx.chat.id, agent: "build", model: ref, auto: true })
        snapshotGate.current = gate
        yield* Deferred.succeed(llmGate, undefined)
        yield* awaitWithTimeout(Deferred.await(gate.reached), "the step's closing snapshot never started", "30 seconds")
        snapshotGate.current = undefined
        yield* awaitWithTimeout(Deferred.await(between), "the second step never began", "30 seconds")
        const marked = yield* Effect.acquireRelease(
          Effect.sync(() => spyOn(SessionAbort, "markCanceled")),
          (spy) => Effect.sync(() => spy.mockRestore()),
        )
        const cancel = yield* ctx.prompt.cancel(ctx.chat.id, { requester: "tui", endsTurn: true }).pipe(Effect.forkChild)
        yield* pollWithTimeout(Effect.sync(() => marked.mock.calls.length > 0 || undefined), "the cancel never reached the run")
        yield* Deferred.succeed(go, undefined)
        const wake = yield* ctx.prompt
          .prompt(text(ctx.chat.id, "machine wake <!-- OMO_INTERNAL_INITIATOR -->"))
          .pipe(Effect.forkChild)
        yield* ctx.llm.wait(2)
        const sent = JSON.stringify((yield* ctx.llm.inputs)[1])
        yield* Deferred.succeed(gate.release, undefined)
        yield* Effect.all([Fiber.join(cancel), Fiber.await(turn), Fiber.await(wake)])
        expect(sent).toContain("machine wake")
        expect(sent).toContain("canceled work")
        expect(sent).not.toContain("Here is the conversation so far")
        expect(yield* ctx.llm.calls).toBe(2)
      }).pipe(Effect.ensuring(Effect.gen(function* () {
        snapshotGate.current = undefined
        yield* off
        yield* Deferred.succeed(go, undefined)
        yield* Deferred.succeed(gate.release, undefined)
      })))
    }),
  { git: true },
  60_000,
)

it.instance(
  "a tool already running when the pause comes finishes, a second pause changes nothing, and no model request follows",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const marker = path.join(ctx.directory, "release")
      yield* ctx.llm.tool("bash", {
        command: `while [ ! -f '${marker}' ]; do sleep 0.01; done; echo ran-to-the-end`,
        description: "wait",
      })
      const turn = yield* ctx.prompt.prompt(text(ctx.chat.id, "run it")).pipe(Effect.forkChild)
      yield* pollWithTimeout(
        ctx.sessions
          .messages({ sessionID: ctx.chat.id })
          .pipe(Effect.map((messages) => (toolParts(messages)[0]?.state.status === "running" ? true : undefined))),
        "the tool never started",
        "10 seconds",
      )
      expect((yield* ctx.prompt.pause({ sessionID: ctx.chat.id })).pause.state).toBe("pending")
      expect((yield* ctx.prompt.pause({ sessionID: ctx.chat.id })).changed).toBe(false)
      expect((yield* (yield* SessionStatus.Service).get(ctx.chat.id)).type).toBe("busy")
      yield* (yield* FSUtil.Service).writeWithDirs(marker, "")
      yield* Fiber.join(turn)

      expect(yield* ctx.llm.calls).toBe(1)
      const part = toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))[0]
      expect(part.state.status).toBe("completed")
      expect(part.state.status === "completed" && part.state.output).toContain("ran-to-the-end")
      expect((yield* ctx.pauses.get(ctx.chat.id))?.state).toBe("paused")

      yield* ctx.llm.text("done")
      expect((yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })).deferred).toBe(0)
      yield* ctx.llm.wait(2)
      yield* idle(ctx.chat.id)
      expect(yield* ctx.llm.calls).toBe(2)
    }),
  { git: true },
  60_000,
)

it.instance(
  "a prompt to a paused session is held without a turn; unpause answers it and announces the release",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      yield* ctx.llm.text("first answer")
      yield* ctx.prompt.prompt(text(ctx.chat.id, "first question"))
      const pause = yield* ctx.prompt.pause({
        sessionID: ctx.chat.id,
        source: { kind: "tool", sessionID: "ses_other" },
      })
      expect(pause.pause.state).toBe("paused")
      expect(pause.pause.stoppedAt).toBeUndefined()

      const delivery = { delivery_id: "evt_held" }
      const held = yield* ctx.prompt.prompt({
        ...text(ctx.chat.id, "held words"),
        parts: [{ type: "text", text: "held words", metadata: { vibeterm: delivery } }],
      })
      expect(held.info.role).toBe("user")
      expect(yield* ctx.llm.calls).toBe(1)
      const refused = yield* ctx.prompt.sendNow(ctx.chat.id).pipe(Effect.flip)
      expect(refused).toMatchObject({ _tag: "SessionSendNowRefusedError", reason: "paused" })
      expect((yield* ctx.pauses.get(ctx.chat.id))?.held).toEqual([
        { messageID: held.info.id, at: held.info.time.created, delivery },
      ])

      const released: GlobalEvent[] = []
      const listener = (event: GlobalEvent) => {
        if (event.payload?.type === "session.pause.released") released.push(event)
      }
      GlobalBus.on("event", listener)
      yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", listener)))
      yield* ctx.llm.text("answer to the held prompt")
      yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
      yield* ctx.llm.wait(2)
      yield* idle(ctx.chat.id)
      expect(JSON.stringify((yield* ctx.llm.inputs)[1])).toContain("held words")
      expect(released.map((event) => event.payload.properties.held[0].messageID)).toEqual([held.info.id])
    }),
  { git: true },
  60_000,
)

it.instance(
  "unpause with a composer selection updates the held prompt, not the completed turn or ignored notices",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = ctx.chat.id
      yield* ctx.llm.text("finished")
      const previous = text(sessionID, "previous question", { variant: "high" })
      yield* ctx.prompt.prompt(previous)
      yield* ctx.prompt.pause({ sessionID })
      const held = text(sessionID, "held question", { variant: "high" })
      yield* ctx.prompt.prompt(held)
      const notice = yield* ctx.prompt.prompt({
        ...text(sessionID, "ignored"),
        noReply: true,
        parts: [{ type: "text", text: "ignored", ignored: true }],
      })
      yield* ctx.llm.text("resumed")

      const model = other
      const input = { sessionID, selection: { agent: "plan", model } }
      yield* ctx.prompt.unpause(input)
      yield* ctx.llm.wait(2)
      yield* idle(sessionID)

      const messages = yield* ctx.sessions.messages({ sessionID })
      expect(messages.findLast((msg) => msg.info.role === "assistant")?.info).toMatchObject({
        parentID: held.messageID,
        agent: "plan",
        modelID: model.modelID,
      })
      const users = messages.flatMap((msg) => (msg.info.role === "user" ? [msg.info] : []))
      expect(users.find((msg) => msg.id === held.messageID)?.model).toEqual(model)
      expect(users.find((msg) => msg.id === previous.messageID)?.model.variant).toBe("high")
      expect(users.find((msg) => msg.id === notice.info.id)?.model).toEqual(ref)
      expect(
        messages
          .filter((msg) => msg.info.role === "user" && msg.parts.some((part) => part.type === "text" && !part.ignored))
          .map((msg) => msg.info.id),
      ).toEqual([previous.messageID, held.messageID])
      expect((yield* ctx.sessions.get(sessionID)).model).toEqual({
        providerID: model.providerID,
        id: model.modelID,
        variant: "default",
      })
    }),
  { git: true },
)

const waitForOpeningSnapshot = (sessions: Session.Interface, sessionID: SessionID) =>
  pollWithTimeout(
    sessions.messages({ sessionID }).pipe(Effect.map((messages) =>
      messages.flatMap(({ parts }) => parts).find((part) => part.type === "step-start" && part.snapshot),
    )),
    "the active step never recorded its opening snapshot",
    "30 seconds",
  )

/** A first step held at the model and a pause that waits for it; `ends` lets the step end, with that error. */
const pausedFailingStep = Effect.fn("test.pausedFailingStep")(function* () {
  const ctx = yield* setup()
  const sessionID = ctx.chat.id
  const gate = yield* Deferred.make<void>()
  yield* ctx.llm.push(httpError(400, { error: { message: "refused" } }, Effect.runPromise(Deferred.await(gate))))
  const active = text(sessionID, "active question")
  const turn = yield* ctx.prompt.prompt(active).pipe(Effect.forkChild)
  yield* awaitWithTimeout(ctx.llm.wait(1), "the first step never reached the model", "60 seconds")
  const { pause } = yield* ctx.prompt.pause({ sessionID })
  expect(pause.state).toBe("pending")
  const unpause = (guarded: boolean) =>
    ctx.prompt.unpause({
      sessionID,
      ...(guarded && { expectedPauseAt: pause.at, expectedPauseSource: pause.source }),
      selection: { agent: "plan", model: other },
    })
  const wait = Effect.gen(function* () {
    const waiting = text(sessionID, "waiting question")
    yield* awaitWithTimeout(ctx.prompt.prompt(waiting), "the waiting prompt was not held by the pause", "60 seconds")
    return waiting
  })
  const ends = (error: "APIError" | "MessageAbortedError") => Deferred.succeed(gate, undefined).pipe(
    Effect.andThen(settledWithin(ctx, sessionID, Fiber.await(turn), "the failed turn never ended")),
    Effect.andThen(ctx.sessions.messages({ sessionID })),
    Effect.map((messages) => {
      const step = messages.find(({ info }) => info.role === "assistant" && info.parentID === active.messageID)?.info
      expect(step?.role === "assistant" && step.error?.name).toBe(error)
    }),
  )
  const later = Effect.gen(function* () {
    yield* ctx.llm.text("answered the later prompt")
    const input = text(sessionID, "later question")
    yield* settledWithin(ctx, sessionID, ctx.prompt.prompt(input), "the later prompt was never answered")
    yield* idle(sessionID)
    return input
  })
  // What each prompt of the session runs on, by the profile stored with it.
  const profiles = ctx.sessions.messages({ sessionID }).pipe(Effect.map((messages) =>
    messages.flatMap((message) => message.info.role === "user" && !MessageV2.isNotice(message)
      ? [[message.info.id, message.info.agent, message.info.model.modelID]] : [])))
  return { ...ctx, sessionID, gate, active, turn, unpause, wait, ends, fail: ends("APIError"), later, profiles }
})

for (const guarded of [false, true]) {
  const action = guarded ? "guarded unpause" : "unpause"
  it.instance(
    `${action} during a step that fails gives its selection to the prompt that waits, and to no later one`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* pausedFailingStep()
        const waiting = yield* ctx.wait
        yield* ctx.llm.text("answered the waiting prompt")
        yield* ctx.unpause(guarded)
        yield* ctx.fail
        yield* settledWithin(ctx, ctx.sessionID, ctx.llm.wait(2), "the waiting prompt was never answered")
        yield* idle(ctx.sessionID)
        const later = yield* ctx.later

        const history = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
        expect(
          history.flatMap(({ info }) => (info.role === "assistant" ? [[info.parentID, info.agent, info.modelID]] : [])),
        ).toEqual([
          [ctx.active.messageID, "build", ref.modelID],
          [waiting.messageID, "plan", other.modelID],
          [later.messageID, "build", ref.modelID],
        ])
      }),
    { git: true },
    120_000,
  )

  it.instance(
    `a newer ${action} decides for the prompt that waits, also while the run after the failed step has begun`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* pausedFailingStep()
        const { sessionID } = ctx
        const waiting = yield* ctx.wait
        yield* ctx.unpause(guarded)
        const { pause } = yield* ctx.prompt.pause({ sessionID })
        expect(pause.state).toBe("pending")
        // The failed run marks the pause as it ends. The next read of the pause is the one the run after it makes.
        const events = yield* EventV2Bridge.Service
        const gate = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
        let armed = false
        const off = yield* events.listen((event) => {
          if (armed || event.type !== SessionStatus.Event.Status.type) return Effect.void
          const { status } = event.data as { status: SessionStatus.Info }
          if (status.paused?.state !== "paused") return Effect.void
          armed = true
          pauseReadGate.current = gate
          return Effect.void
        })
        yield* Effect.gen(function* () {
          yield* ctx.llm.text("answered the waiting prompt")
          yield* Deferred.succeed(ctx.gate, undefined)
          yield* awaitWithTimeout(Deferred.await(gate.reached), "no run followed the failed one", "60 seconds")
          yield* ctx.prompt.unpause({
            sessionID,
            ...(guarded && { expectedPauseAt: pause.at, expectedPauseSource: pause.source }),
            selection: { agent: "build", model: other },
          })
          yield* Deferred.succeed(gate.release, undefined)
          yield* settledWithin(ctx, sessionID, ctx.llm.wait(2), "the waiting prompt was never answered")
          yield* idle(sessionID)
        }).pipe(Effect.ensuring(Effect.gen(function* () {
          pauseReadGate.current = undefined
          yield* off
          yield* Deferred.succeed(gate.release, undefined)
        })))

        expect(yield* ctx.profiles).toEqual([
          [ctx.active.messageID, "build", ref.modelID],
          [waiting.messageID, "build", other.modelID],
        ])
      }),
    { git: true },
    120_000,
  )

  it.instance(
    `${action} gives its selection to the prompt that waits when the step fails before the unpause is done`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* pausedFailingStep()
        const { sessionID } = ctx
        const waiting = yield* ctx.wait
        const releasing = yield* Deferred.make<void>()
        const go = yield* Deferred.make<void>()
        yield* ctx.llm.text("answered the waiting prompt")
        const unpaused = yield* ctx.unpause(guarded).pipe(
          Effect.provideService(ChatMessageFixture, (parts) =>
            isUnpauseNotice(parts)
              ? Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Deferred.await(go)))
              : Effect.void,
          ),
          Effect.forkScoped,
        )
        yield* Effect.addFinalizer(() => Deferred.succeed(go, undefined))
        yield* awaitWithTimeout(Deferred.await(releasing), "the unpause never wrote its notice", "15 seconds")
        yield* ctx.fail
        yield* idle(sessionID)
        expect(yield* ctx.llm.calls).toBe(1)
        yield* Deferred.succeed(go, undefined)
        yield* awaitWithTimeout(Fiber.join(unpaused), "the unpause never returned", "15 seconds")
        yield* settledWithin(ctx, sessionID, ctx.llm.wait(2), "the waiting prompt was never answered")
        yield* idle(sessionID)

        expect(yield* ctx.profiles).toEqual([
          [ctx.active.messageID, "build", ref.modelID],
          [waiting.messageID, "plan", other.modelID],
        ])
      }),
    { git: true },
    120_000,
  )

  it.instance(
    `${action} with a selection whose run is refused does not keep later selections alive`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* setup()
        const sessionID = ctx.chat.id
        const { pause } = yield* ctx.prompt.pause({ sessionID })
        const waiting = text(sessionID, "waiting question")
        yield* ctx.prompt.prompt(waiting)
        const refused = yield* Effect.acquireRelease(
          Effect.sync(() => spyOn(OwnerQuiescence, "fork").mockImplementation(() =>
            Effect.die(new OwnerQuiescence.Sealed({ generation: 0 })))),
          (spy) => Effect.sync(() => spy.mockRestore()),
        )
        const selection = { agent: "plan", model: other }
        const exit = yield* ctx.prompt.unpause({
          sessionID,
          ...(guarded && { expectedPauseAt: pause.at, expectedPauseSource: pause.source }),
          selection,
        }).pipe(Effect.exit)
        expect(refused).toHaveBeenCalledTimes(1)
        expect(Exit.isFailure(exit)).toBe(true)

        LeftSelection.leave(sessionID, { selection, inputs: new Set([waiting.messageID]) })
        LeftSelection.rest(sessionID)
        expect(LeftSelection.get(sessionID)).toBeUndefined()
      }),
    { git: true },
    60_000,
  )

  it.instance(
    `a Stop after a ${action} with a selection ends the selection too`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* pausedFailingStep()
        const waiting = yield* ctx.wait
        yield* ctx.unpause(guarded)
        yield* ctx.prompt.cancel(ctx.sessionID, { requester: "tui", endsTurn: true })
        yield* ctx.ends("MessageAbortedError")
        yield* idle(ctx.sessionID)
        // A second answer in case the waiting prompt gets a turn of its own.
        yield* ctx.llm.text("answered another prompt")
        const later = yield* ctx.later

        expect(yield* ctx.profiles).toEqual(
          [ctx.active, waiting, later].map(({ messageID }) => [messageID, "build", ref.modelID]),
        )
      }),
    { git: true },
    120_000,
  )

  for (const [name, item] of [
    ["fails", (gate: Promise<void>) => httpError(400, { error: { message: "refused" } }, gate)],
    ["ends the turn", (gate: Promise<void>) => reply().wait(gate).text("finished").stop()],
  ] as const) it.instance(
    `${action} gives its selection to the prompt that waits also when another one is sent on the old model before the step ${name}`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* setup()
        const sessionID = ctx.chat.id
        const gate = yield* Deferred.make<void>()
        yield* ctx.llm.push(item(Effect.runPromise(Deferred.await(gate))))
        yield* ctx.llm.text("answered the waiting prompt")
        yield* ctx.llm.text("answered the later prompt")
        const active = text(sessionID, "active question")
        const turn = yield* ctx.prompt.prompt(active).pipe(Effect.forkChild)
        yield* awaitWithTimeout(ctx.llm.wait(1), "the first step never reached the model", "60 seconds")
        const { pause } = yield* ctx.prompt.pause({ sessionID })
        const waiting = text(sessionID, "waiting question")
        yield* ctx.prompt.prompt(waiting)
        yield* ctx.prompt.unpause({
          sessionID,
          ...(guarded && { expectedPauseAt: pause.at, expectedPauseSource: pause.source }),
          selection: { agent: "plan", model: other },
        })
        const later = text(sessionID, "later question")
        const sent = yield* ctx.prompt.prompt(later).pipe(Effect.forkChild)
        yield* pollWithTimeout(ctx.sessions.messages({ sessionID }).pipe(Effect.map((messages) =>
          messages.some(({ info }) => info.id === later.messageID) || undefined)), "the later prompt was never stored")
        yield* Deferred.succeed(gate, undefined)
        yield* settledWithin(ctx, sessionID, Fiber.await(turn), "the first turn never ended")
        yield* settledWithin(ctx, sessionID, Fiber.await(sent), "the later prompt was never answered")
        yield* idle(sessionID)

        const history = yield* ctx.sessions.messages({ sessionID })
        expect(
          history.flatMap(({ info }) => (info.role === "assistant" ? [[info.parentID, info.agent, info.modelID]] : [])),
        ).toEqual([
          [active.messageID, "build", ref.modelID],
          [waiting.messageID, "plan", other.modelID],
          [later.messageID, "build", ref.modelID],
        ])
        // The later prompt chose for the session.
        expect(yield* ctx.sessions.get(sessionID)).toMatchObject({ agent: "build", model: { id: ref.modelID } })
      }),
    { git: true },
    120_000,
  )

  for (const withdraw of [false, true]) {
    it.instance(
      `${action} during a step that fails leaves no selection behind when ${withdraw ? "the prompt that waited is withdrawn" : "no prompt waits"}`,
      () =>
        Effect.gen(function* () {
          const ctx = yield* pausedFailingStep()
          const waiting = withdraw ? yield* ctx.wait : undefined
          yield* ctx.unpause(guarded)
          if (waiting) yield* ctx.prompt.unqueue({ sessionID: ctx.sessionID, messageID: waiting.messageID })
          yield* ctx.fail
          yield* idle(ctx.sessionID)
          const later = yield* ctx.later

          expect(yield* ctx.profiles).toEqual([ctx.active, later].map(({ messageID }) => [messageID, "build", ref.modelID]))
          expect(yield* ctx.sessions.get(ctx.sessionID)).toMatchObject({ agent: "build", model: { id: ref.modelID } })
        }),
      { git: true },
      120_000,
    )
  }

  it.instance(
    `${action} during a pending step applies its selection to the continuation, not the later turn-end prompt`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* setup({ queued_prompts: "turn_end" })
        const sessionID = ctx.chat.id
        const gate = yield* Deferred.make<void>()
        yield* ctx.llm.push(
          reply()
            .wait(Effect.runPromise(Deferred.await(gate)))
            .tool("bash", {
              command: "printf resume-tool-output",
              description: "resume tool",
            }),
        )
        const active = text(sessionID, "active question")
        const turn = yield* ctx.prompt.prompt(active).pipe(Effect.forkChild)
        yield* awaitWithTimeout(ctx.llm.wait(1), "the first step never reached the model", "60 seconds")
        yield* waitForOpeningSnapshot(ctx.sessions, sessionID)
        const { pause } = yield* ctx.prompt.pause({ sessionID })
        expect(pause.state).toBe("pending")
        const queued = text(sessionID, "later question")
        yield* awaitWithTimeout(ctx.prompt.prompt(queued), "the later prompt was not held by the pause", "60 seconds")
        expect((yield* ctx.pauses.get(sessionID))?.held?.map((item) => item.messageID)).toEqual([queued.messageID])
        yield* ctx.llm.text("continued")
        yield* ctx.llm.text("answered the later prompt")

        const model = { ...other, variant: "high" }
        yield* ctx.prompt.unpause({
          sessionID,
          ...(guarded && { expectedPauseAt: pause.at, expectedPauseSource: pause.source }),
          selection: { agent: "plan", model },
        })
        yield* Deferred.succeed(gate, undefined)
        yield* settledWithin(ctx, sessionID, Fiber.join(turn), "the resumed turn never ended")
        yield* settledWithin(ctx, sessionID, ctx.llm.wait(3), "the later prompt was never answered")
        yield* idle(sessionID)

        const history = yield* ctx.sessions.messages({ sessionID })
        expect(
          history.flatMap(({ info }) =>
            info.role === "assistant" ? [[info.parentID, info.agent, info.modelID, info.variant]] : [],
          ),
        ).toEqual([
          [active.messageID, "build", ref.modelID, undefined],
          [active.messageID, "plan", model.modelID, "high"],
          [queued.messageID, "build", ref.modelID, undefined],
        ])
        const requests = yield* ctx.llm.inputs
        expect(requests.map((request) => request.model)).toEqual([ref.modelID, model.modelID, ref.modelID])
        expect(JSON.stringify(requests[1].messages)).toContain("resume-tool-output")
        expect(JSON.stringify(requests[1].messages)).not.toContain("later question")
      }),
    { git: true },
    120_000,
  )

  it.instance(
    `${action} with a composer selection does not rewrite a pending step that finishes the turn`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* setup()
        const sessionID = ctx.chat.id
        const gate = yield* Deferred.make<void>()
        yield* ctx.llm.push(
          reply()
            .wait(Effect.runPromise(Deferred.await(gate)))
            .text("finished")
            .stop(),
        )
        const user = text(sessionID, "finish in one step", { variant: "low" })
        const turn = yield* ctx.prompt.prompt(user).pipe(Effect.forkChild)
        yield* awaitWithTimeout(ctx.llm.wait(1), "the step never reached the model", "60 seconds")
        yield* waitForOpeningSnapshot(ctx.sessions, sessionID)
        const { pause } = yield* ctx.prompt.pause({ sessionID })
        expect(pause.state).toBe("pending")
        const before = yield* ctx.sessions.get(sessionID)

        yield* ctx.prompt.unpause({
          sessionID,
          ...(guarded && { expectedPauseAt: pause.at, expectedPauseSource: pause.source }),
          selection: { agent: "plan", model: other },
        })
        yield* Deferred.succeed(gate, undefined)
        yield* settledWithin(ctx, sessionID, Fiber.join(turn), "the turn never ended")
        yield* idle(sessionID)

        const messages = yield* ctx.sessions.messages({ sessionID })
        expect(messages.find((msg) => msg.info.id === user.messageID)?.info).toMatchObject({
          agent: "build",
          model: { ...ref, variant: "low" },
        })
        expect(yield* ctx.sessions.get(sessionID)).toMatchObject({ agent: before.agent, model: before.model })
        expect(yield* ctx.llm.calls).toBe(1)
      }),
    { git: true },
    120_000,
  )
}

it.instance(
  "unpause at async admission answers the held prompt",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      yield* ctx.prompt.pause({ sessionID: ctx.chat.id })
      yield* ctx.llm.text("answer to the admitted prompt")
      const input = text(ctx.chat.id, "admitted while paused")
      const admission = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
      const turn = yield* ctx.prompt.prompt(input, admission).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(admission), "prompt did not acknowledge admission", "15 seconds")

      yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
      yield* Fiber.join(turn)
      yield* awaitWithTimeout(ctx.llm.wait(1), "unpause stranded the acknowledged prompt", "10 seconds")
      yield* idle(ctx.chat.id)
      expect(JSON.stringify((yield* ctx.llm.inputs)[0])).toContain("admitted while paused")
      expect(yield* ctx.llm.calls).toBe(1)
    }),
  { git: true },
  60_000,
)

it.instance(
  "a new message that asks to unpause runs the deferred calls first, then itself",
  () =>
    Effect.gen(function* () {
      const ctx = yield* pausedWithThreeCalls()
      yield* ctx.llm.text("answer to the new message")
      yield* settledWithin(
        ctx,
        ctx.chat.id,
        ctx.prompt.prompt(text(ctx.chat.id, "new words", { unpause: true })),
        "the unpausing message never finished its turn",
      )
      expect(yield* ctx.llm.calls).toBe(2)
      expect(
        toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id })).map((part) => part.state.status),
      ).toEqual(["completed", "completed", "completed"])
      const body = JSON.stringify((yield* ctx.llm.inputs)[1])
      expect(body.indexOf("three-output")).toBeGreaterThan(-1)
      expect(body.indexOf("new words")).toBeGreaterThan(body.indexOf("three-output"))
      expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()
    }),
  { git: true },
  120_000,
)

for (const origin of ["human", "machine", undefined] as const) {
  it.instance(`automatic API unpause records a hook's ${origin ?? "unknown"} prompt origin only if it is machine`, () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const messageID = MessageID.ascending()
      const plugin = path.join(directory, "prompt-origin.js")
      const fs = yield* FSUtil.Service
      yield* fs.writeWithDirs(plugin, `export default async () => ({
        "chat.message": async (input, output) => {
          if (input.messageID === ${JSON.stringify(messageID)}) {
            output.vibetermPausePromptOrigin = ${JSON.stringify(origin)}
          }
        },
      })`)
      const ctx = yield* setup({ plugin: [pathToFileURL(plugin).href] })
      const sessionID = ctx.chat.id
      yield* ctx.prompt.pause({ sessionID })
      yield* ctx.llm.text("answer to the unpausing prompt")
      const input = {
        ...text(sessionID, "unpausing prompt", { messageID, unpause: true }),
        vibetermPausePromptOrigin: "machine",
        parts: [{ type: "text" as const, text: "unpausing prompt", metadata: { vibetermPausePromptOrigin: "machine" } }],
      }

      yield* ctx.prompt.prompt(input)

      const notices = (yield* ctx.sessions.messages({ sessionID })).flatMap((message) =>
        message.parts.filter(
          (part): part is SessionV1.TextPart => part.type === "text" && part.metadata?.pause?.action === "unpause",
        ),
      )
      expect(notices).toHaveLength(1)
      const [notice] = notices
      expect(notice?.ignored).toBe(true)
      expect(notice?.text).toEndWith("Unpaused by the API (prompt).")
      expect(notice?.metadata?.pause.source).toStrictEqual({ kind: "api", client: "prompt", ...(origin === "machine" && { origin }) })
    }),
  )
}

for (const [what, stopped] of (["an unpause", "a prompt", "a ! command"] as const).flatMap(
  (what) => [[what, false], [what, true]] as const,
))
  it.instance(stopped
    ? `${what} that is stopped while it waits for an undo leaves the undo open`
    : `${what} during an undo begins once the undo is over, and without the undone turn`, () =>
    Effect.gen(function* () {
      const ctx = what === "an unpause" ? yield* pausedWithThreeCalls() : yield* setup()
      const sessionID = ctx.chat.id
      const undo = yield* SessionRevert.Service
      const events = yield* EventV2Bridge.Service
      if (what !== "an unpause") {
        yield* ctx.llm.text("the first answer")
        yield* ctx.prompt.prompt(text(sessionID, "do the work"))
      }
      const turn = (yield* ctx.sessions.messages({ sessionID }))[0]!.info.id
      const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
      // Sent when the files are back and before the undo is stored.
      const off = yield* events.listen((event) => event.type === Session.Event.Diff.type
        ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go))) : Effect.void)
      yield* Effect.addFinalizer(() => off)
      const undone = yield* undo.revert({ sessionID, messageID: turn }).pipe(Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(reached), "the undo never came that far", "15 seconds")

      const marker = path.join(ctx.directory, "marker")
      if (what === "a prompt") yield* ctx.llm.text("the next answer")
      const begun = yield* (what === "an unpause" ? ctx.prompt.unpause({ sessionID }).pipe(Effect.asVoid)
        : what === "a prompt" ? ctx.prompt.prompt(text(sessionID, "do this instead")).pipe(Effect.asVoid)
        : ctx.prompt.shell({ sessionID, agent: "build", model: ref, command: `echo ran > '${marker}'` }).pipe(Effect.asVoid)
      ).pipe(Effect.forkScoped)
      const status = yield* SessionStatus.Service
      yield* pollWithTimeout(
        status.get(sessionID).pipe(Effect.map(({ type }) => type === "busy" || undefined)), "nothing began", "15 seconds")
      const marked = yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(SessionAbort, "markCanceled")), (spy) => Effect.sync(() => spy.mockRestore()))
      // The Stop of a command returns only once the undo is over.
      const stop = stopped
        ? yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped) : undefined
      if (stop) yield* pollWithTimeout(
        Effect.sync(() => marked.mock.calls.length > 0 || undefined), "the Stop never reached it", "15 seconds")
      yield* Deferred.succeed(go, undefined)
      yield* awaitWithTimeout(Fiber.join(undone), "the undo never returned", "15 seconds")
      const ended = yield* awaitWithTimeout(Fiber.await(begun), "what began during the undo never returned", "15 seconds")
      if (!stopped) expect(Exit.isSuccess(ended)).toBe(true)
      if (stop) yield* awaitWithTimeout(Fiber.join(stop), "the Stop never returned", "15 seconds")
      yield* idle(sessionID)

      if (stopped) {
        expect((yield* ctx.sessions.get(sessionID)).revert?.messageID).toBe(turn)
        expect((yield* ctx.sessions.messages({ sessionID })).some(({ info }) => info.id === turn)).toBe(true)
        expect(yield* ctx.llm.calls).toBe(1)
        expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
        return
      }
      expect((yield* ctx.sessions.get(sessionID)).revert).toBeUndefined()
      expect((yield* ctx.sessions.messages({ sessionID })).some(({ info }) => info.id === turn)).toBe(false)
      expect(yield* ctx.llm.calls).toBe(what === "a prompt" ? 2 : 1)
      if (what === "a prompt") expect(JSON.stringify((yield* ctx.llm.inputs).at(-1))).not.toContain("do the work")
      if (what === "a ! command") expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(true)
    }),
    { git: true },
    60_000,
  )

it.instance("a transfer during prompt preparation leaves the pause and armed revert unchanged", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    yield* ctx.prompt.pause({ sessionID })
    const old = yield* ctx.prompt.prompt(text(sessionID, "stored before transfer", { noReply: true }))
    yield* ctx.sessions.setRevert({ sessionID, revert: { messageID: old.info.id }, summary: undefined })
    const before = yield* ctx.sessions.get(sessionID)
    const history = yield* ctx.sessions.messages({ sessionID })
    const transfer = moveHome(sessionID).pipe(Effect.provideService(Database.Service, yield* Database.Service))

    const result = yield* ctx.prompt.prompt(text(sessionID, "not admitted", { unpause: true })).pipe(
      Effect.provideService(BeforeChatMessage, transfer),
      Effect.result,
    )

    expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "WrongExecutionHome", sessionId: sessionID } })
    const after = yield* ctx.sessions.get(sessionID)
    expect(after.revert).toEqual(before.revert)
    expect(after.metadata?.pause).toEqual(before.metadata?.pause)
    expect(yield* ctx.sessions.messages({ sessionID })).toEqual(history)
  }),
)

it.instance("a transfer after the prompt commits refuses its runner without undoing admission", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const accepted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
    const input = text(sessionID, "committed before transfer")
    const { db } = yield* Database.Service
    const transfer = Effect.gen(function* () {
      yield* moveHome(sessionID)
      yield* db.update(SessionTable).set({ time_updated: 123 }).where(eq(SessionTable.id, sessionID)).run().pipe(Effect.orDie)
    }).pipe(Effect.provideService(Database.Service, yield* Database.Service))

    const result = yield* ctx.prompt.prompt(input, accepted).pipe(
      Effect.provideService(BeforeRun, transfer),
      Effect.result,
    )

    expect(result).toMatchObject({
      _tag: "Failure", failure: { _tag: "ExecutionHomeChangedAfterAdmission", sessionId: sessionID },
    })
    expect(yield* Deferred.await(accepted).pipe(Effect.result)).toMatchObject({ _tag: "Success" })
    const stored = yield* ctx.sessions.messages({ sessionID })
    expect(stored.map((message) => message.info.id)).toEqual([input.messageID])
    expect(stored[0]?.parts[0]).toMatchObject({ type: "text", text: "committed before transfer" })
    expect((yield* ctx.sessions.get(sessionID)).time.updated).toBe(123)
    expect(yield* ctx.llm.calls).toBe(0)
  }),
)

it.instance(
  "discard settles the deferred calls as not run and keeps the session paused",
  () =>
    Effect.gen(function* () {
      const ctx = yield* pausedWithThreeCalls()
      expect(yield* ctx.prompt.discard({ sessionID: ctx.chat.id })).toEqual({ sessionID: ctx.chat.id, discarded: 3 })
      const parts = toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))
      expect(parts.map((part) => part.state.status === "error" && part.state.error)).toEqual([
        "not run: discarded by /discard",
        "not run: discarded by /discard",
        "not run: discarded by /discard",
      ])
      expect((yield* ctx.pauses.get(ctx.chat.id))?.state).toBe("paused")
      expect(yield* ctx.llm.calls).toBe(1)

      yield* ctx.llm.text("understood")
      expect((yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })).deferred).toBe(0)
      yield* ctx.llm.wait(2)
      yield* idle(ctx.chat.id)
      expect(JSON.stringify((yield* ctx.llm.inputs)[1])).toContain("not run: discarded by /discard")
    }),
  { git: true },
  240_000,
)

it.instance(
  "an abort keeps the deferred calls, and the pause, for unpause",
  () =>
    Effect.gen(function* () {
      const ctx = yield* pausedWithThreeCalls()
      yield* ctx.prompt.cancel(ctx.chat.id)
      expect(toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id })).every(SessionPause.isDeferred)).toBe(
        true,
      )
      expect((yield* ctx.pauses.get(ctx.chat.id))?.state).toBe("paused")
    }),
  { git: true },
  240_000,
)

// The pause comes while the response streams, so the tool call is deferred. Then the turn is stopped: still in that step,
// when the step is over and the loop has not reported the pause yet, or once the session rests and nothing runs.
for (const [where, by] of (["in", "after", "at rest after"] as const).flatMap((where) => [[where, "person"], [where, "program"]] as const))
  it.instance(`${by === "person" ? "a person's Stop settles" : "a program's abort keeps"} the deferred calls when it comes ${where} their step`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = ctx.chat.id
      const marker = path.join(ctx.directory, "marker")
      const gate = yield* Deferred.make<void>()
      const hold = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>(), unpaused: true as const }
      const step = reply().wait(Effect.runPromise(Deferred.await(gate))).tool("bash", { command: `echo ran >> '${marker}'`, description: "work" })
      yield* ctx.llm.push(where === "in" ? step.hang() : step)
      const turn = yield* ctx.prompt.prompt(text(sessionID, "stopped work")).pipe(Effect.forkScoped)
      yield* ctx.llm.wait(1)
      yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
      if (where === "after") settleHold.current = hold
      const release = Effect.suspend(() => {
        settleHold.current = undefined
        return Deferred.succeed(hold.release, undefined)
      })
      const calls = ctx.sessions.messages({ sessionID }).pipe(Effect.map(toolParts))
      yield* Deferred.succeed(gate, undefined)
      yield* Effect.gen(function* () {
        yield* pollWithTimeout(calls.pipe(Effect.map((parts) => parts.some(SessionPause.isDeferred) || undefined)), "the call was never deferred", "15 seconds")
        if (where === "after") yield* awaitWithTimeout(Deferred.await(hold.reached), "the step never ended", "15 seconds")
        if (where === "at rest after") {
          yield* awaitWithTimeout(Fiber.await(turn), "the paused turn never ended", "15 seconds")
          yield* stoppedAtBoundary(ctx.pauses, sessionID)
          yield* idle(sessionID)
        }
        const stop = yield* ctx.prompt.cancel(sessionID, by === "person" ? { requester: "tui", endsTurn: true } : { requester: "api" }).pipe(Effect.forkScoped)
        yield* release
        yield* awaitWithTimeout(Fiber.join(stop), "the Stop never returned", "15 seconds")
      }).pipe(Effect.ensuring(release))
      yield* awaitWithTimeout(Fiber.await(turn), "the stopped turn never ended", "15 seconds")
      if (by === "program") return expect((yield* calls).map(SessionPause.isDeferred)).toEqual([true])
      expect((yield* calls).map((part) => part.state.status === "error" && part.state.error)).toEqual([SessionPause.STOPPED_CALL])

      for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
      expect(yield* ctx.prompt.unpause({ sessionID, selection: { agent: "build", model: ref } })).toMatchObject({ changed: true, deferred: 0 })
      yield* idle(sessionID)
      const next = text(sessionID, "do this instead")
      const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the next prompt never returned", "15 seconds")
      expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
      expect(yield* ctx.llm.calls).toBe(2)
      expect(JSON.stringify((yield* ctx.llm.inputs).at(-1))).toContain(SessionPause.STOPPED_CALL)
      expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
    }),
    { git: true },
    60_000,
  )

// The park pinned the prompt of the refused step, and the Stop then ended that turn.
for (const [label, lift] of [["the prompt that lifts the park", "prompt"], ["a prompt held before the Stop", "before"], ["a prompt held after the Stop", "after"]] as const)
  it.instance(`a Stop on a session that rests in a park after a tool step leaves ${label} its answer`, () =>
    Effect.gen(function* () {
      const ctx = yield* refusedAfterTool(() => Effect.void)
      const { sessionID } = ctx
      const next = text(sessionID, "do this instead")
      if (lift === "before") yield* ctx.prompt.prompt(next)
      yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
      expect((yield* cancelMarks(ctx, sessionID)).ended).toEqual(["cancel"])
      if (lift === "after") yield* ctx.prompt.prompt(next)
      if (lift !== "prompt") expect((yield* ctx.pauses.get(sessionID))?.held).toHaveLength(1)

      const calls = yield* ctx.llm.calls
      for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
      if (lift === "prompt")
        yield* awaitWithTimeout(ctx.prompt.prompt({ ...next, unpause: true }), "the next prompt never returned", "15 seconds")
      else yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
      yield* awaitWithTimeout(ctx.llm.wait(calls + 1), "the prompt never reached the model", "15 seconds")
      yield* idle(sessionID)
      const answer = assistants(yield* ctx.sessions.messages({ sessionID })).at(-1)
      expect(answer?.info).toMatchObject({ role: "assistant", parentID: next.messageID })
      expect(yield* ctx.llm.calls).toBe(calls + 1)
    }),
    { git: true },
    60_000,
  )

it.instance("an unpause after a Stop on a session that rests in a park after a tool step starts nothing", () =>
  Effect.gen(function* () {
    const { sessionID, ...ctx } = yield* refusedAfterTool(() => Effect.void)
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    const calls = yield* ctx.llm.calls
    for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
    yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
    const next = text(sessionID, "do this instead")
    const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the next prompt never returned", "15 seconds")
    expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
    expect(yield* ctx.llm.calls).toBe(calls + 1)
  }),
  { git: true },
  60_000,
)

// The paused run has stored that it stopped and only saves its last snapshots, and whoever sent its prompt is gone. The next
// prompt lifts the pause before the Stop has settled the deferred calls: while that run still ends, or once the Stop reads
// the history.
for (const byName of [false, true]) for (const sent of ["while the run still ends", "while the Stop stores its marks"] as const)
  it.instance(`a prompt that lifts the pause ${sent} runs no deferred call of the turn stopped ${byName ? "by name" : "with Stop"}`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = ctx.chat.id
      const marker = path.join(ctx.directory, "marker")
      const gate = yield* Deferred.make<void>()
      const [canceling, reading, read] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>()])
      // A run that stopped for a pause waits for its snapshots three times. In the last one it is closing.
      const holds = yield* Effect.forEach([1, 2, 3], () => Effect.all({ reached: Deferred.make<void>(), release: Deferred.make<void>() }))
      const release = Effect.suspend(() => {
        settleHold.current = undefined
        return Effect.forEach([...holds.map((hold) => hold.release), read], (open) => Deferred.succeed(open, undefined), { discard: true })
      })
      yield* ctx.llm.push(reply().wait(Effect.runPromise(Deferred.await(gate))).tool("bash", { command: `echo ran >> '${marker}'`, description: "work" }))
      const turn = yield* ctx.prompt.prompt(text(sessionID, "stopped work")).pipe(Effect.forkScoped)
      yield* ctx.llm.wait(1)
      yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
      settleHold.current = holds[0]
      yield* Deferred.succeed(gate, undefined)
      yield* Effect.gen(function* () {
        for (const [index, hold] of holds.entries()) {
          yield* awaitWithTimeout(Deferred.await(hold.reached), `the paused run never waited for its snapshots (${index + 1})`, "15 seconds")
          if (!holds[index + 1]) break
          settleHold.current = holds[index + 1]
          yield* Deferred.succeed(hold.release, undefined)
        }
        yield* Fiber.interrupt(turn)
        const runs = yield* SessionRunState.Service
        const run = yield* runs.current(sessionID)
        if (!run) return yield* Effect.die(new Error("the paused run was over too early"))
        const { cancel, cancelRun } = runs
        yield* Effect.acquireRelease(
          Effect.sync(() => [
            spyOn(runs, "cancel").mockImplementationOnce((...args) =>
              Deferred.succeed(canceling, undefined).pipe(Effect.andThen(cancel(...args)))),
            // Once it has the run: one that is over by then is left alone.
            spyOn(runs, "cancelRun").mockImplementationOnce((id, name, options) =>
              cancelRun(id, name, { ...options, taken: (waits) => {
                options.taken(waits)
                Deferred.doneUnsafe(canceling, Effect.void)
              } })),
          ]),
          (spies) => Effect.sync(() => spies.forEach((spy) => spy.mockRestore())),
        )
        const original = MessageV2.filterCompactedEffect
        const reads = yield* Effect.acquireRelease(
          Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect")),
          (spy) => Effect.sync(() => spy.mockRestore()),
        )
        if (sent === "while the Stop stores its marks")
          reads.mockImplementationOnce((id) =>
            Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(read)), Effect.andThen(original(id))))
        const how = { requester: "tui", endsTurn: true } as const
        const stop = yield* (byName ? ctx.prompt.cancelRun(sessionID, run, how) : ctx.prompt.cancel(sessionID, how)).pipe(Effect.forkScoped)
        yield* awaitWithTimeout(Deferred.await(canceling), "the Stop never began", "15 seconds")
        if (sent === "while the Stop stores its marks") {
          yield* Deferred.succeed(holds[2]!.release, undefined)
          yield* awaitWithTimeout(Deferred.await(reading), "the Stop never read the history", "15 seconds")
        }
        for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
        const next = text(sessionID, "do this instead", { unpause: true })
        const answering = yield* ctx.prompt.prompt(next).pipe(Effect.forkScoped)
        yield* pollWithTimeout(
          ctx.pauses.get(sessionID).pipe(Effect.map((pause) => (pause ? undefined : true))), "the prompt never lifted the pause", "15 seconds")
        if (sent === "while the Stop stores its marks")
          yield* pollWithTimeout(
            Effect.sync(() => Busy.stage(sessionID)?.path.some((node) => node.name === "cancel.wait") || undefined),
            "the next run never waited for the marks", "10 seconds")
        yield* release
        yield* awaitWithTimeout(Fiber.join(stop), "the Stop never returned", "15 seconds")
        const answer = yield* awaitWithTimeout(Fiber.join(answering), "the next prompt never returned", "15 seconds")
        expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
      }).pipe(Effect.ensuring(release))
      expect(toolParts(yield* ctx.sessions.messages({ sessionID })).map((part) => part.state.status === "error" && part.state.error))
        .toEqual([SessionPause.STOPPED_CALL])
      expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
      expect(yield* ctx.llm.calls).toBe(2)
    }),
    { git: true },
    60_000,
  )

it.instance("a deferred call that was settled while an earlier one ran is not started", () =>
  Effect.gen(function* () {
    const ctx = yield* pausedWithThreeCalls()
    const sessionID = ctx.chat.id
    const update = ctx.sessions.updatePart
    const last = toolParts(yield* ctx.sessions.messages({ sessionID }))[2]!
    let settled = false
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(ctx.sessions, "updatePart").mockImplementation((part) =>
        Effect.gen(function* () {
          if (!settled && part.type === "tool" && part.state.status === "running") {
            settled = true
            yield* update({
              ...last,
              state: { status: "error", input: last.state.input, error: SessionPause.STOPPED_CALL, time: { start: 1, end: 1 } },
            } satisfies SessionV1.ToolPart)
          }
          return yield* update(part)
        }))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* ctx.llm.text("carried on")
    yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
    yield* awaitWithTimeout(ctx.llm.wait(2), "the unpaused turn never called the model", "15 seconds")
    expect(settled).toBe(true)
    const parts = toolParts(yield* ctx.sessions.messages({ sessionID }))
    expect(parts.map((part) => part.state.status)).toEqual(["completed", "completed", "error"])
    expect(parts[2]?.state).toMatchObject({ error: SessionPause.STOPPED_CALL })
  }),
  { git: true },
  60_000,
)

/** A subagent whose turn waits at its step boundary with a deferred call, paused through its parent. Returns its ID. */
const waitingSubagent = Effect.fn("test.waitingSubagent")(function* (
  ctx: Effect.Success<ReturnType<typeof setup>>,
  launch: "foreground" | "background",
  command = "echo ran",
) {
  const root = ctx.chat.id
  const [parent, below] = [firstUser("delegate"), firstUser("CHILDPROMPT")]
  const gate = yield* Deferred.make<void>()
  yield* ctx.llm.toolMatch(parent, "task", {
    description: "child work", prompt: "CHILDPROMPT", subagent_type: "general", ...(launch === "background" && { background: true }),
  })
  yield* ctx.llm.pushMatch(below, reply().wait(Effect.runPromise(Deferred.await(gate))).tool("bash", { command, description: "work" }))
  if (launch === "background") yield* ctx.llm.textMatch(parent, "parent waiting")
  const turn = yield* ctx.prompt.prompt(text(root, "delegate")).pipe(Effect.forkScoped)
  if (launch === "background") yield* awaitWithTimeout(Fiber.await(turn), "the parent's turn never ended", "15 seconds")
  yield* awaitWithTimeout(ctx.llm.wait(launch === "background" ? 3 : 2), "the subagent never reached the model", "15 seconds")
  const child = (yield* ctx.sessions.children(root))[0]!.id
  yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
  yield* Deferred.succeed(gate, undefined)
  yield* pollWithTimeout(
    ctx.pauses.get(child).pipe(Effect.map((pause) => (pause?.waiter ? true : undefined))), "the subagent never waited for the unpause", "15 seconds")
  expect(toolParts(yield* ctx.sessions.messages({ sessionID: child })).map(SessionPause.isDeferred)).toEqual([true])
  return child
})

// The subagent waits at its step boundary with a deferred call when its parent is stopped.
for (const [launch, by] of (["foreground", "background"] as const).flatMap((launch) => [[launch, "person"], [launch, "program"]] as const))
  it.instance(`${by === "person" ? "a person's Stop settles" : "a program's abort keeps"} the deferred calls of a ${launch} subagent`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const root = ctx.chat.id
      const marker = path.join(ctx.directory, "marker")
      const child = yield* waitingSubagent(ctx, launch, `echo ran >> '${marker}'`)
      const calls = ctx.sessions.messages({ sessionID: child }).pipe(Effect.map(toolParts))
      yield* awaitWithTimeout(
        ctx.prompt.cancel(root, by === "person" ? { requester: "tui", endsTurn: true } : { requester: "api" }), "the parent never stopped", "15 seconds")
      yield* idle(child)
      if (by === "program") return expect((yield* calls).map(SessionPause.isDeferred)).toEqual([true])
      expect((yield* calls).map((part) => part.state.status === "error" && part.state.error)).toEqual([SessionPause.STOPPED_CALL])
      expect((yield* cancelMarks(ctx, child)).ended).toEqual(["cancel"])

      // Nor does the parent's unpause go on with it.
      const before = yield* ctx.llm.calls
      for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.textMatch(firstUser("CHILDPROMPT"), words)
      yield* ctx.prompt.unpause({ sessionID: root, source: { kind: "tui" } })
      expect(yield* ctx.pauses.get(child)).toBeUndefined()
      const next = text(child, "do this instead")
      const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the subagent's next prompt never returned", "15 seconds")
      expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
      expect(yield* ctx.llm.calls).toBe(before + 1)
      expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
    }),
    { git: true },
    60_000,
  )

it.instance("an unpause on another model after a Stop sends the held prompt on that model", () =>
  Effect.gen(function* () {
    const { sessionID, ...ctx } = yield* refusedAfterTool(() => Effect.void)
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* ctx.prompt.prompt(text(sessionID, "do this instead"))
    const calls = yield* ctx.llm.calls
    yield* ctx.llm.text("the next answer")
    yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" }, selection: { agent: "build", model: other } })
    yield* awaitWithTimeout(ctx.llm.wait(calls + 1), "the held prompt never reached the model", "15 seconds")
    yield* idle(sessionID)
    expect(stepInputs(yield* ctx.llm.inputs).at(-1)?.model).toBe(other.modelID)
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
  }),
  { git: true },
  60_000,
)

for (const rests of ["in a park after a tool step", "with deferred calls"] as const)
  it.instance(`an unpause after a Stop on a session that rests ${rests} starts no turn for a waiting note`, () =>
    Effect.gen(function* () {
      const baseline = OwnerQuiescence.status().active
      const ctx = rests === "with deferred calls" ? yield* pausedWithThreeCalls() : yield* refusedAfterTool(() => Effect.void)
      const sessionID = ctx.chat.id
      yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
      yield* ctx.prompt.prompt(text(sessionID, "just a note", { noReply: true }))
      const calls = yield* ctx.llm.calls
      yield* ctx.llm.text("unexpected")
      yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
      yield* ownerSettled(baseline)
      expect(yield* ctx.llm.calls).toBe(calls)
      expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    }),
    { git: true },
    60_000,
  )

it.instance("a background subagent a person stopped does not report to its parent when that one is unpaused", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const baseline = OwnerQuiescence.status().active
    const root = ctx.chat.id
    const child = yield* waitingSubagent(ctx, "background")
    yield* awaitWithTimeout(ctx.prompt.cancel(root, { requester: "tui", endsTurn: true }), "the parent never stopped", "15 seconds")
    const before = { calls: yield* ctx.llm.calls, prompts: (yield* ctx.sessions.messages({ sessionID: root })).length }
    yield* ctx.llm.text("unexpected")
    yield* ctx.prompt.unpause({ sessionID: root })
    expect(yield* ctx.pauses.get(child)).toBeUndefined()
    yield* ownerSettled(baseline)
    const messages = yield* ctx.sessions.messages({ sessionID: root })
    expect(resultParts(messages)).toEqual([])
    expect(messages.filter((msg) => !msg.parts.some((part) => part.type === "text" && part.metadata?.pause)).length)
      .toBe(before.prompts - 1)
    expect(yield* ctx.llm.calls).toBe(before.calls)
  }),
  { git: true },
  60_000,
)

for (const [label, stopped, guarded] of [
  ["never ran", false, false], ["never ran, by an unpause that names its pause,", false, true], ["a person stopped", true, false],
] as const)
  it.instance(`a prompt held for a subagent that ${label} is answered once when its parent is unpaused, which hears nothing of it`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const baseline = OwnerQuiescence.status().active
      const root = ctx.chat.id
      const child = stopped
        ? yield* waitingSubagent(ctx, "background")
        : (yield* ctx.sessions.create({ parentID: root, title: "Child", permission: allowAll })).id
      if (stopped)
        yield* awaitWithTimeout(ctx.prompt.cancel(root, { requester: "tui", endsTurn: true }), "the parent never stopped", "15 seconds")
      else yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
      const held = text(child, "do this instead")
      yield* ctx.prompt.prompt(held)
      const pause = (yield* ctx.pauses.get(root))!
      expect((yield* ctx.pauses.get(child))?.held).toHaveLength(1)
      const calls = yield* ctx.llm.calls
      for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
      yield* ctx.prompt.unpause({ sessionID: root, ...(guarded && { expectedPauseAt: pause.at, expectedPauseSource: pause.source }) })
      yield* awaitWithTimeout(ctx.llm.wait(calls + 1), "the held prompt never reached the model", "15 seconds")
      yield* ownerSettled(baseline)
      const answer = assistants(yield* ctx.sessions.messages({ sessionID: child })).at(-1)
      expect(answer?.info).toMatchObject({ role: "assistant", parentID: held.messageID })
      expect(yield* ctx.llm.calls).toBe(calls + 1)
      expect(resultParts(yield* ctx.sessions.messages({ sessionID: root }))).toEqual([])
      expect(yield* ctx.pauses.get(child)).toBeUndefined()
    }),
    { git: true },
    60_000,
  )

it.instance("a prompt held for a subagent that is paused again as its parent is unpaused is answered after that pause too", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const baseline = OwnerQuiescence.status().active
    const root = ctx.chat.id
    const { id: child } = yield* ctx.sessions.create({ parentID: root, title: "Child", permission: allowAll })
    yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
    const held = text(child, "do this instead")
    yield* ctx.prompt.prompt(held)
    for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
    // The subagent is free by now, and its prompt has no run yet.
    const { reconcile } = ParkedChildRecovery
    let again = false
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(ParkedChildRecovery, "reconcile").mockImplementation((input, deps) => {
        if (input.sessionID !== child || again) return reconcile(input, deps)
        again = true
        return ctx.prompt.pause({ sessionID: child, source: { kind: "tui" } }).pipe(Effect.orDie, Effect.andThen(reconcile(input, deps)))
      })),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* ctx.prompt.unpause({ sessionID: root })
    yield* ownerSettled(baseline)
    expect(again).toBe(true)
    expect(yield* ctx.pauses.get(child)).toBeDefined()
    expect(yield* ctx.llm.calls).toBe(0)

    yield* ctx.prompt.unpause({ sessionID: child })
    yield* awaitWithTimeout(ctx.llm.wait(1), "the held prompt never reached the model", "15 seconds")
    yield* ownerSettled(baseline)
    expect(assistants(yield* ctx.sessions.messages({ sessionID: child })).at(-1)?.info).toMatchObject({ parentID: held.messageID })
    expect(yield* ctx.llm.calls).toBe(1)
  }),
  { git: true },
  60_000,
)

it.instance("a Stop of a subagent whose held prompt is about to run, while others are still released, ends that one only", () =>
  Effect.gen(function* () {
    const [released, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
    const order: SessionID[] = []
    let releasing = false
    const ctx = yield* pausedTree((id, real) => Effect.suspend(() => {
      if (!releasing) return real
      if (order.push(id) !== 2) return real
      return Deferred.succeed(released, undefined).pipe(Effect.andThen(Deferred.await(go)), Effect.andThen(real))
    }))
    const baseline = OwnerQuiescence.status().active
    const prompts = new Map(ctx.children.map((id) => [id, text(id, `held for ${id}`)]))
    for (const input of prompts.values()) yield* ctx.prompt.prompt(input)
    for (const _ of ctx.children) yield* ctx.llm.text("the answer")
    releasing = true
    const unpause = yield* ctx.prompt.unpause({ sessionID: ctx.chat.id }).pipe(Effect.forkScoped)
    yield* Effect.gen(function* () {
      yield* awaitWithTimeout(Deferred.await(released), "the second subagent was never released", "15 seconds")
      yield* ctx.prompt.cancel(order[0]!, { requester: "tui", endsTurn: true })
    }).pipe(Effect.ensuring(Deferred.succeed(go, undefined)))
    yield* awaitWithTimeout(Fiber.join(unpause), "the unpause never returned", "15 seconds")
    yield* awaitWithTimeout(ctx.llm.wait(2), "the other subagents never answered", "15 seconds")
    yield* ownerSettled(baseline)
    for (const [id, input] of prompts)
      expect(assistants(yield* ctx.sessions.messages({ sessionID: id })).map(({ info }) => info.role === "assistant" && info.parentID))
        .toEqual(id === order[0] ? [] : [input.messageID])
    expect(yield* ctx.llm.calls).toBe(2)
  }),
  { git: true },
  60_000,
)

it.instance("a note waiting for a subagent a person stopped starts no turn when its parent is unpaused", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const baseline = OwnerQuiescence.status().active
    const child = yield* waitingSubagent(ctx, "background")
    yield* awaitWithTimeout(ctx.prompt.cancel(ctx.chat.id, { requester: "tui", endsTurn: true }), "the parent never stopped", "15 seconds")
    yield* ctx.prompt.prompt(text(child, "just a note", { noReply: true }))
    const calls = yield* ctx.llm.calls
    yield* ctx.llm.text("unexpected")
    yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
    yield* ownerSettled(baseline)
    expect(yield* ctx.llm.calls).toBe(calls)
    expect(yield* ctx.pauses.get(child)).toBeUndefined()
  }),
  { git: true },
  60_000,
)

it.instance("a Stop still waiting for a slow subagent does not count for one a later turn started", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const [running, ending, end] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>()])
    yield* (yield* BackgroundJob.Service).start({
      type: "task",
      metadata: { parentSessionId: root, background: true },
      run: Deferred.succeed(running, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(ending, undefined).pipe(Effect.andThen(Deferred.await(end)))),
      ),
    })
    yield* awaitWithTimeout(Deferred.await(running), "the slow subagent never began", "15 seconds")
    const stop = yield* ctx.prompt.cancel(root, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped)
    yield* Effect.gen(function* () {
      yield* awaitWithTimeout(Deferred.await(ending), "the Stop never reached the slow subagent", "15 seconds")
      const child = yield* waitingSubagent(ctx, "foreground")
      const abort = yield* ctx.prompt.cancel(root, { requester: "api" }).pipe(Effect.forkScoped)
      yield* idle(child)
      expect(toolParts(yield* ctx.sessions.messages({ sessionID: child })).map(SessionPause.isDeferred)).toEqual([true])
      expect(stop.pollUnsafe()).toBeUndefined()
      yield* Deferred.succeed(end, undefined)
      yield* awaitWithTimeout(Effect.all([Fiber.join(stop), Fiber.join(abort)]), "the Stop never returned", "15 seconds")
    }).pipe(Effect.ensuring(Deferred.succeed(end, undefined)))
  }),
  { git: true },
  60_000,
)

it.instance("a Stop of a shell command in a paused session ends only the command", () =>
  Effect.gen(function* () {
    const ctx = yield* pausedWithThreeCalls()
    const sessionID = ctx.chat.id
    const started = path.join(ctx.directory, "started")
    const shell = yield* ctx.prompt.shell({ sessionID, agent: "build", model: ref, command: `touch '${started}'; sleep 30` }).pipe(Effect.forkScoped)
    yield* pollWithTimeout(
      Effect.promise(() => Bun.file(started).exists()).pipe(Effect.map((exists) => exists || undefined)), "the command never started", "15 seconds")
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* awaitWithTimeout(Fiber.await(shell), "the command never ended", "15 seconds")
    const parts = toolParts(yield* ctx.sessions.messages({ sessionID }))
    expect(parts.filter(SessionPause.isDeferred)).toHaveLength(3)

    yield* ctx.llm.text("carried on")
    expect(yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })).toMatchObject({ changed: true, deferred: 3 })
    yield* awaitWithTimeout(ctx.llm.wait(2), "the unpaused turn never went on", "15 seconds")
  }),
  { git: true },
  60_000,
)

/** As the terminal sends it for what runs beside a paused turn. */
const stopBeside = { requester: "tui", endsTurn: true, keepsPausedTurn: true } as const

// 2026-12-31: `!ls` and two Escapes in a paused session. The command took 37 ms and was over 64 ms before the Stop arrived,
// which then ended the paused turn and dropped its calls.
for (const keeps of [true, false])
  it.instance(`a Stop that comes after a shell command has ended ${keeps ? "keeps the paused turn when it says so" : "ends the paused turn"}`, () =>
    Effect.gen(function* () {
      const ctx = yield* pausedWithThreeCalls()
      const sessionID = ctx.chat.id
      yield* ctx.prompt.shell({ sessionID, agent: "build", model: ref, command: "true" })
      expect(yield* ctx.prompt.cancel(sessionID, { ...stopBeside, keepsPausedTurn: keeps })).toBe(keeps)
      expect(toolParts(yield* ctx.sessions.messages({ sessionID })).filter(SessionPause.isDeferred)).toHaveLength(keeps ? 3 : 0)
      if (!keeps) return

      yield* ctx.llm.text("carried on")
      expect(yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })).toMatchObject({ changed: true, deferred: 3 })
      yield* awaitWithTimeout(ctx.llm.wait(2), "the unpaused turn never went on", "15 seconds")
    }),
    { git: true },
    60_000,
  )

// Its snapshots took 13 s on m4max, 2026-11-16. The session shows as paused and busy all that time.
it.instance("a Stop that keeps the paused turn leaves it alone while its last step is still being finished", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const gate = yield* Deferred.make<void>()
    const hold = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
    const release = Effect.suspend(() => {
      settleHold.current = undefined
      return Deferred.succeed(hold.release, undefined)
    })
    yield* ctx.llm.push(reply().wait(Effect.runPromise(Deferred.await(gate))).tool("bash", { command: "echo ran", description: "work" }))
    const turn = yield* ctx.prompt.prompt(text(sessionID, "the work")).pipe(Effect.forkScoped)
    yield* awaitWithTimeout(ctx.llm.wait(1), "the turn never reached the model", "15 seconds")
    yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
    settleHold.current = hold
    yield* Deferred.succeed(gate, undefined)
    yield* Effect.gen(function* () {
      yield* awaitWithTimeout(Deferred.await(hold.reached), "the step never waited for its snapshots", "15 seconds")
      yield* stoppedAtBoundary(ctx.pauses, sessionID)
      expect((yield* (yield* SessionStatus.Service).get(sessionID)).type).toBe("busy")
      const original = SessionAbort.markCanceled
      const arrived = yield* Deferred.make<void>()
      yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(SessionAbort, "markCanceled").mockImplementation((...args) => {
          original(...args)
          Deferred.doneUnsafe(arrived, Effect.void)
        })),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )
      const stop = yield* ctx.prompt.cancel(sessionID, stopBeside).pipe(Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(arrived), "the Stop never reached the run", "15 seconds")
      yield* release
      yield* awaitWithTimeout(Fiber.join(stop), "the Stop never returned", "15 seconds")
    }).pipe(Effect.ensuring(release))
    yield* awaitWithTimeout(Fiber.await(turn), "the paused turn never returned", "15 seconds")
    yield* idle(sessionID)
    expect(toolParts(yield* ctx.sessions.messages({ sessionID })).map(SessionPause.isDeferred)).toEqual([true])

    yield* ctx.llm.text("carried on")
    expect(yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })).toMatchObject({ changed: true, deferred: 1 })
    yield* awaitWithTimeout(ctx.llm.wait(2), "the unpaused turn never went on", "15 seconds")
  }),
  { git: true },
  60_000,
)

it.instance("a Stop that keeps the paused turn ends the shell command that runs beside it", () =>
  Effect.gen(function* () {
    const ctx = yield* pausedWithThreeCalls()
    const sessionID = ctx.chat.id
    const started = path.join(ctx.directory, "started")
    const shell = yield* ctx.prompt.shell({ sessionID, agent: "build", model: ref, command: `touch '${started}'; sleep 30` }).pipe(Effect.forkScoped)
    yield* pollWithTimeout(
      Effect.promise(() => Bun.file(started).exists()).pipe(Effect.map((exists) => exists || undefined)), "the command never started", "15 seconds")
    yield* ctx.prompt.cancel(sessionID, stopBeside)
    const { parts } = yield* awaitWithTimeout(Fiber.join(shell), "the command never ended", "15 seconds")
    expect(parts.map((part) => part.type === "tool" && part.state.status === "completed" && part.state.output))
      .toEqual([expect.stringContaining("User aborted the command")])
    expect(toolParts(yield* ctx.sessions.messages({ sessionID })).filter(SessionPause.isDeferred)).toHaveLength(3)
  }),
  { git: true },
  60_000,
)

it.instance("a Stop that keeps the paused turn leaves its background subagent waiting for the unpause", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const marker = path.join(ctx.directory, "marker")
    const child = yield* waitingSubagent(ctx, "background", `echo ran >> '${marker}'`)
    yield* awaitWithTimeout(ctx.prompt.cancel(root, stopBeside), "the Stop never returned", "15 seconds")
    expect(toolParts(yield* ctx.sessions.messages({ sessionID: child })).map(SessionPause.isDeferred)).toEqual([true])
    expect((yield* ctx.pauses.get(child))?.waiter).toBeDefined()

    yield* ctx.llm.textMatch(firstUser("CHILDPROMPT"), "child done")
    yield* ctx.prompt.unpause({ sessionID: root, source: { kind: "tui" } })
    yield* pollWithTimeout(
      Effect.promise(() => Bun.file(marker).exists()).pipe(Effect.map((exists) => exists || undefined)), "the subagent's call never ran", "15 seconds")
  }),
  { git: true },
  60_000,
)

// The terminal can still show the pause then, and says what it shows.
for (const [name, begin] of [
  ["a running turn", (ctx: Effect.Success<ReturnType<typeof setup>>) => Effect.gen(function* () {
    yield* ctx.llm.push(reply().hang())
    yield* ctx.prompt.prompt(text(ctx.chat.id, "the work")).pipe(Effect.forkScoped)
    yield* awaitWithTimeout(ctx.llm.wait(1), "the turn never reached the model", "15 seconds")
    return ctx.chat.id
  })],
  ["a subagent's turn that waits for its parent's unpause", (ctx: Effect.Success<ReturnType<typeof setup>>) => waitingSubagent(ctx, "background")],
] as const)
  it.instance(`a Stop that keeps a paused turn still ends ${name}`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = yield* begin(ctx)
      yield* awaitWithTimeout(ctx.prompt.cancel(sessionID, stopBeside), "the Stop never returned", "15 seconds")
      yield* idle(sessionID)
      expect((yield* cancelMarks(ctx, sessionID)).ended).toEqual(["cancel"])
      expect(toolParts(yield* ctx.sessions.messages({ sessionID })).filter(SessionPause.isDeferred)).toEqual([])
    }),
    { git: true },
    60_000,
  )

/** As the terminal sends it while it shows an idle session: for the requests it has sent, whether they are here yet or not. */
const stopRequests = (...requests: string[]) => ({ ...stopBeside, requests, onlyRequests: true })
const named = (request: string) => Effect.provideService(RequestStop.Current, request)

it.instance("a Stop that overtakes an unpause ends the turn it would go on with, and no later one", () =>
  Effect.gen(function* () {
    const ctx = yield* pausedWithThreeCalls()
    const sessionID = ctx.chat.id
    expect(yield* ctx.prompt.cancelRequests(sessionID, stopRequests("unpause"))).toBe(false)
    expect(toolParts(yield* ctx.sessions.messages({ sessionID })).filter(SessionPause.isDeferred)).toHaveLength(3)

    yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } }).pipe(named("unpause"))
    yield* idle(sessionID)
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    expect(toolParts(yield* ctx.sessions.messages({ sessionID })).filter(SessionPause.isDeferred)).toEqual([])
    expect(yield* ctx.llm.calls).toBe(1)

    yield* ctx.llm.text("the next answer")
    yield* awaitWithTimeout(ctx.prompt.prompt(text(sessionID, "something else")), "the next prompt got no answer", "15 seconds")
    expect(answerTexts(assistants(yield* ctx.sessions.messages({ sessionID }))).at(-1)).toBe("the next answer")
  }),
  { git: true },
  60_000,
)

it.instance("one Stop ends two shell commands that both come after it, and a third one runs", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const ran = (name: string) => Effect.promise(() => Bun.file(path.join(ctx.directory, name)).exists())
    const run = (name: string) =>
      ctx.prompt.shell({ sessionID, agent: "build", model: ref, command: `touch '${path.join(ctx.directory, name)}'` }).pipe(named(name))
    yield* ctx.prompt.cancelRequests(sessionID, stopRequests("first", "second"))
    for (const name of ["first", "second", "third"]) yield* run(name)
    expect(yield* Effect.forEach(["first", "second", "third"], ran)).toEqual([false, false, true])
  }),
  { git: true },
  60_000,
)

it.instance("a Stop that overtakes a shell command in a paused session ends it and keeps the paused turn", () =>
  Effect.gen(function* () {
    const ctx = yield* pausedWithThreeCalls()
    const sessionID = ctx.chat.id
    const file = path.join(ctx.directory, "ran")
    yield* ctx.prompt.cancelRequests(sessionID, stopRequests("shell"))
    yield* ctx.prompt.shell({ sessionID, agent: "build", model: ref, command: `touch '${file}'` }).pipe(named("shell"))
    expect(yield* Effect.promise(() => Bun.file(file).exists())).toBe(false)
    expect(toolParts(yield* ctx.sessions.messages({ sessionID })).filter(SessionPause.isDeferred)).toHaveLength(3)
  }),
  { git: true },
  60_000,
)

it.instance("a Stop for a request that is not here leaves another turn alone, and one for a request that runs ends it", () =>
  Effect.gen(function* () {
    const ctx = yield* setup({ command: { probe: { template: "the work" } } })
    const sessionID = ctx.chat.id
    yield* ctx.llm.push(reply().hang())
    const turn = yield* ctx.prompt.command({ sessionID, command: "probe", arguments: "" }).pipe(named("command"), Effect.forkScoped)
    yield* awaitWithTimeout(ctx.llm.wait(1), "the turn never reached the model", "15 seconds")
    yield* ctx.prompt.cancelRequests(sessionID, stopRequests("gone"))
    expect((yield* (yield* SessionStatus.Service).get(sessionID)).type).toBe("busy")
    expect(turn.pollUnsafe()).toBeUndefined()

    yield* awaitWithTimeout(ctx.prompt.cancelRequests(sessionID, stopRequests("gone", "command")), "the Stop never returned", "15 seconds")
    yield* awaitWithTimeout(Fiber.await(turn), "the stopped turn never returned", "15 seconds")
    expect((yield* cancelMarks(ctx, sessionID)).ended).toEqual(["cancel"])
  }),
  { git: true },
  60_000,
)

it.instance("a Stop that overtakes a command starts no turn for it", () =>
  Effect.gen(function* () {
    const ctx = yield* setup({ command: { probe: { template: "the work" } } })
    const sessionID = ctx.chat.id
    yield* ctx.prompt.cancelRequests(sessionID, stopRequests("command"))
    yield* ctx.prompt.command({ sessionID, command: "probe", arguments: "" }).pipe(named("command"))
    yield* idle(sessionID)
    expect(yield* ctx.llm.calls).toBe(0)
  }),
  { git: true },
  60_000,
)

it.instance("a Stop that overtakes a command which lifts the pause ends the turn it would go on with", () =>
  Effect.gen(function* () {
    const ctx = yield* pausedWithThreeCalls(undefined, { command: { probe: { template: "more work" } } })
    const sessionID = ctx.chat.id
    yield* ctx.prompt.cancelRequests(sessionID, stopRequests("command"))
    yield* ctx.prompt.command({ sessionID, command: "probe", arguments: "", unpause: true }).pipe(named("command"))
    yield* idle(sessionID)
    expect(toolParts(yield* ctx.sessions.messages({ sessionID })).filter(SessionPause.isDeferred)).toEqual([])
    expect(yield* ctx.llm.calls).toBe(1)
  }),
  { git: true },
  60_000,
)

for (const when of ["is stored", "is about to run", "has its run"] as const)
  it.instance(`a Stop that keeps the paused turn ends a /compact that ${when} beside it`, () =>
    Effect.gen(function* () {
      const ctx = yield* pausedWithThreeCalls()
      const sessionID = ctx.chat.id
      const create = (yield* SessionCompaction.Service).create({ sessionID, agent: "build", model: ref, auto: false })
      const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
      yield* Effect.addFinalizer(() => Deferred.succeed(go, undefined))
      const hold = Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)))
      if (when === "has its run") {
        const original = MessageV2.filterCompactedEffect
        yield* Effect.acquireRelease(
          Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect").mockImplementationOnce((id) => hold.pipe(Effect.andThen(original(id))))),
          (spy) => Effect.sync(() => spy.mockRestore()),
        )
      }
      const compact = yield* ctx.prompt.compact(sessionID, () => (when === "is stored" ? hold.pipe(Effect.andThen(create)) : create)).pipe(
        Effect.provideService(BeforeRun, when === "is about to run" ? hold : Effect.void),
        Effect.forkScoped,
      )
      yield* awaitWithTimeout(Deferred.await(reached), "the /compact never began", "15 seconds")
      yield* awaitWithTimeout(ctx.prompt.cancel(sessionID, stopBeside), "the Stop never returned", "15 seconds")
      yield* Deferred.succeed(go, undefined)
      yield* awaitWithTimeout(Fiber.await(compact), "the stopped /compact never returned", "15 seconds")
      expect(yield* cancelMarks(ctx, sessionID)).toEqual({ ended: [undefined], compaction: true })
      expect(toolParts(yield* ctx.sessions.messages({ sessionID })).filter(SessionPause.isDeferred)).toHaveLength(3)

      for (const words of ["carried on", "unexpected"]) yield* ctx.llm.text(words)
      expect(yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })).toMatchObject({ changed: true, deferred: 3 })
      yield* awaitWithTimeout(ctx.llm.wait(2), "the unpaused turn never went on", "15 seconds")
      yield* idle(sessionID)
      expect(answerTexts(assistants(yield* ctx.sessions.messages({ sessionID }))).at(-1)).toBe("carried on")
      expect(yield* ctx.llm.calls).toBe(2)
    }),
    { git: true },
    60_000,
  )

it.instance("a Stop that keeps a paused turn still ends one that an unpause has taken up", () =>
  Effect.gen(function* () {
    const ctx = yield* pausedWithThreeCalls()
    const sessionID = ctx.chat.id
    yield* ctx.llm.text("unexpected")
    yield* stopWhileLifted(sessionID, stopBeside)
    expect(toolParts(yield* ctx.sessions.messages({ sessionID })).map((part) => part.state.status === "error" && part.state.error))
      .toEqual([SessionPause.STOPPED_CALL, SessionPause.STOPPED_CALL, SessionPause.STOPPED_CALL])
    expect(yield* ctx.llm.calls).toBe(1)
  }),
  { git: true },
  60_000,
)

it.instance(
  "the pause and its deferred calls survive reloading the instance, and unpause still runs them",
  () =>
    Effect.gen(function* () {
      const ctx = yield* pausedWithThreeCalls()
      const store = yield* InstanceStore.Service
      yield* store.reload({ directory: ctx.directory })
      expect((yield* ctx.pauses.get(ctx.chat.id))?.state).toBe("paused")
      expect([...(yield* ctx.pauses.list()).keys()]).toEqual([ctx.chat.id])
      expect(toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id })).every(SessionPause.isDeferred)).toBe(
        true,
      )

      yield* ctx.llm.text("ran after the reload")
      expect((yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })).deferred).toBe(3)
      yield* ctx.llm.wait(2)
      yield* idle(ctx.chat.id)
      expect(
        toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id })).map((part) => part.state.status),
      ).toEqual(["completed", "completed", "completed"])
    }),
  { git: true },
  240_000,
)

it.instance("a pause covers the session's subagent sessions until the same unpause", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const child = yield* ctx.sessions.create({ parentID: ctx.chat.id, title: "Child" })
    yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "api", client: "portal" }, reason: "restart" })
    const inherited = yield* ctx.pauses.get(child.id)
    expect(inherited?.root).toBe(ctx.chat.id)
    expect(inherited?.reason).toBe("restart")
    expect(inherited?.source).toEqual({ kind: "api", client: "portal" })
    expect([...(yield* ctx.pauses.list()).keys()].sort()).toEqual([ctx.chat.id, child.id].sort())
    yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
    expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
  }),
)

it.instance("unpausing a root whose own pause is already gone releases the subagents still inheriting it", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const child = yield* ctx.sessions.create({ parentID: ctx.chat.id, title: "Child" })
    const grandchild = yield* ctx.sessions.create({ parentID: child.id, title: "Grandchild" })
    const other = yield* ctx.sessions.create({ parentID: ctx.chat.id, title: "Paused on its own" })
    yield* ctx.prompt.pause({ sessionID: other.id, source: { kind: "tui" } })
    yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "api", client: "portal" }, reason: "restart" })
    expect((yield* ctx.pauses.get(grandchild.id))?.root).toBe(ctx.chat.id)
    // The root's pause disappears without its unpause, as a pause mirrored from another machine's copy does.
    yield* ctx.pauses.write(ctx.chat.id, undefined)
    expect((yield* ctx.pauses.get(child.id))?.root).toBe(ctx.chat.id)

    expect((yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })).changed).toBe(true)
    expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
    expect(yield* ctx.pauses.get(grandchild.id)).toBeUndefined()
    expect((yield* ctx.pauses.get(other.id))?.root).toBeUndefined()
    expect(yield* ctx.pauses.get(other.id)).toBeDefined()
    expect(yield* ctx.llm.calls).toBe(0)
    expect((yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })).changed).toBe(false)
  }),
)

const restartPause: SessionPause.Source = { kind: "tool", tool: "vibeterm_schedule_meridian_restart", machine: "mini" }

it.instance("keeps the first pause deadline on the root and its child until unpause", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const child = yield* ctx.sessions.create({ parentID: root, title: "Child" })
    const until = Date.now() + 60_000
    const input = { sessionID: root, source: { kind: "tui" as const }, until }
    expect((yield* ctx.prompt.pause(input)).pause).toMatchObject({ until })
    expect(yield* ctx.pauses.get(child.id)).toMatchObject({ root, until })
    expect(yield* ctx.prompt.pause({ ...input, until: until + 60_000 })).toMatchObject({ changed: false, pause: { until } })
    expect(yield* ctx.pauses.get(root)).toMatchObject({ until })
    yield* ctx.prompt.unpause({ sessionID: root })
    expect(yield* ctx.pauses.get(root)).toBeUndefined()
    expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
  }),
)

/** A subagent whose only turn is over, as nearly all of a long session's subagents are. */
const finishedSubagent = Effect.fnUntraced(function* (parentID: SessionID, title: string) {
  const sessions = yield* Session.Service
  const child = yield* sessions.create({ parentID, title, permission: allowAll })
  const asked = MessageID.ascending()
  yield* sessions.createMessage({
    id: asked, sessionID: child.id, role: "user", time: { created: 1 }, agent: "build", model: ref,
  })
  yield* sessions.updatePart({ id: PartID.ascending(), sessionID: child.id, messageID: asked, type: "text", text: title })
  yield* sessions.createMessage({
    id: MessageID.ascending(), sessionID: child.id, role: "assistant", parentID: asked, mode: "build", agent: "build",
    path: { cwd: "/", root: "/" }, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ref.modelID, providerID: ref.providerID, time: { created: 2, completed: 3 }, finish: "stop",
  })
  return child.id
})

/** Everything stored of these sessions, to compare byte for byte. */
const storedRows = Effect.fnUntraced(function* (ids: readonly SessionID[]) {
  const { db } = yield* Database.Service
  const list = sql.join(ids.map((id) => sql`${id}`), sql`, `)
  return {
    sessions: yield* db.all<unknown>(sql`select * from ${SessionTable} where id in (${list}) order by id`).pipe(Effect.orDie),
    messages: yield* db.all<unknown>(sql`select * from ${MessageTable} where session_id in (${list}) order by id`).pipe(Effect.orDie),
    parts: yield* db.all<unknown>(sql`select * from ${PartTable} where session_id in (${list}) order by id`).pipe(Effect.orDie),
  }
})

const pauseNotices = (messages: SessionV1.WithParts[]) =>
  messages.flatMap((msg) => msg.parts).flatMap((part) => part.type === "text" && part.metadata?.pause ? [part.metadata.pause.action] : [])

/*
 * 2026-12-29, mini: two Meridian restarts wrote into about 750 finished subagents, and session sync, which copies a
 * session whose `time_updated` moved, ran hours behind.
 */
it.instance(
  "a restart's pause is written only to the subagent at work, and one started meanwhile waits for its end",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const root = ctx.chat.id
      const finished = yield* Effect.forEach(Array.from({ length: 200 }, (_, index) => `Finished ${index}`), (title) =>
        finishedSubagent(root, title))
      const before = yield* storedRows(finished)
      const marker = path.join(ctx.directory, "release")
      yield* ctx.llm.tool("task", { description: "child work", prompt: "do child work", subagent_type: "general" })
      yield* ctx.llm.tool("bash", { command: `while [ ! -f '${marker}' ]; do sleep 0.01; done`, description: "wait" })
      const turn = yield* ctx.prompt.prompt(text(root, "delegate")).pipe(Effect.forkChild)
      yield* settledWithin(ctx, root, ctx.llm.wait(2), "the subagent's step never reached the model")
      const working = (yield* ctx.sessions.children(root)).map((child) => child.id).find((id) => !finished.includes(id))!

      const { pause } = yield* ctx.prompt.pause({ sessionID: root, source: restartPause, reason: "restart" })
      expect([...(yield* ctx.pauses.list()).keys()].sort()).toEqual([root, working].sort())
      expect(yield* ctx.pauses.get(working)).toMatchObject({
        at: pause.at, source: restartPause, reason: "restart", root, state: "pending", runner: { pid: process.pid },
      })

      const late = yield* ctx.sessions.create({ parentID: working, title: "Started meanwhile", permission: allowAll })
      const lateTurn = yield* ctx.prompt.prompt(text(late.id, "LATEPROMPT")).pipe(Effect.forkChild)
      yield* (yield* FSUtil.Service).writeWithDirs(marker, "")
      for (const id of [working, late.id])
        yield* settledWithin(
          ctx,
          [root, working, late.id],
          pollWithTimeout(
            ctx.pauses.get(id).pipe(Effect.map((held) => (held?.stoppedAt ? true : undefined))),
            "the subagent never stopped for the pause",
            "30 seconds",
          ),
          "the subagent never stopped for the pause",
        )
      expect(yield* ctx.pauses.get(late.id)).toMatchObject({ at: pause.at, source: restartPause, root })
      // The step is over, so no engine runs one: the record names the one that waits instead.
      for (const id of [working, late.id]) {
        const stopped = yield* ctx.pauses.get(id)
        expect(stopped).toMatchObject({ state: "paused", waiter: { pid: process.pid } })
        expect(stopped?.runner).toBeUndefined()
      }
      expect(yield* ctx.llm.calls).toBe(2)

      yield* ctx.llm.textMatch(firstUser("LATEPROMPT"), "late done")
      yield* ctx.llm.textMatch(firstUser("do child work"), "child done")
      yield* ctx.llm.textMatch(firstUser("delegate"), "parent done")
      yield* ctx.prompt.unpause({
        sessionID: root, source: restartPause, expectedPauseAt: pause.at, expectedPauseSource: pause.source,
      })
      const all = [root, working, late.id]
      yield* settledWithin(ctx, all, Fiber.join(turn), "the parent's turn never finished after the restart")
      const answer = yield* settledWithin(ctx, all, Fiber.join(lateTurn), "the late subagent never finished after the restart")
      expect(answer.parts.some((part) => part.type === "text" && part.text === "late done")).toBe(true)
      expect((yield* ctx.pauses.list()).size).toBe(0)
      expect(pauseNotices(yield* ctx.sessions.messages({ sessionID: root }))).toEqual(["pause", "unpause"])
      expect(yield* storedRows(finished)).toEqual(before)
    }),
  { git: true },
  240_000,
)

it.instance("a restart's pause of an idle session leaves no message and no new time, and neither does its end", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { db } = yield* Database.Service
    yield* db.update(SessionTable).set({ time_updated: 5 }).where(eq(SessionTable.id, ctx.chat.id)).run().pipe(Effect.orDie)
    const seen = Effect.gen(function* () {
      return {
        updated: (yield* ctx.sessions.get(ctx.chat.id)).time.updated,
        messages: (yield* ctx.sessions.messages({ sessionID: ctx.chat.id })).length,
      }
    })
    for (const guarded of [true, false]) {
      const { pause } = yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: restartPause, reason: "restart" })
      expect((yield* ctx.pauses.get(ctx.chat.id))?.at).toBe(pause.at)
      expect(yield* seen).toEqual({ updated: 5, messages: 0 })
      yield* ctx.prompt.unpause({
        sessionID: ctx.chat.id,
        source: restartPause,
        ...(guarded && { expectedPauseAt: pause.at, expectedPauseSource: pause.source }),
      })
      expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()
      expect(yield* seen).toEqual({ updated: 5, messages: 0 })
    }
    // A person's pause says so, as ever.
    yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
    yield* ctx.prompt.unpause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
    expect((yield* seen).updated).toBeGreaterThan(5)
    expect(pauseNotices(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))).toEqual(["pause", "unpause"])
  }),
)

for (const release of ["its root's release", "its own release"] as const) {
  it.instance(`a finished subagent an older engine paused for a restart is freed by ${release} without a message or a new time`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const root = ctx.chat.id
      const child = yield* finishedSubagent(root, "Finished")
      const before = yield* storedRows([child])
      const { pause } = yield* ctx.prompt.pause({ sessionID: root, source: restartPause, reason: "restart" })
      const { db } = yield* Database.Service
      // Written as the engine before this one did, which paused every subagent.
      yield* db.update(SessionTable)
        .set({ metadata: { pause: { ...pause, state: "paused", root } }, time_updated: sql`${SessionTable.time_updated}` })
        .where(eq(SessionTable.id, child)).run().pipe(Effect.orDie)
      expect((yield* ctx.pauses.get(child))?.root).toBe(root)

      const expected = { source: restartPause, expectedPauseAt: pause.at, expectedPauseSource: pause.source }
      if (release === "its own release") yield* ctx.pauses.write(root, undefined)
      yield* ctx.prompt.unpause({ sessionID: release === "its own release" ? child : root, ...expected })
      expect(yield* ctx.pauses.get(child)).toBeUndefined()
      const after = yield* storedRows([child])
      expect(after.messages).toEqual(before.messages)
      expect(after.parts).toEqual(before.parts)
      expect((yield* ctx.sessions.get(child)).time.updated).toBe((before.sessions[0] as { time_updated: number }).time_updated)
    }),
  )
}

it.instance("a subagent a person lets go on during a restart is not held again by its root's pause", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const child = yield* ctx.sessions.create({ parentID: root, title: "Child", permission: allowAll })
    yield* ctx.prompt.pause({ sessionID: root, source: restartPause, reason: "restart" })
    const turn = yield* ctx.prompt.prompt(text(child.id, "first")).pipe(Effect.forkChild)
    yield* pollWithTimeout(
      ctx.pauses.get(child.id).pipe(Effect.map((held) => (held?.stoppedAt ? true : undefined))),
      "the subagent never stopped for the pause",
      "20 seconds",
    )
    yield* ctx.llm.text("first done")
    yield* ctx.prompt.unpause({ sessionID: child.id, source: { kind: "tui" } })
    yield* settledWithin(ctx, child.id, Fiber.join(turn), "the freed subagent never finished")
    yield* idle(child.id)

    yield* ctx.llm.text("second done")
    yield* settledWithin(ctx, child.id, ctx.prompt.prompt(text(child.id, "second")), "the freed subagent was held again")
    expect(yield* ctx.pauses.get(child.id)).toBeUndefined()

    // A prompt that says it unpauses frees one that no run has marked yet.
    const other = yield* ctx.sessions.create({ parentID: root, title: "Other", permission: allowAll })
    yield* ctx.llm.text("third done")
    yield* settledWithin(ctx, other.id, ctx.prompt.prompt(text(other.id, "third", { unpause: true })), "the prompt did not unpause")
    expect((yield* ctx.pauses.get(root))?.source).toEqual(restartPause)
  }),
)

it.instance("a restart's pause of an idle session with a continuation claim changes its time, as a write without one counts as foreign", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { db } = yield* Database.Service
    const reset = db.update(SessionTable).set({
      metadata: sql`json_set(coalesce(${SessionTable.metadata}, '{}'), '$.vibeterm.continuationAuthority', json('{"revision":1}'))`,
      time_updated: 5,
    }).where(eq(SessionTable.id, ctx.chat.id)).run().pipe(Effect.orDie)
    const updated = Effect.map(ctx.sessions.get(ctx.chat.id), (session) => session.time.updated)
    yield* reset
    const { pause } = yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: restartPause })
    expect(yield* updated).toBeGreaterThan(5)
    yield* reset
    yield* ctx.prompt.unpause({ sessionID: ctx.chat.id, expectedPauseAt: pause.at, expectedPauseSource: pause.source })
    expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()
    expect(yield* updated).toBeGreaterThan(5)
    expect(yield* ctx.sessions.messages({ sessionID: ctx.chat.id })).toHaveLength(0)
  }),
)

it.instance("a subagent deleted while a restart pauses its session does not keep the others from being paused", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const children = yield* Effect.forEach(["One", "Two", "Three"], (title) =>
      Effect.gen(function* () {
        const child = yield* ctx.sessions.create({ parentID: root, title })
        yield* ctx.prompt.prompt(text(child.id, "waiting", { noReply: true }))
        return child.id
      }))
    const order = (yield* ctx.sessions.children(root)).map((child) => child.id)
    const gone = order[0]!
    yield* ctx.prompt.pause({ sessionID: root, source: restartPause }).pipe(
      Effect.provideService(BeforeChildren, (id) =>
        id === gone ? ctx.sessions.remove(gone).pipe(Effect.orDie) : Effect.void,
      ),
    )
    const paused = yield* ctx.pauses.list()
    expect([...paused.keys()].sort()).toEqual([root, ...children.filter((id) => id !== gone)].sort())
  }),
)

it.instance("a subagent here does not take over the restart's pause of a session that lives on another machine", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const child = yield* ctx.sessions.create({ parentID: root, title: "Child", permission: allowAll })
    yield* ctx.prompt.pause({ sessionID: root, source: restartPause })
    yield* moveHome(root)
    yield* ctx.llm.text("done here")
    const answer = yield* settledWithin(ctx, child.id, ctx.prompt.prompt(text(child.id, "work")), "the subagent waited for another machine")
    expect(answer.parts.some((part) => part.type === "text" && part.text === "done here")).toBe(true)
    expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
  }),
)

for (const own of ["no pause of its own", "a person's pause"] as const) {
  it.instance(`an unpause of an idle subagent with ${own} lets its next prompt run during a restart`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const root = ctx.chat.id
      const child = yield* ctx.sessions.create({ parentID: root, title: "Child", permission: allowAll })
      if (own === "a person's pause") yield* ctx.prompt.pause({ sessionID: child.id, source: { kind: "tui" } })
      const { pause } = yield* ctx.prompt.pause({ sessionID: root, source: restartPause })
      yield* ctx.prompt.unpause({ sessionID: child.id, source: { kind: "tui" } })
      yield* ctx.llm.text("done")
      yield* settledWithin(ctx, child.id, ctx.prompt.prompt(text(child.id, "go on")), "the subagent was held although it was unpaused")
      expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
      expect((yield* ctx.pauses.get(root))?.at).toBe(pause.at)
    }),
  )
}

it.instance("a subagent started during a restart keeps the end its root's pause was given", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const until = Date.now() + 600_000
    yield* ctx.prompt.pause({ sessionID: root, source: restartPause, until })
    const child = yield* ctx.sessions.create({ parentID: root, title: "Child", permission: allowAll })
    const turn = yield* ctx.prompt.prompt(text(child.id, "work")).pipe(Effect.forkChild)
    yield* pollWithTimeout(
      ctx.pauses.get(child.id).pipe(Effect.map((held) => (held?.stoppedAt ? true : undefined))),
      "the subagent never stopped for the pause",
      "20 seconds",
    )
    expect(yield* ctx.pauses.get(child.id)).toMatchObject({ root, until })
    yield* ctx.llm.text("done")
    yield* ctx.prompt.unpause({ sessionID: root, source: restartPause })
    yield* settledWithin(ctx, child.id, Fiber.join(turn), "the subagent never went on")
  }),
)

/** An engine that was killed: its process is gone, and what it wrote stays. */
const deadEngine = Effect.fnUntraced(function* () {
  const gone = Bun.spawn(["true"])
  yield* Effect.promise(() => gone.exited)
  return { owner: "killed-engine", pid: gone.pid, host: os.hostname() }
})

/**
 * An engine whose process number is in use. Its start is off by `ticks` on Linux and by `minutes` on the clock: the number
 * has gone to another process, or the clock was set since.
 */
const engineWithNumber = Effect.fnUntraced(function* (start: { readonly ticks?: number; readonly minutes: number }) {
  const { pid } = yield* Effect.acquireRelease(
    Effect.sync(() => Bun.spawn(["sleep", "60"])),
    (child) => Effect.sync(() => child.kill()),
  )
  const boot = Engine.bootOf(pid)
  return { owner: "another-engine", pid, host: os.hostname(), startedAt: Date.now() + start.minutes * 60_000,
    ...(boot && { boot: { ...boot, startTicks: boot.startTicks + (start.ticks ?? 0) } }) }
})

/** Gives this engine a machine ID, or none, until the test ends. */
const machineIs = (id: string | undefined) => {
  const set = (value: string | undefined) => {
    if (value === undefined) delete process.env.VIBETERM_MACHINE_ID
    else process.env.VIBETERM_MACHINE_ID = value
  }
  return Effect.acquireRelease(Effect.sync(() => {
    const before = process.env.VIBETERM_MACHINE_ID
    set(id)
    return before
  }), (before) => Effect.sync(() => set(before)))
}

/** An engine of another machine. `home` records this one as the session's home, as a move here does. */
const engineElsewhere = (home: boolean) => Effect.fnUntraced(function* (sessionID: SessionID) {
  yield* machineIs("this-machine")
  if (home) {
    const { db } = yield* Database.Service
    const moved = { sessionId: sessionID, jobId: "moved-here", machineId: "this-machine", machine: "here",
      sourceMachineId: "another-machine", source: "there", at: Date.now(), epoch: 1 }
    yield* db.update(SessionTable).set({
      metadata: sql`json_set(coalesce(${SessionTable.metadata}, '{}'), '$.vibeterm.transferHome', json(${JSON.stringify(moved)}))`,
    }).where(eq(SessionTable.id, sessionID)).run().pipe(Effect.orDie)
  }
  return { owner: "another-engine", pid: process.ppid, host: "another-host", machineId: "another-machine" }
})

/*
 * 2026-12-29: OpenCode was killed 300 ms after a restart's pause, with a subagent's step still running. The subagent's
 * pause stayed "pending". The prompt it got from the next engine was held, and nobody answered it after the unpause.
 */
for (const [engine, runner, answered] of [
  ["was killed", () => deadEngine(), true],
  ["still runs", () => Effect.succeed({ owner: "another-engine", pid: process.ppid, host: os.hostname() }), false],
  ["is not known", () => Effect.succeed(undefined), false],
  ["lost its process number to another process", () => engineWithNumber({ ticks: -1, minutes: -60 }), true],
  // Off Linux `ps` tells the start by the clock, and a step of the clock cancels out there.
  ...(process.platform === "linux" ? [
    ["still runs after the clock was set back", () => engineWithNumber({ minutes: 10 }), false],
    ["still runs after the clock was set forward", () => engineWithNumber({ minutes: -10 }), false],
  ] as const : []),
  ["is on the machine the session moved here from", engineElsewhere(true), true],
  // The unpause records this machine as the session's home. That says nothing about the time before.
  ["is on another machine and no home is recorded", engineElsewhere(false), false],
  // One started outside Vibeterm has no machine ID to compare with. The host is the same, so the process tells.
  ["was killed, asked by one without a machine ID,", () => machineIs(undefined).pipe(Effect.andThen(deadEngine()),
    Effect.map((engine) => ({ ...engine, machineId: "this-machine" }))), true],
] as const) {
  it.instance(`a prompt held in a subagent whose step's engine ${engine} is ${answered ? "answered" : "left alone"} after the unpause`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const root = ctx.chat.id
      const baseline = OwnerQuiescence.status().active
      const child = yield* ctx.sessions.create({ parentID: root, title: "Child", permission: allowAll })
      yield* ctx.prompt.prompt(text(child.id, "cut off by the kill", { noReply: true }))
      const { pause } = yield* ctx.prompt.pause({ sessionID: root, source: restartPause })
      const engineOfStep = yield* runner(child.id)
      yield* ctx.pauses.write(child.id, {
        ...(yield* ctx.pauses.get(child.id))!, state: "pending", ...(engineOfStep && { runner: engineOfStep }),
      })
      yield* ctx.prompt.prompt(text(child.id, "HELDPROMPT"))
      expect((yield* ctx.pauses.get(child.id))?.held).toHaveLength(1)

      yield* ctx.llm.text("answered")
      yield* ctx.prompt.unpause({
        sessionID: root, source: restartPause, expectedPauseAt: pause.at, expectedPauseSource: pause.source,
      })
      if (answered) yield* settledWithin(ctx, child.id, ctx.llm.wait(1), "the held prompt was never answered")
      yield* idle(child.id)
      yield* ownerSettled(baseline)
      expect(yield* ctx.llm.calls).toBe(answered ? 1 : 0)
      expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
    }),
  )
}

it.instance("a person's pause that takes over a running step's keeps naming the engine that runs it", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const { pause } = yield* ctx.prompt.pause({ sessionID: root, source: restartPause })
    const alive = { owner: "another-engine", pid: process.ppid, host: os.hostname() }
    yield* ctx.pauses.write(root, { ...pause, state: "pending", runner: alive })
    yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
    expect(yield* ctx.pauses.get(root)).toMatchObject({ source: { kind: "tui" }, state: "pending", runner: alive })

    // Nor can this machine tell that one of another machine is gone.
    const elsewhere = yield* engineElsewhere(false)(root)
    yield* ctx.pauses.write(root, { ...pause, state: "pending", runner: elsewhere })
    yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
    expect(yield* ctx.pauses.get(root)).toMatchObject({ source: { kind: "tui" }, state: "pending", runner: elsewhere })

    // Once that engine is gone, nothing runs any more.
    yield* ctx.pauses.write(root, { ...pause, state: "pending", runner: yield* deadEngine() })
    yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
    const taken = yield* ctx.pauses.get(root)
    expect(taken?.state).toBe("paused")
    expect(taken?.runner).toBeUndefined()
  }),
)

it.instance("a prompt held in a subagent by its parent's pause is answered once the pause ends", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const baseline = OwnerQuiescence.status().active
    const child = yield* ctx.sessions.create({ parentID: ctx.chat.id, title: "Child", permission: allowAll })
    // It ran as a background task once. The answer to a later prompt is not that task's result.
    yield* BackgroundTask.write(ctx.sessions, (yield* Database.Service).db, child.id, {
      parentSessionID: ctx.chat.id, callID: "call_launch", description: "child work",
    })
    yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
    yield* ctx.prompt.prompt(text(child.id, "held"))
    expect((yield* ctx.pauses.get(child.id))?.held).toHaveLength(1)
    yield* ctx.llm.text("answered")
    yield* ctx.prompt.unpause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
    yield* settledWithin(ctx, child.id, ctx.llm.wait(1), "the held prompt was never answered")
    yield* idle(child.id)
    yield* ownerSettled(baseline)
    expect(resultParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))).toHaveLength(0)
    expect(yield* ctx.llm.calls).toBe(1)
  }),
)

for (const [who, source] of [
  ["the TUI", { kind: "tui", machine: "mini" }],
  ["Portal", { kind: "api", client: "portal", machine: "mini" }],
  ["the pause command", { kind: "tool", tool: "vibeterm_pause_turn", machine: "mini" }],
] satisfies [string, SessionPause.Source][]) {
  it.instance(`a pause from ${who} takes over a restart's, whose release then frees neither it nor its subagents`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const root = ctx.chat.id
      const child = yield* ctx.sessions.create({ parentID: root, title: "Child" })
      const separate = yield* ctx.sessions.create({ parentID: root, title: "Paused by a session" })
      const agent: SessionPause.Source = { kind: "tool", tool: "vibeterm_pause_turn", sessionID: "ses_other" }
      yield* ctx.prompt.pause({ sessionID: separate.id, source: agent })
      const until = Date.now() + 60_000
      const restartInput = { sessionID: root, source: restartPause, reason: "restart", until }
      const restart = (yield* ctx.prompt.pause(restartInput)).pause
      expect(restart).toMatchObject({ until })
      const held = [{ messageID: MessageID.ascending(), at: 1 }]
      yield* ctx.pauses.write(root, { ...restart, held, stoppedAt: 2, cutTurn: true })

      const taken = yield* ctx.prompt.pause({ sessionID: root, source, reason: "mine" })
      expect(taken.changed).toBe(true)
      expect(taken.pause).toEqual({
        at: taken.pause.at, mode: "soft", state: "paused", source, reason: "mine", held, stoppedAt: 2, cutTurn: true,
        replaced: { at: restart.at, source: restartPause },
      })
      expect(yield* ctx.pauses.get(root)).toEqual(taken.pause)
      expect(yield* ctx.pauses.get(child.id)).toEqual({
        at: taken.pause.at, mode: "soft", state: "paused", source, reason: "mine", root,
      })
      expect((yield* ctx.pauses.get(separate.id))?.source).toEqual(agent)

      const released = yield* ctx.prompt
        .unpause({ sessionID: root, source: restartPause, expectedPauseAt: restart.at, expectedPauseSource: restart.source })
        .pipe(Effect.flip)
      expect(released).toBeInstanceOf(SessionPause.ChangedError)
      // Neither the same person again, nor a program, changes it.
      for (const later of [source, restartPause])
        expect(yield* ctx.prompt.pause({ sessionID: root, source: later, reason: "later" })).toEqual({
          sessionID: root, pause: taken.pause, changed: false,
        })
      expect((yield* ctx.pauses.get(child.id))?.at).toBe(taken.pause.at)

      // Nothing to take up again: the held prompt above does not exist.
      yield* ctx.pauses.write(root, { at: taken.pause.at, mode: "soft", state: "paused", source })
      yield* ctx.prompt.unpause({ sessionID: root, source })
      expect(yield* ctx.pauses.get(root)).toBeUndefined()
      expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
      expect(yield* ctx.pauses.get(separate.id)).toBeDefined()
    }),
  )
}

it.instance("a takeover cut off before it reached the subagents still releases them with the person's unpause", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const child = yield* ctx.sessions.create({ parentID: root, title: "Child" })
    const old = yield* ctx.sessions.create({ parentID: root, title: "Left by an older restart" })
    // A restart pauses a subagent only if something waits in it.
    yield* ctx.prompt.prompt(text(child.id, "waiting", { noReply: true }))
    const { pause: restart } = yield* ctx.prompt.pause({ sessionID: root, source: restartPause })
    yield* ctx.pauses.write(old.id, { ...restart, root, at: restart.at - 1 })
    const reached = yield* Deferred.make<void>()
    const taking = yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } }).pipe(
      Effect.provideService(BeforeChildren, (id) =>
        id === root ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never)) : Effect.void,
      ),
      Effect.forkChild,
    )
    yield* awaitWithTimeout(Deferred.await(reached), "the takeover never went on to the subagents")
    yield* Fiber.interrupt(taking)
    expect((yield* ctx.pauses.get(root))?.source.kind).toBe("tui")
    expect((yield* ctx.pauses.get(child.id))?.at).toBe(restart.at)

    expect(yield* ctx.prompt.unpause({ sessionID: root, source: { kind: "tui" } })).toMatchObject({ changed: true })
    expect(yield* ctx.pauses.get(root)).toBeUndefined()
    expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
    expect((yield* ctx.pauses.get(old.id))?.at).toBe(restart.at - 1)
  }),
)

it.instance("a person's pause of a subagent holds it and those below it when the restart that paused its root ends", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const child = yield* ctx.sessions.create({ parentID: root, title: "Child" })
    const grandchild = yield* ctx.sessions.create({ parentID: child.id, title: "Grandchild" })
    const sibling = yield* ctx.sessions.create({ parentID: root, title: "Sibling" })
    yield* ctx.prompt.pause({ sessionID: root, source: restartPause })
    expect((yield* ctx.prompt.pause({ sessionID: child.id, source: { kind: "tui" } })).changed).toBe(true)

    yield* ctx.prompt.unpause({ sessionID: root, source: restartPause })
    expect(yield* ctx.pauses.get(root)).toBeUndefined()
    expect(yield* ctx.pauses.get(sibling.id)).toBeUndefined()
    expect((yield* ctx.pauses.get(child.id))?.root).toBeUndefined()
    expect((yield* ctx.pauses.get(child.id))?.source.kind).toBe("tui")
    expect((yield* ctx.pauses.get(grandchild.id))?.root).toBe(child.id)

    yield* ctx.prompt.unpause({ sessionID: child.id })
    expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
    expect(yield* ctx.pauses.get(grandchild.id)).toBeUndefined()
  }),
)

for (const difference of ["timestamp", "source"] as const) {
  for (const lift of ["unpause", "guarded unpause", "prompt on another model"] as const) {
    it.instance(`${lift} leaves a subagent held by a pause of the same root with another ${difference}`, () =>
      Effect.gen(function* () {
        const ctx = yield* setup()
        const root = ctx.chat.id
        const old = yield* ctx.sessions.create({ parentID: root, title: "Paused by a restart a day ago" })
        const child = yield* ctx.sessions.create({ parentID: root, title: "Child" })
        const { pause } = yield* ctx.prompt.pause({ sessionID: root, source: { kind: "api", client: "portal" } })
        if (lift === "prompt on another model")
          yield* ctx.pauses.write(root, {
            ...pause,
            error: { code: "no_routable_account", message: "spent", model: ref, api_error: { name: "APIError" } },
          })
        const leftover: SessionPause.Info = {
          ...pause,
          state: "paused",
          root,
          ...(difference === "timestamp" ? { at: pause.at - 1 } : { source: { kind: "api", client: "restart" } }),
        }
        yield* ctx.pauses.write(old.id, leftover)

        if (lift === "prompt on another model") {
          yield* ctx.llm.text("answered")
          yield* ctx.prompt.prompt(text(root, "go on", { model: other }))
        } else
          yield* ctx.prompt.unpause({
            sessionID: root,
            ...(lift === "guarded unpause" && { expectedPauseAt: pause.at, expectedPauseSource: pause.source }),
          })

        expect(yield* ctx.pauses.get(root)).toBeUndefined()
        expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
        expect(yield* ctx.pauses.get(old.id)).toEqual(leftover)
        // Asked for once more, with the root not paused, it goes too: no newer one is left.
        expect((yield* ctx.prompt.unpause({ sessionID: root })).changed).toBe(true)
        expect(yield* ctx.pauses.get(old.id)).toBeUndefined()
      }),
    )
  }
}

/** Three subagents paused with their root. `release` stands in for the write that releases one, in the order they come up. */
const pausedTree = Effect.fn("test.pausedTree")(function* (
  release: (id: SessionID, real: Effect.Effect<never>) => Effect.Effect<never>,
) {
  const ctx = yield* setup()
  for (const index of [1, 2, 3]) yield* ctx.sessions.create({ parentID: ctx.chat.id, title: `Child ${index}` })
  yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
  const children = yield* ctx.pauses.inherited(ctx.chat.id)
  const mutate = ctx.pauses.mutate
  const writes = spyOn(ctx.pauses, "mutate").mockImplementation((input, change) => {
    const real = mutate(input, change)
    return children.includes(input.sessionID) ? release(input.sessionID, real as Effect.Effect<never>) : real
  })
  yield* Effect.addFinalizer(() => Effect.sync(() => writes.mockRestore()))
  const paused = Effect.map(ctx.pauses.list(), (all) => children.filter((id) => all.has(id)))
  const notices = Effect.map(ctx.sessions.messages({ sessionID: ctx.chat.id }), (msgs) =>
    msgs.flatMap((msg) => msg.parts).flatMap((part) =>
      part.type === "text" && part.metadata?.pause?.action === "unpause" ? [part.text] : []))
  return { ...ctx, children, paused, notices }
})

const locked = Effect.die(new Error("SQLiteError: database is locked"))

it.instance("a subagent that cannot be released does not keep the others paused, and the unpause says so", () =>
  Effect.gen(function* () {
    let first: SessionID | undefined
    const ctx = yield* pausedTree((id, real) => (id === (first ??= id) ? locked : real))

    expect(yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })).toEqual({
      sessionID: ctx.chat.id, changed: true, deferred: 0, skipped: 1,
    })
    expect(yield* ctx.paused).toEqual([ctx.children[0]!])
    const [notice] = yield* ctx.notices
    expect(notice).toContain("1 subagent")
  }),
)

it.instance("a subagent that could not be released at first is tried again after the others", () =>
  Effect.gen(function* () {
    const tried: SessionID[] = []
    const ctx = yield* pausedTree((id, real) => (tried.push(id) === 1 ? locked : real))

    expect(yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })).toEqual({
      sessionID: ctx.chat.id, changed: true, deferred: 0,
    })
    expect(tried).toEqual([...ctx.children, ctx.children[0]!])
    expect(yield* ctx.paused).toEqual([])
  }),
)

for (const [name, wait, succeeds, tried, skipped] of [
  ["stops once none was released for a minute", 40_000, false, 2, 3],
  ["goes on while each is released, however slowly", 50_000, true, 3, 0],
  ["stops after five minutes in any case", 160_000, true, 2, 1],
] as const) {
  it.instance(`the release of the subagents ${name}`, () =>
    Effect.gen(function* () {
      const clock = yield* Clock.Clock
      let waited = 0
      const attempts: SessionID[] = []
      const ctx = yield* pausedTree((id, real) => {
        attempts.push(id)
        waited += wait
        return succeeds ? real : locked
      })
      const result = yield* ctx.prompt.unpause({ sessionID: ctx.chat.id }).pipe(
        Effect.provideService(Clock.Clock, {
          currentTimeNanos: clock.currentTimeNanos,
          currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
          sleep: (duration) => clock.sleep(duration),
          currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe() + waited,
          currentTimeMillis: Effect.suspend(() => Effect.map(clock.currentTimeMillis, (now) => now + waited)),
        }),
      )
      expect(result.skipped ?? 0).toBe(skipped)
      expect(attempts).toEqual(ctx.children.slice(0, tried))
    }),
  )
}

it.instance("unpausing a session that is not paused leaves subagents an older pause of it left behind", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const [old, first, second] = yield* Effect.forEach(["Old", "First", "Second"], (title) =>
      ctx.sessions.create({ parentID: root, title }))
    const { pause } = yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
    yield* ctx.pauses.write(old!.id, { ...(yield* ctx.pauses.get(old!.id))!, at: pause.at - 1 })
    yield* ctx.pauses.write(root, undefined)

    expect((yield* ctx.prompt.unpause({ sessionID: root })).changed).toBe(true)
    expect([...(yield* ctx.pauses.list()).keys()]).toEqual([old!.id])
    expect(yield* ctx.pauses.get(first!.id)).toBeUndefined()
    expect(yield* ctx.pauses.get(second!.id)).toBeUndefined()
    // Asked again, the next older ones are the newest left.
    expect((yield* ctx.prompt.unpause({ sessionID: root })).changed).toBe(true)
    expect((yield* ctx.pauses.list()).size).toBe(0)
  }),
)

for (const [stuck, change] of [
  ["whose pause is unreadable", (id: SessionID) => sql`update ${SessionTable} set metadata = json_remove(metadata, '$.pause.source') where id = ${id}`],
  ["with a protected history", (id: SessionID) => sql`update ${SessionTable} set metadata = json_set(metadata, '$.messageHistory', json('{}')) where id = ${id}`],
  ["under maintenance", (id: SessionID) => sql`insert into session_maintenance_fence values(${id}, 'fixture', 'replace')`],
] as const) {
  it.instance(`the newest left-behind subagent ${stuck} does not keep the older ones paused`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const { db } = yield* Database.Service
      const root = ctx.chat.id
      const [older, newest] = yield* Effect.forEach(["Older", "Newest"], (title) => ctx.sessions.create({ parentID: root, title }))
      const { pause } = yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
      yield* ctx.pauses.write(older!.id, { ...(yield* ctx.pauses.get(older!.id))!, at: pause.at - 1 })
      yield* ctx.pauses.write(root, undefined)
      yield* db.run(change(newest!.id)).pipe(Effect.orDie)

      expect((yield* ctx.prompt.unpause({ sessionID: root })).changed).toBe(true)
      expect(yield* ctx.pauses.get(older!.id)).toBeUndefined()
      const left = yield* db.select({ metadata: SessionTable.metadata }).from(SessionTable).where(eq(SessionTable.id, newest!.id)).get()
        .pipe(Effect.orDie)
      expect(left?.metadata?.pause).toMatchObject({ root })
    }),
  )
}

it.instance("a subagent under maintenance does not keep the unpause from the ones that hold the same pause", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { db } = yield* Database.Service
    const root = ctx.chat.id
    yield* Effect.forEach(["One", "Two"], (title) => ctx.sessions.create({ parentID: root, title }))
    const { pause } = yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
    // The one the unpause comes to first.
    const [stuck, other] = yield* ctx.pauses.inherited(root, pause)
    yield* db.run(sql`insert into session_maintenance_fence values(${stuck!}, 'fixture', 'replace')`).pipe(Effect.orDie)

    expect(yield* ctx.prompt.unpause({ sessionID: root, source: { kind: "tui" } })).toMatchObject({ changed: true, skipped: 1 })
    expect(yield* ctx.pauses.get(root)).toBeUndefined()
    expect(yield* ctx.pauses.get(other!)).toBeUndefined()
    const left = yield* db.select({ metadata: SessionTable.metadata }).from(SessionTable).where(eq(SessionTable.id, stuck!)).get()
      .pipe(Effect.orDie)
    expect(left?.metadata?.pause).toMatchObject({ root, at: pause.at })
  }),
)

for (const over of ["", " that takes over a program's"] as const) {
  it.instance(`a subagent under maintenance does not keep a pause${over} from the others`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const { db } = yield* Database.Service
      const root = ctx.chat.id
      yield* Effect.forEach(["One", "Two"], (title) => ctx.sessions.create({ parentID: root, title }))
      if (over) yield* ctx.prompt.pause({ sessionID: root, source: { kind: "api", client: "restart" } })
      // The one the pause comes to first.
      const [stuck, other] = yield* ctx.sessions.children(root)
      yield* db.run(sql`insert into session_maintenance_fence values(${stuck!.id}, 'fixture', 'replace')`).pipe(Effect.orDie)

      const { pause, changed } = yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" }, notice: "Paused by a person" })
      expect(changed).toBe(true)
      expect(yield* ctx.pauses.get(other!.id)).toMatchObject({ root, at: pause.at, source: { kind: "tui" } })
      expect(JSON.stringify(yield* ctx.sessions.messages({ sessionID: root }))).toContain("Paused by a person")
    }),
  )
}

for (const lift of ["unpause", "prompt on another model"] as const) {
  it.instance(`a caller that goes away during its ${lift} leaves no subagent paused`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const root = ctx.chat.id
      const child = yield* ctx.sessions.create({ parentID: root, title: "Child" })
      const { pause } = yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
      yield* ctx.pauses.write(root, {
        ...pause,
        error: { code: "no_routable_account", message: "spent", model: ref, api_error: { name: "APIError" } },
      })
      const reached = yield* Deferred.make<void>()
      const proceed = yield* Deferred.make<void>()
      yield* ctx.llm.text("answered")
      const work: Effect.Effect<unknown, unknown> = lift === "unpause"
        ? ctx.prompt.unpause({ sessionID: root })
        : ctx.prompt.prompt(text(root, "go on", { model: other }))
      const caller = yield* work.pipe(
        Effect.provideService(BeforeRelease, () =>
          Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(proceed))),
        ),
        Effect.forkChild,
      )
      yield* awaitWithTimeout(Deferred.await(reached), "the caller did not start to release the subagents")
      const leaving = yield* Fiber.interrupt(caller).pipe(Effect.forkChild({ startImmediately: true }))
      yield* Deferred.succeed(proceed, undefined)
      yield* Fiber.join(leaving)
      expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
    }),
  )
}

for (const again of ["the root", "the root's parent"] as const) {
  it.instance(`a subagent not released yet when ${again} is paused again is released with that pause`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const root = yield* ctx.sessions.create({ parentID: ctx.chat.id, title: "Root" })
      const child = yield* ctx.sessions.create({ parentID: root.id, title: "Child" })
      const pausedAgain = again === "the root" ? root.id : ctx.chat.id
      yield* ctx.prompt.pause({ sessionID: root.id, source: { kind: "tui" }, reason: "first" })
      const held = [{ messageID: MessageID.ascending(), at: 1 }]
      yield* ctx.pauses.write(child.id, { ...(yield* ctx.pauses.get(child.id))!, held })
      const reached = yield* Deferred.make<void>()
      const proceed = yield* Deferred.make<void>()
      const releasing = yield* ctx.prompt.unpause({ sessionID: root.id }).pipe(
        Effect.provideService(BeforeRelease, () =>
          Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(proceed))),
        ),
        Effect.forkChild,
      )
      yield* awaitWithTimeout(Deferred.await(reached), "the unpause did not list its subagents")
      const { pause } = yield* ctx.prompt.pause({ sessionID: pausedAgain, source: { kind: "api", client: "portal" } })
      yield* Deferred.succeed(proceed, undefined)
      yield* Fiber.join(releasing)

      expect(yield* ctx.pauses.get(child.id)).toEqual({
        at: pause.at,
        mode: "soft",
        state: "paused",
        source: { kind: "api", client: "portal" },
        root: pausedAgain,
        held,
      })
      yield* ctx.prompt.unpause({ sessionID: pausedAgain })
      expect(yield* ctx.pauses.get(root.id)).toBeUndefined()
      expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
    }),
  )
}

for (const change of ["unpause", "new timestamp", "new source"] as const) {
  it.instance(`a tree pause does not propagate or announce its old pause after root ${change}`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const root = ctx.chat.id
      const child = yield* ctx.sessions.create({ parentID: root, title: "Child" })
      const other = yield* ctx.sessions.create({ parentID: root, title: "Independent hold" })
      const reached = yield* Deferred.make<void>()
      const proceed = yield* Deferred.make<void>()
      const propagating = yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } }).pipe(
        Effect.provideService(BeforeChildren, (id) =>
          id === root ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(proceed))) : Effect.void,
        ),
        Effect.forkChild,
      )
      yield* awaitWithTimeout(Deferred.await(reached), "the root pause did not reach the descendant read")
      const original = yield* ctx.pauses.get(root)
      if (!original) throw new Error("expected a committed root pause before propagation")
      const independent = yield* ctx.prompt.pause({ sessionID: other.id, source: { kind: "tool", tool: "test" } })
      const replacement: SessionPause.Info = {
        ...original,
        at: change === "new timestamp" ? original.at + 1 : original.at,
        source: change === "new source" ? { kind: "api", client: "replacement" } : original.source,
      }
      if (change === "unpause") expect((yield* ctx.prompt.unpause({ sessionID: root })).changed).toBe(true)
      else yield* ctx.pauses.write(root, replacement)

      yield* Deferred.succeed(proceed, undefined)
      yield* Fiber.join(propagating)

      expect(yield* ctx.pauses.get(root)).toEqual(change === "unpause" ? undefined : replacement)
      expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
      expect(yield* ctx.pauses.get(other.id)).toEqual(independent.pause)
      const messages = yield* ctx.sessions.messages({ sessionID: root })
      const actions = messages.flatMap(({ parts }) =>
        parts.flatMap((part) => (part.type === "text" && part.metadata?.pause ? [part.metadata.pause.action] : [])),
      )
      expect(actions).toEqual(change === "unpause" ? ["unpause"] : [])
    }),
  )
}

it.instance("a pause notice prepared before unpause is not written after it", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const child = yield* ctx.sessions.create({ parentID: sessionID, title: "Child" })
    const reached = yield* Deferred.make<void>()
    const proceed = yield* Deferred.make<void>()
    const pausing = yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } }).pipe(
      Effect.provideService(BeforeChatMessage, Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(proceed)))),
      Effect.forkChild,
    )
    yield* awaitWithTimeout(Deferred.await(reached), "the pause notice did not reach the chat.message hook")
    const original = yield* ctx.pauses.get(sessionID)
    if (!original) throw new Error("the root pause was not committed before preparing its notice")
    expect(original.source.kind).toBe("tui")
    expect((yield* ctx.pauses.get(child.id))?.root).toBe(sessionID)

    const released = yield* awaitWithTimeout(ctx.prompt.unpause({ sessionID }), "the hook blocked root unpause")
    expect(released.changed).toBe(true)
    yield* Deferred.succeed(proceed, undefined)
    expect(yield* Fiber.join(pausing)).toEqual({ sessionID, pause: original, changed: true })

    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
    const messages = yield* ctx.sessions.messages({ sessionID })
    expect(messages).toHaveLength(1)
    expect(messages[0]?.parts[0]).toMatchObject({ type: "text", metadata: { pause: { action: "unpause" } } })
  }),
)

it.instance(
  "a subagent paused through its parent waits at its step boundary, and the parent's unpause finishes both",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const marker = path.join(ctx.directory, "release")
      yield* ctx.llm.tool("task", { description: "child work", prompt: "do child work", subagent_type: "general" })
      yield* ctx.llm.tool("bash", {
        command: `while [ ! -f '${marker}' ]; do sleep 0.01; done; echo child-tool-done`,
        description: "wait",
      })
      const turn = yield* ctx.prompt.prompt(text(ctx.chat.id, "delegate")).pipe(Effect.forkChild)
      const child = yield* settledWithin(
        ctx,
        ctx.chat.id,
        pollWithTimeout(
          ctx.sessions.children(ctx.chat.id).pipe(Effect.map((children) => children[0])),
          "the subagent session never appeared",
          "2 minutes",
        ),
        "the subagent session never appeared",
      )
      const both = [ctx.chat.id, child.id]
      yield* settledWithin(ctx, both, ctx.llm.wait(2), "the subagent's step never reached the model")
      yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
      expect((yield* ctx.pauses.get(child.id))?.root).toBe(ctx.chat.id)
      const stops: SessionPause.Info[] = []
      const write = ctx.pauses.write
      const writes = spyOn(ctx.pauses, "write").mockImplementation((id, pause) => {
        if (id === child.id && pause?.stoppedAt !== undefined) stops.push(pause)
        return write(id, pause)
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => writes.mockRestore()))
      yield* (yield* FSUtil.Service).writeWithDirs(marker, "")
      yield* settledWithin(
        ctx,
        both,
        pollWithTimeout(
          ctx.pauses.get(child.id).pipe(Effect.map((pause) => (pause?.stoppedAt ? true : undefined))),
          "the subagent never stopped at its step boundary",
          "2 minutes",
        ),
        "the subagent never stopped at its step boundary",
      )
      expect((yield* ctx.pauses.get(child.id))?.root).toBe(ctx.chat.id)
      // One write says that it stopped and who waits: an engine reading in between would resume the turn as well.
      expect(stops.map((stop) => stop.waiter?.pid)).toEqual([process.pid])
      expect(yield* ctx.llm.calls).toBe(2)

      yield* ctx.llm.text("child done")
      yield* ctx.llm.text("parent done")
      yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
      yield* settledWithin(ctx, both, Fiber.join(turn), "the parent's turn never finished after the unpause")
      yield* idle(ctx.chat.id)
      expect(yield* ctx.llm.calls).toBe(4)
      expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
      const task = toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))[0]
      expect(task.state.status === "completed" && task.state.output).toContain("child done")
    }),
  { git: true },
  240_000,
)

/*
 * 2026-11-15, Portal live check: a cleared pause came back. Unpause deleted the `pause` key, and session sync, which
 * adds every metadata key the local row lacks, copied it back from desktop's copy still holding the old pending pause.
 * `json_insert` applies the same add-only-if-missing rule to the row.
 */
it.instance("a cleared pause stays cleared when a peer's stale copy is merged in", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const stale = (yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "api", client: "portal" } })).pause
    yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
    const { db } = yield* Database.Service
    yield* db
      .update(SessionTable)
      .set({ metadata: sql`json_insert(${SessionTable.metadata}, '$.pause', json(${JSON.stringify(stale)}))` })
      .where(eq(SessionTable.id, ctx.chat.id))
      .run()
      .pipe(Effect.orDie)
    expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()
    expect((yield* ctx.pauses.list()).has(ctx.chat.id)).toBe(false)
    const refused = yield* ctx.prompt.sendNow(ctx.chat.id).pipe(Effect.flip)
    expect(refused).toMatchObject({ _tag: "SessionSendNowRefusedError", reason: "empty" })
  }),
)

for (const action of ["unpause", "discard"] as const) {
  for (const replacement of [
    { name: "timestamp", at: 1 },
    { name: "source kind", source: { kind: "api" as const } },
    { name: "source session", source: { kind: "tui" as const, sessionID: "ses_other" } },
    { name: "source title", source: { kind: "tui" as const, sessionTitle: "Other" } },
    { name: "source machine", source: { kind: "tui" as const, machine: "other" } },
    { name: "source tool", source: { kind: "tui" as const, tool: "other" } },
    { name: "source client", source: { kind: "tui" as const, client: "other" } },
  ]) {
    it.instance(
      `${action} refuses a replacement pause with a changed ${replacement.name} without changing deferred calls`,
      () =>
        Effect.gen(function* () {
          const ctx = yield* pausedWithThreeCalls()
          const observed = yield* ctx.pauses.get(ctx.chat.id)
          if (!observed) throw new Error("expected the fixture to be paused")
          const input = {
            sessionID: ctx.chat.id,
            expectedPauseAt: observed.at,
            expectedPauseSource: observed.source,
          }
          const next = {
            ...observed,
            at: observed.at + (replacement.at ?? 0),
            source: replacement.source ?? observed.source,
          }
          yield* ctx.pauses.write(ctx.chat.id, next)
          const before = yield* ctx.sessions.messages({ sessionID: ctx.chat.id })

          const result = yield* (action === "unpause"
            ? Effect.exit(ctx.prompt.unpause(input).pipe(Effect.asVoid))
            : Effect.exit(ctx.prompt.discard(input).pipe(Effect.asVoid)))

          expect(result._tag).toBe("Failure")
          expect(
            result._tag === "Failure" &&
              result.cause.reasons.some(
                (reason) => reason._tag === "Fail" && reason.error instanceof SessionPause.ChangedError,
              ),
          ).toBe(true)
          expect(yield* ctx.pauses.get(ctx.chat.id)).toEqual(next)
          expect(yield* ctx.sessions.messages({ sessionID: ctx.chat.id })).toEqual(before)
          expect(yield* ctx.llm.calls).toBe(1)
        }),
      { git: true },
      60_000,
    )
  }

  for (const expectation of ["timestamp", "source", "both"] as const) {
    it.instance(
      `${action} accepts matching ${expectation} identity with reordered source keys`,
      () =>
        Effect.gen(function* () {
          const ctx = yield* pausedWithThreeCalls()
          const observed = yield* ctx.pauses.get(ctx.chat.id)
          if (!observed) throw new Error("expected the fixture to be paused")
          const source = {
            kind: "tool" as const,
            client: "vibeterm",
            machine: "test",
            tool: "move",
            sessionID: "ses_owner",
            sessionTitle: "Owner",
          }
          yield* ctx.pauses.write(ctx.chat.id, { ...observed, source })
          yield* ctx.llm.text("continued")
          const input = {
            sessionID: ctx.chat.id,
            ...(expectation !== "source" && { expectedPauseAt: observed.at }),
            ...(expectation !== "timestamp" && {
              expectedPauseSource: {
                sessionTitle: "Owner",
                sessionID: "ses_owner",
                tool: "move",
                machine: "test",
                client: "vibeterm",
                kind: "tool" as const,
              },
            }),
          }

          const result = yield* ctx.prompt[action](input)

          if (action === "discard") {
            expect(result).toEqual({ sessionID: ctx.chat.id, discarded: 3 })
            expect((yield* ctx.pauses.get(ctx.chat.id))?.source).toEqual(source)
            expect(
              toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id })).map((part) => part.state.status),
            ).toEqual(["error", "error", "error"])
            expect(yield* ctx.llm.calls).toBe(1)
            return
          }
          expect(result).toEqual({ sessionID: ctx.chat.id, changed: true, deferred: 3 })
          yield* ctx.llm.wait(2)
          yield* idle(ctx.chat.id)
          expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()
          expect(
            toolParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id })).map((part) => part.state.status),
          ).toEqual(["completed", "completed", "completed"])
        }),
      { git: true },
      60_000,
    )
  }
}

const refusalMessage = "No routable Claude account: 3 accounts spent (incident inc_1763330000000_7)"
const refusalBody = {
  type: "error",
  error: {
    type: "rate_limit_error",
    code: "no_routable_account",
    message: refusalMessage,
    reset_at: null,
    incident_id: "inc_1763330000000_7",
    request_id: "req_park",
    profiles: [{ id: "work", reason: "spent", resets_at: null }],
  },
}

it.instance("a wire inbox route guard is ignored and stripped before persistence", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const input = text(ctx.chat.id, "original", { noReply: true })
    const partID = PartID.ascending()
    yield* ctx.prompt.prompt({
      ...input,
      parts: [...input.parts, {
        type: "text", id: partID, text: "", ignored: true, synthetic: true,
        metadata: {
          custom: "keep",
          vibetermInboxReceipt: { version: 1, partIds: [partID] },
          vibetermInboxRouteGuard: {
            version: 1, sessionID: ctx.chat.id, messageID: input.messageID, expected: { kind: "cleared" },
          },
        },
      }],
    })

    const history = yield* ctx.sessions.messages({ sessionID: ctx.chat.id })
    const stored = history[0]?.parts.find((part) => part.id === partID)
    expect(history.map(({ info }) => info.id)).toEqual([input.messageID])
    expect(stored?.type === "text" && stored.metadata).toEqual({ custom: "keep" })
  }),
)

for (const scenario of ["exact park", "tier park", "released park", "another message", "absent pause", "explicitly cleared"] as const) {
  it.instance(`a trusted inbox route guard checks ${scenario} before admitting the receipt`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const input = text(ctx.chat.id, "inbox override", { noReply: true, agent: "plan", model: other })
      const messageID = MessageID.ascending()
      const partID = PartID.ascending()
      const receiptID = PartID.ascending()
      const code = scenario === "tier park" ? "loaner_tier_unavailable" : "no_routable_account"
      const pause: SessionPause.Info = {
        at: Date.now(), mode: "soft", state: "paused", source: { kind: "api", client: code },
        error: { code, message: refusalMessage, model: scenario === "tier park" ? { ...ref, variant: "high" } : ref, api_error: {} },
      }
      const parked = scenario !== "absent pause" && scenario !== "explicitly cleared"
      if (parked) yield* ctx.pauses.write(ctx.chat.id, pause)
      if (scenario === "explicitly cleared") yield* ctx.pauses.write(ctx.chat.id, undefined)
      const stamped: SessionV1.TextPart = {
        id: receiptID, sessionID: ctx.chat.id, messageID, type: "text", text: "", ignored: true, synthetic: true,
        metadata: {
          vibetermInboxReceipt: { version: 1, partIds: [partID] },
          vibetermInboxRouteGuard: {
            version: 1, sessionID: ctx.chat.id, messageID: scenario === "another message" ? MessageID.ascending() : messageID,
            expected: parked
              ? { kind: "park", at: pause.at, source: { client: code, kind: "api" }, refusedRoute: ref }
              : { kind: "cleared" },
          },
        },
      }

      const before = yield* ctx.sessions.get(ctx.chat.id)
      const admission = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
      const result = yield* ctx.prompt.prompt({ ...input, messageID, parts: [{ type: "text", id: partID, text: "inbox override" }] }, admission).pipe(
        Effect.provideService(ChatMessageFixture, (parts) => Effect.gen(function* () {
          parts.push(stamped)
          if (scenario === "released park") yield* ctx.pauses.write(ctx.chat.id, undefined)
        })),
        Effect.result,
      )
      const accepted = yield* Deferred.await(admission).pipe(Effect.result)
      const history = yield* ctx.sessions.messages({ sessionID: ctx.chat.id })
      if (scenario === "exact park" || scenario === "tier park" || scenario === "explicitly cleared") {
        expect(result._tag).toBe("Success")
        expect(accepted._tag).toBe("Success")
        expect(history.map(({ info }) => info.id)).toEqual([messageID])
        const receipt = history[0]?.parts.find((part) => part.id === receiptID)
        expect(receipt?.type === "text" && receipt.metadata).toEqual({
          vibetermInboxReceipt: { version: 1, partIds: [partID] },
        })
        return
      }
      const failure = { _tag: "Failure", failure: {
        _tag: "PromptAdmissionRejected", message: "Vibeterm inbox route park changed before admission",
      } }
      expect(result).toMatchObject(failure)
      expect(accepted).toMatchObject(failure)
      expect(history).toEqual([])
      expect((yield* ctx.sessions.get(ctx.chat.id)).model).toEqual(before.model)
    }),
  )
}

const manualPause = {
  at: 1, mode: "soft", state: "paused", source: { kind: "api", client: "test" },
} as const satisfies SessionPause.Info

function unpausedPrompt(sessionID: SessionID) {
  const partID = PartID.ascending()
  const input = {
    sessionID, messageID: MessageID.ascending(), agent: "build", model: ref, noReply: true,
    parts: [{ type: "text", text: "answer", id: partID }],
  } satisfies SessionPrompt.PromptInput
  const receipt: SessionV1.TextPart = {
    id: PartID.ascending(), sessionID, messageID: input.messageID,
    type: "text", text: "", ignored: true, synthetic: true,
    metadata: {
      vibetermInboxReceipt: { version: 1, partIds: [partID] },
      vibetermInboxRouteGuard: {
        version: 1, sessionID, messageID: input.messageID, expected: { kind: "unpaused" },
      },
    },
  }
  return { input, stamp: (parts: unknown[]) => Effect.sync(() => { parts.push(receipt) }) }
}

const pausedAdmission = {
  _tag: "Failure",
  failure: { _tag: "PromptAdmissionRejected", message: "Session paused before admission" },
}

for (const [name, pause] of [["never paused", undefined], ["explicitly cleared", null], ["paused", manualPause]] as const) {
  it.instance(`unpaused inbox guard checks admission when ${name}`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = ctx.chat.id
      if (pause !== undefined) yield* ctx.pauses.write(sessionID, pause ?? undefined)
      expect((yield* ctx.sessions.get(sessionID)).metadata?.pause).toEqual(pause)
      const { input, stamp } = unpausedPrompt(sessionID)
      const admission = yield* Deferred.make<void, SessionPrompt.AdmissionError>()

      const result = yield* ctx.prompt.prompt(input, admission).pipe(
        Effect.provideService(ChatMessageFixture, stamp),
        Effect.result,
      )

      const history = yield* ctx.sessions.messages({ sessionID })
      const accepted = yield* Deferred.await(admission).pipe(Effect.result)
      if (pause) {
        expect(history).toEqual([])
        expect(result).toMatchObject(pausedAdmission)
        expect(accepted).toMatchObject(pausedAdmission)
        expect(yield* ctx.pauses.get(sessionID)).toEqual(manualPause)
      } else {
        expect(result._tag).toBe("Success")
        expect(accepted._tag).toBe("Success")
        expect(history.map(({ info }) => info.id)).toEqual([input.messageID])
      }
    }),
  )
}

it.instance("a prompt without an inbox guard is still admitted and held while paused", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    yield* ctx.pauses.write(sessionID, manualPause)
    const input = { ...text(sessionID, "held answer"), messageID: MessageID.ascending() }

    yield* ctx.prompt.prompt(input)

    expect((yield* ctx.sessions.messages({ sessionID })).map(({ info }) => info.id)).toEqual([input.messageID])
    expect((yield* ctx.pauses.get(sessionID))?.held?.map((item) => item.messageID)).toEqual([input.messageID])
    expect(yield* ctx.llm.calls).toBe(0)
  }),
)

fileBacked.instance("unpaused inbox guard refuses a pause committed while admission waits for the writer lock", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const { db } = yield* Database.Service
    const filename = yield* databaseFile
    // Let the engine retry in Effect instead of blocking the main thread that holds the other connection.
    yield* db.run("PRAGMA busy_timeout = 0")
    const { Database: SqliteDatabase } = yield* Effect.promise(() => import("bun:sqlite"))
    using writer = new SqliteDatabase(filename, { create: false })
    const prepared = yield* Deferred.make<void>()
    const enter = yield* Deferred.make<void>()
    const waiting = yield* Deferred.make<void>()
    const committed = yield* Deferred.make<void>()
    const clock = yield* Clock.Clock
    const { input, stamp } = unpausedPrompt(sessionID)
    const admission = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()

    const prompt = yield* ctx.prompt.prompt(input, admission).pipe(
      Effect.provideService(ChatMessageFixture, (parts) => stamp(parts).pipe(
        Effect.andThen(Deferred.succeed(prepared, undefined)),
        Effect.andThen(Deferred.await(enter)),
      )),
      Effect.provideService(Clock.Clock, {
        currentTimeMillis: clock.currentTimeMillis,
        currentTimeNanos: clock.currentTimeNanos,
        currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
        currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
        sleep: (duration) => Effect.currentSpan.pipe(Effect.matchEffect({
          onFailure: () => clock.sleep(duration),
          onSuccess: (span) => writer.inTransaction && span.name === "SessionPrompt.createUserMessage"
            ? Deferred.succeed(waiting, undefined).pipe(Effect.andThen(Deferred.await(committed)))
            : clock.sleep(duration),
        })),
      }),
      Effect.result,
      Effect.forkChild,
    )
    yield* awaitWithTimeout(Deferred.await(prepared), "the receipt hook never prepared admission")
    writer.run("BEGIN IMMEDIATE")
    writer.run(
      "UPDATE session SET metadata = json_set(coalesce(metadata, '{}'), '$.pause', json(?)) WHERE id = ?",
      [JSON.stringify(manualPause), sessionID],
    )
    yield* Deferred.succeed(enter, undefined)
    yield* awaitWithTimeout(Deferred.await(waiting), "admission never waited for the pause writer")
    writer.run("COMMIT")
    yield* Deferred.succeed(committed, undefined)

    const result = yield* Fiber.join(prompt)
    expect(yield* ctx.sessions.messages({ sessionID })).toEqual([])
    expect(result).toMatchObject(pausedAdmission)
    expect(yield* Deferred.await(admission).pipe(Effect.result)).toMatchObject(pausedAdmission)
    expect(yield* ctx.pauses.get(sessionID)).toEqual(manualPause)
  }),
)

const streamChunk = (delta: Record<string, unknown>) => ({
  id: "chatcmpl-test",
  object: "chat.completion.chunk",
  choices: [{ delta }],
})

// The model requests of the turn itself, without the title request.
const stepInputs = (inputs: Record<string, unknown>[]) =>
  inputs.filter((input) => !JSON.stringify(input).includes("Generate a title for this conversation"))

const assistants = (messages: SessionV1.WithParts[]) => messages.filter((msg) => msg.info.role === "assistant")

for (const scenario of ["surviving tool", "refused first", "refused first with selection"] as const) {
  it.instance(
    `next_step unpause keeps a held profile behind the ${scenario} step`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* setup({ queued_prompts: "next_step" })
        const sessionID = ctx.chat.id
        const original = text(sessionID, "original question")
        const refused = scenario !== "surviving tool"
        const selection = scenario === "refused first with selection" ? { agent: "plan", model: ref } : undefined
        const held = text(sessionID, "held override", refused ? { agent: "plan" } : { agent: "plan", model: other })
        if (refused) {
          yield* ctx.llm.push(httpError(429, refusalBody))
          yield* ctx.prompt.prompt(original)
          yield* ctx.prompt.prompt(held)
        } else {
          const gate = yield* Deferred.make<void>()
          yield* ctx.llm.push(
            reply().wait(Effect.runPromise(Deferred.await(gate))).tool("bash", {
              command: "printf original-tool-result",
              description: "provide the original result",
            }),
          )
          const turn = yield* ctx.prompt.prompt(original).pipe(Effect.forkChild)
          yield* ctx.llm.wait(1)
          yield* ctx.prompt.pause({ sessionID })
          yield* ctx.prompt.prompt(held)
          yield* Deferred.succeed(gate, undefined)
          yield* Fiber.join(turn)
        }
        expect((yield* ctx.pauses.get(sessionID))?.held?.map((item) => item.messageID)).toEqual([held.messageID])
        yield* ctx.llm.text("original answer")
        yield* ctx.llm.text("override answer")

        yield* ctx.prompt.unpause({ sessionID, selection })
        yield* ctx.llm.wait(2)
        yield* idle(sessionID)

        const requests = stepInputs(yield* ctx.llm.inputs)
        expect(requests.map((request) => request.model)).toEqual([
          ref.modelID, ref.modelID, held.model.modelID,
        ])
        expect(JSON.stringify(requests[1].messages)).not.toContain("held override")
        if (!refused) expect(JSON.stringify(requests[1].messages)).toContain("original-tool-result")
        expect(JSON.stringify(requests[2].messages)).toContain("held override")
        expect(assistants(yield* ctx.sessions.messages({ sessionID })).flatMap(({ info }) =>
          info.role === "assistant" && info.finish === "stop"
            ? [[info.parentID, info.agent, info.modelID]]
            : [],
        )).toEqual([
          [original.messageID, selection?.agent ?? "build", ref.modelID],
          [held.messageID, "plan", held.model.modelID],
        ])
      }),
    { git: true },
    30_000,
  )
}

it.instance(
  "unpause with a composer selection retries a refused prompt on the chosen route without a new user message",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup({ queued_prompts: "turn_end" })
      const sessionID = ctx.chat.id
      const refused = text(sessionID, "wait for an account", { variant: "high" })
      yield* ctx.llm.push(httpError(429, refusalBody))
      yield* ctx.prompt.prompt(refused)
      expect((yield* ctx.pauses.get(sessionID))?.error?.model).toEqual(ref)
      yield* ctx.llm.text("answered on the chosen route")

      const model = other
      yield* ctx.prompt.unpause({ sessionID, selection: { agent: "plan", model } })
      yield* ctx.llm.wait(2)
      yield* idle(sessionID)

      expect(stepInputs(yield* ctx.llm.inputs).map((input) => input.model)).toEqual([ref.modelID, model.modelID])
      const messages = yield* ctx.sessions.messages({ sessionID })
      expect(assistants(messages).map((msg) => msg.info)).toMatchObject([
        { parentID: refused.messageID, agent: "plan", modelID: model.modelID },
      ])
      expect(messages.find((msg) => msg.info.id === refused.messageID)?.info).toMatchObject({ agent: "plan", model })
    }),
  { git: true },
)

for (const [name, promptOrigin, saved] of [
  ["work OMO gave a child", { client: "oh-my-openagent", version: "5.0.0+fixture", purpose: "subagent" }, true],
  ["a person's one-turn prompt", undefined, false],
] as const) {
  it.instance(
    `admitting ${name} saves no choice for the session, and an unpause onto another model ${saved ? "saves" : "leaves"} it`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* setup()
        const sessionID = ctx.chat.id
        yield* ctx.llm.text("launched")
        yield* ctx.prompt.prompt(text(sessionID, "launch"))
        yield* ctx.prompt.pause({ sessionID })
        const held = text(sessionID, "go on", {
          promptOptions: { agent: "build", model: other }, ...(promptOrigin ? { promptOrigin } : {}),
        })
        yield* ctx.prompt.prompt(held)
        expect(yield* ctx.sessions.get(sessionID)).toMatchObject({ agent: "build", model: { id: ref.modelID } })

        yield* ctx.llm.text("resumed")
        yield* ctx.prompt.unpause({ sessionID, selection: { agent: "plan", model: { ...other, variant: "high" } } })
        yield* ctx.llm.wait(2)
        yield* idle(sessionID)

        expect(assistants(yield* ctx.sessions.messages({ sessionID })).at(-1)?.info).toMatchObject({
          parentID: held.messageID, agent: "plan", modelID: other.modelID,
        })
        expect(yield* ctx.sessions.get(sessionID)).toMatchObject(saved
          ? { agent: "plan", model: { id: other.modelID, variant: "high" } }
          : { agent: "build", model: { id: ref.modelID } })
      }),
    { git: true },
  )
}

/*
 * Runs a turn whose first model request Meridian refuses with `first`, and checks the session parked: one request,
 * no retry, the refused step and its partial output gone, the session paused with the refusal. Unpause must then
 * send the same request again and finish the turn.
 */
const parkAndUnpause = Effect.fn("test.parkAndUnpause")(function* (first: Item) {
  const ctx = yield* setup()
  yield* ctx.llm.push(first)
  yield* ctx.prompt.prompt(text(ctx.chat.id, "do the work"))
  expect(stepInputs(yield* ctx.llm.inputs)).toHaveLength(1)

  const pause = yield* ctx.pauses.get(ctx.chat.id)
  expect(pause?.state).toBe("paused")
  expect(pause?.stoppedAt).toBeNumber()
  expect(pause?.reason).toBe(SessionPause.parkReason(refusalMessage))
  expect(pause?.reason).toStartWith("opencode paused this session because")
  expect(pause?.source).toEqual({ kind: "api", client: "no_routable_account" })
  expect(pause?.error?.code).toBe("no_routable_account")
  expect(pause?.error?.incident_id).toBe("inc_1763330000000_7")
  const status = yield* (yield* SessionStatus.Service).get(ctx.chat.id)
  expect(status.type).toBe("idle")
  expect(status.paused?.reason).toBe(SessionPause.parkReason(refusalMessage))
  const parked = yield* ctx.sessions.messages({ sessionID: ctx.chat.id })
  expect(assistants(parked)).toEqual([])
  expect(JSON.stringify(parked)).not.toContain("half an answer")

  // A loop finds the pause and calls nothing.
  yield* ctx.prompt.loop({ sessionID: ctx.chat.id })
  expect(stepInputs(yield* ctx.llm.inputs)).toHaveLength(1)

  yield* ctx.llm.text("answered after unpause")
  const calls = yield* ctx.llm.calls
  const result = yield* ctx.prompt.unpause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
  expect(result).toEqual({ sessionID: ctx.chat.id, changed: true, deferred: 0 })
  yield* ctx.llm.wait(calls + 1)
  yield* idle(ctx.chat.id)
  expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()

  const inputs = stepInputs(yield* ctx.llm.inputs)
  expect(inputs).toHaveLength(2)
  expect(inputs[1].messages).toEqual(inputs[0].messages)

  const messages = yield* ctx.sessions.messages({ sessionID: ctx.chat.id })
  const answers = assistants(messages)
  expect(answers).toHaveLength(1)
  expect(answers[0].info.role === "assistant" && answers[0].info.error).toBeUndefined()
  expect(answers[0].parts.flatMap((part) => (part.type === "text" ? [part.text] : []))).toEqual([
    "answered after unpause",
  ])
  const notices = messages.flatMap((msg) => msg.parts.filter((part) => part.type === "text" && part.ignored))
  expect(notices.map((part) => part.type === "text" && part.metadata?.pause?.action)).toEqual(["pause", "unpause"])
  expect(notices[0]?.type === "text" && notices[0].text).toContain(`reason: ${SessionPause.parkReason(refusalMessage)}`)
})

it.instance(
  "a no-routable-account refusal before the stream parks the step without retrying; unpause sends the same request",
  () => parkAndUnpause(httpError(429, refusalBody)),
  { git: true },
  60_000,
)

it.instance(
  "a person's pause that takes over a park holds every route, and lifting it runs the refused step again",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      yield* ctx.llm.push(httpError(429, refusalBody))
      yield* ctx.prompt.prompt(text(ctx.chat.id, "do the work"))
      const park = yield* ctx.pauses.get(ctx.chat.id)
      expect(park?.error?.model).toBeDefined()

      const taken = yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "api", client: "portal" } })
      expect(taken.changed).toBe(true)
      expect(taken.pause.reason).toBeUndefined()
      expect(taken.pause.stoppedAt).toBe(park!.stoppedAt!)
      // A prompt on another route lifts a park. It does not lift a person's pause.
      yield* ctx.prompt.prompt(text(ctx.chat.id, "try elsewhere", { model: other }))
      const pause = yield* ctx.pauses.get(ctx.chat.id)
      expect(pause?.source).toEqual({ kind: "api", client: "portal" })
      expect(pause?.held).toHaveLength(1)
      expect(stepInputs(yield* ctx.llm.inputs)).toHaveLength(1)

      yield* ctx.llm.text("answered the work")
      yield* ctx.llm.text("answered elsewhere")
      const calls = yield* ctx.llm.calls
      yield* ctx.prompt.unpause({ sessionID: ctx.chat.id, source: { kind: "api", client: "portal" } })
      yield* ctx.llm.wait(calls + 1)
      yield* idle(ctx.chat.id)
      const inputs = stepInputs(yield* ctx.llm.inputs)
      expect(inputs[1]?.model).toBe(inputs[0]?.model)
      expect(inputs[1]?.messages).toEqual(inputs[0]?.messages)
      expect(answerTexts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))).toContain("answered the work")
    }),
  { git: true },
  60_000,
)

it.instance(
  "a no-routable-account refusal inside the stream drops the partial output and parks; unpause sends the same request",
  () =>
    parkAndUnpause(
      raw({
        // As @ai-sdk/anthropic passes it on: only the type and the message survive.
        head: [
          streamChunk({ role: "assistant" }),
          streamChunk({ content: "half an answer" }),
          { error: { type: "rate_limit_error", message: refusalMessage } },
        ],
      }),
    ),
  { git: true },
  60_000,
)

const answerTexts = (messages: SessionV1.WithParts[]) =>
  assistants(messages).flatMap((msg) => msg.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])))

/*
 * ses_e13fbe595ffeLpn236oxJ7OIZe, 2026-11-19 07:06Z: a step on a route no account could serve was in flight when
 * the user sent a prompt naming another route; the refusal parked the session and that prompt waited for a person.
 */
it.instance(
  "a refused step whose session has a newer prompt naming another model answers that prompt instead of parking",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const gate = yield* Deferred.make<void>()
      yield* ctx.llm.push(
        raw({
          head: [streamChunk({ role: "assistant" })],
          wait: Effect.runPromise(Deferred.await(gate)),
          tail: [{ error: { type: "rate_limit_error", message: refusalMessage } }],
        }),
      )
      yield* ctx.llm.text("answered on the other model")
      const turn = yield* ctx.prompt.prompt(text(ctx.chat.id, "do the work")).pipe(Effect.forkChild)
      yield* ctx.llm.wait(1)
      const next = yield* ctx.prompt.prompt(text(ctx.chat.id, "continue", { model: other })).pipe(Effect.forkChild)
      yield* pollWithTimeout(
        Effect.gen(function* () {
          const messages = yield* ctx.sessions.messages({ sessionID: ctx.chat.id })
          return messages.some((msg) => msg.parts.some((part) => part.type === "text" && part.text === "continue"))
            ? true
            : undefined
        }),
        "the second prompt was never stored",
        "10 seconds",
      )
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(turn)
      yield* Fiber.join(next)
      yield* idle(ctx.chat.id)

      expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()
      const inputs = stepInputs(yield* ctx.llm.inputs)
      expect(inputs.map((input) => input.model)).toEqual(["test-model", "other-model"])
      const messages = yield* ctx.sessions.messages({ sessionID: ctx.chat.id })
      expect(answerTexts(messages)).toEqual(["answered on the other model"])
      const answer = assistants(messages)[0]?.info
      expect(answer?.role === "assistant" ? String(answer.modelID) : undefined).toBe("other-model")
    }),
  { git: true },
  60_000,
)

/*
 * A refusal after a tool ran: the step cannot be thrown away, or the model asks for the tool again. The refusal
 * waits until the command has returned and `before` is done.
 */
const refusedAfterTool = Effect.fn("test.refusedAfterTool")(function* (
  before: (ctx: Effect.Success<ReturnType<typeof setup>>, input: SessionPrompt.PromptInput) => Effect.Effect<unknown, unknown, any>,
  { queued_prompts = "next_step", subagent = false }: Pick<ConfigV1.Info, "queued_prompts"> & { subagent?: boolean } = {},
) {
  const ctx = yield* setup({ queued_prompts })
  const sessionID = subagent ? (yield* ctx.sessions.create({ parentID: ctx.chat.id, title: "Pinned" })).id : ctx.chat.id
  const refuse = yield* Deferred.make<void>()
  const step = reply().tool("bash", { command: "echo sent >> marker; printf 'sent %s' once", description: "send" }).item()
  if (step.type !== "sse") throw new Error("expected a streamed step")
  yield* ctx.llm.push({
    ...step, head: [...step.head, ...step.tail.slice(0, 2)], wait: Effect.runPromise(Deferred.await(refuse)),
    tail: [{ error: { type: "rate_limit_error", message: refusalMessage } }],
  })
  const input = text(sessionID, "send it")
  const turn = yield* ctx.prompt.prompt(input).pipe(Effect.forkChild)
  yield* pollWithTimeout(
    ctx.sessions.messages({ sessionID }).pipe(Effect.map((messages) => messages.flatMap((msg) => msg.parts)
      .some((part) => part.type === "tool" && part.state.status === "completed") || undefined)),
    "the tool never completed",
    "10 seconds",
  )
  yield* before(ctx, input)
  yield* Deferred.succeed(refuse, undefined)
  // A subagent waits in its turn for the unpause.
  if (!subagent) yield* Fiber.await(turn)
  const { directory } = yield* TestInstance
  const check = Effect.gen(function* () {
    const [, ...inputs] = stepInputs(yield* ctx.llm.inputs)
    expect(JSON.stringify(inputs[0]?.messages).split("sent once")).toHaveLength(2)
    expect(yield* Effect.promise(() => Bun.file(path.join(directory, "marker")).text())).toBe("sent\n")
    const step = assistants(yield* ctx.sessions.messages({ sessionID }))[0]!
    expect(step.info).toMatchObject({ finish: "tool-calls" })
    expect(step.info.role === "assistant" && step.info.error).toBeUndefined()
    return inputs.map((item) => item.model)
  })
  return { ...ctx, sessionID, turn, check }
})

it.instance(
  "a refusal after a tool ran keeps the step, and unpause goes on from its result",
  () =>
    Effect.gen(function* () {
      const { llm, pauses, prompt, sessionID, check } = yield* refusedAfterTool(() => Effect.void)
      expect(yield* pauses.get(sessionID)).toMatchObject({
        state: "paused", cutTurn: true, source: { kind: "api", client: "no_routable_account" },
      })
      yield* llm.text("answered after unpause")
      yield* prompt.unpause({ sessionID })
      yield* llm.wait(2)
      yield* idle(sessionID)
      expect(yield* check).toEqual([ref.modelID])
    }),
  { git: true },
  30_000,
)

it.instance(
  "a refusal after a tool ran keeps the step of a subagent, which waits with its turn cut",
  () =>
    Effect.gen(function* () {
      const { llm, pauses, prompt, sessionID, turn, check } = yield* refusedAfterTool(() => Effect.void, { subagent: true })
      const pause = yield* pollWithTimeout(
        pauses.get(sessionID).pipe(Effect.map((pause) => pause?.stoppedAt === undefined ? undefined : pause)),
        "the subagent never paused",
        "10 seconds",
      )
      expect(pause.cutTurn).toBe(true)
      yield* llm.text("answered after unpause")
      yield* prompt.unpause({ sessionID })
      yield* Fiber.join(turn)
      expect(yield* check).toEqual([ref.modelID])
    }),
  { git: true },
  30_000,
)

it.instance(
  "a refusal after a tool ran keeps the step for a newer prompt on another model",
  () =>
    Effect.gen(function* () {
      const { pauses, sessionID, check } = yield* refusedAfterTool((ctx) =>
        Effect.gen(function* () {
          yield* ctx.llm.text("answered on the other model")
          yield* ctx.prompt.prompt(text(ctx.chat.id, "what happened?", { model: other, noReply: true }))
        }))
      yield* idle(sessionID)
      expect(yield* pauses.get(sessionID)).toBeUndefined()
      expect(yield* check).toEqual([other.modelID])
    }),
  { git: true },
  30_000,
)

it.instance(
  "a refusal after a tool ran keeps the step for the route an unpause chose meanwhile",
  () =>
    Effect.gen(function* () {
      const { pauses, sessionID, check } = yield* refusedAfterTool((ctx) =>
        Effect.gen(function* () {
          yield* ctx.llm.text("answered after switching routes")
          yield* ctx.prompt.pause({ sessionID: ctx.chat.id })
          yield* ctx.prompt.unpause({ sessionID: ctx.chat.id, selection: { agent: "plan", model: other } })
        }), { queued_prompts: "turn_end" })
      yield* idle(sessionID)
      expect(yield* pauses.get(sessionID)).toBeUndefined()
      expect(yield* check).toEqual([other.modelID])
    }),
  { git: true },
  30_000,
)

it.instance(
  "a refusal arriving after manual unpause does not park a pending turn on the old route",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup({ queued_prompts: "turn_end" })
      const sessionID = ctx.chat.id
      const gate = yield* Deferred.make<void>()
      yield* ctx.llm.push(
        raw({
          head: [streamChunk({ role: "assistant" })],
          wait: Effect.runPromise(Deferred.await(gate)),
          tail: [{ error: { type: "rate_limit_error", message: refusalMessage } }],
        }),
      )
      yield* ctx.llm.text("answered after switching routes")
      const input = text(sessionID, "keep my original prompt")
      const turn = yield* ctx.prompt.prompt(input).pipe(Effect.forkChild)
      yield* ctx.llm.wait(1)
      expect((yield* ctx.prompt.pause({ sessionID })).pause.state).toBe("pending")

      yield* ctx.prompt.unpause({ sessionID, selection: { agent: "plan", model: other } })
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(turn)
      yield* idle(sessionID)

      expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
      expect(stepInputs(yield* ctx.llm.inputs).map((request) => request.model)).toEqual([ref.modelID, other.modelID])
      const messages = yield* ctx.sessions.messages({ sessionID })
      expect(assistants(messages).map((msg) => msg.info)).toMatchObject([
        { parentID: input.messageID, agent: "plan", modelID: other.modelID },
      ])
    }),
  { git: true },
)

it.instance(
  "a refusal park holds a prompt on the refused model, and a prompt naming another model lifts it and runs",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      yield* ctx.llm.push(httpError(429, refusalBody))
      yield* ctx.prompt.prompt(text(ctx.chat.id, "do the work"))
      const parked = yield* ctx.pauses.get(ctx.chat.id)
      expect(parked?.error?.model).toEqual({ providerID: "test", modelID: "test-model" })

      yield* ctx.prompt.prompt(text(ctx.chat.id, "same route again"))
      const held = yield* ctx.pauses.get(ctx.chat.id)
      expect(held?.at).toBe(parked!.at)
      expect(held?.held).toHaveLength(1)
      expect(stepInputs(yield* ctx.llm.inputs)).toHaveLength(1)

      yield* ctx.llm.text("answered on the other model")
      yield* ctx.prompt.prompt(text(ctx.chat.id, "switch", { model: other }))
      yield* idle(ctx.chat.id)
      expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()
      const inputs = stepInputs(yield* ctx.llm.inputs)
      expect(inputs.map((input) => input.model)).toEqual(["test-model", "other-model"])
      expect(answerTexts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))).toEqual([
        "answered on the other model",
      ])
    }),
  { git: true },
  60_000,
)

it.instance(
  "an error that is not a refusal still ends the turn with the error and no pause",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      yield* ctx.llm.error(400, { error: { type: "invalid_request_error", message: "invalid request: bad things" } })
      yield* ctx.prompt.prompt(text(ctx.chat.id, "do the work"))
      expect(stepInputs(yield* ctx.llm.inputs)).toHaveLength(1)
      expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()
      const answers = assistants(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))
      expect(answers).toHaveLength(1)
      const error = answers[0].info.role === "assistant" ? answers[0].info.error : undefined
      expect(error?.name).toBe("APIError")
      expect(JSON.stringify(error)).toContain("invalid request: bad things")
    }),
  { git: true },
  60_000,
)

it.instance(
  "a rate limit without the refusal is still retried as before, and parks nothing",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      yield* ctx.llm.push(
        raw({
          head: [
            streamChunk({ role: "assistant" }),
            {
              error: {
                type: "rate_limit_error",
                message: "Claude Max rate limit reached. Wait a moment and try again.",
              },
            },
          ],
        }),
      )
      yield* ctx.llm.text("recovered")
      const retries: GlobalEvent[] = []
      const listener = (event: GlobalEvent) => {
        if (event.payload?.type === "session.status" && event.payload.properties?.status?.type === "retry")
          retries.push(event)
      }
      GlobalBus.on("event", listener)
      yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", listener)))
      yield* ctx.prompt.prompt(text(ctx.chat.id, "do the work"))
      expect(stepInputs(yield* ctx.llm.inputs)).toHaveLength(2)
      expect(retries.length).toBe(1)
      expect(yield* ctx.pauses.get(ctx.chat.id)).toBeUndefined()
      const answers = assistants(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))
      expect(answers).toHaveLength(1)
      expect(answers[0].info.role === "assistant" && answers[0].info.error).toBeUndefined()
    }),
  { git: true },
  60_000,
)

// Which session a request is for: a subagent's first user message is its task prompt.
const firstUser = (needle: string) => (hit: { body: Record<string, unknown> }) => {
  const messages = Array.isArray(hit.body.messages) ? hit.body.messages : []
  return JSON.stringify(messages.find((msg) => msg?.role === "user") ?? "").includes(needle)
}

it.instance(
  "a provider refusal parks an active grandchild through an idle parent, not historical descendants",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const root = ctx.chat.id
      const neverStarted = yield* ctx.sessions.create({ parentID: root, title: "Never started" })
      const settled = yield* ctx.sessions.create({ parentID: root, title: "Settled" })
      const failed = yield* ctx.sessions.create({ parentID: root, title: "Failed" })
      const active = yield* ctx.sessions.create({ parentID: neverStarted.id, title: "Active", permission: allowAll })
      const note = path.join(ctx.directory, "child.txt")
      yield* (yield* FSUtil.Service).writeWithDirs(note, "child input")
      yield* ctx.llm.text("settled reply")
      expect(answerTexts([yield* ctx.prompt.prompt(text(settled.id, "settle"))])).toEqual(["settled reply"])
      yield* ctx.llm.error(400, { error: { type: "invalid_request_error", message: "invalid request" } })
      const failure = yield* ctx.prompt.prompt(text(failed.id, "fail"))
      expect(failure.info.role === "assistant" && failure.info.error?.name).toBe("APIError")

      const tail = yield* Deferred.make<void>()
      yield* Effect.addFinalizer(() => Deferred.succeed(tail, undefined))
      yield* ctx.llm.push(reply().wait(Effect.runPromise(Deferred.await(tail))).tool("read", { filePath: note }))
      const childInput = text(active.id, "active child work")
      // A paused subagent also looks every 2 seconds whether its pause is gone. Never here: the unpause has to wake it.
      const clock = yield* Clock.Clock
      const childTurn = yield* ctx.prompt.prompt(childInput).pipe(
        Effect.provideService(Clock.Clock, {
          currentTimeMillis: clock.currentTimeMillis,
          currentTimeNanos: clock.currentTimeNanos,
          currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
          currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
          sleep: (duration) => (Duration.toMillis(duration) === 2_000 ? Effect.never : clock.sleep(duration)),
        }),
        Effect.forkChild,
      )
      yield* awaitWithTimeout(ctx.llm.wait(3), "the grandchild did not reach its provider")

      yield* ctx.llm.push(httpError(429, refusalBody))
      yield* ctx.prompt.prompt(text(root, "root work"))
      expect((yield* ctx.pauses.get(root))?.error?.code).toBe("no_routable_account")
      expect((yield* ctx.pauses.get(active.id))?.root).toBe(root)
      expect([...(yield* ctx.pauses.list()).keys()].sort()).toEqual([root, active.id].sort())

      yield* ctx.llm.textMatch(firstUser("first admission"), "started while the root was parked")
      const first = yield* ctx.prompt.prompt(text(neverStarted.id, "first admission"))
      expect(answerTexts([first])).toEqual(["started while the root was parked"])
      yield* Deferred.succeed(tail, undefined)
      yield* pollWithTimeout(
        ctx.pauses.get(active.id).pipe(Effect.map((pause) => pause?.waiter)),
        "the active grandchild did not wait at its step boundary",
        "10 seconds",
      )
      expect(toolParts(yield* ctx.sessions.messages({ sessionID: active.id })).map(SessionPause.isDeferred)).toEqual([true])

      yield* ctx.llm.textMatch(firstUser("root work"), "root recovered")
      yield* ctx.llm.textMatch(firstUser("active child work"), "grandchild recovered")
      const rootPause = yield* ctx.pauses.get(root)
      if (!rootPause) throw new Error("expected the root to remain parked")
      yield* ctx.prompt.unpause({ sessionID: root, expectedPauseAt: rootPause.at, expectedPauseSource: rootPause.source })
      const answer = yield* awaitWithTimeout(
        Fiber.join(childTurn),
        "unpause did not finish the original grandchild turn",
        "60 seconds",
      )
      expect(answer.info).toMatchObject({ role: "assistant", parentID: childInput.messageID })
      expect(answerTexts([answer])).toEqual(["grandchild recovered"])
      expect(toolParts(yield* ctx.sessions.messages({ sessionID: active.id })).map((part) => part.state.status)).toEqual([
        "completed",
      ])
      expect(yield* ctx.pauses.get(active.id)).toBeUndefined()
    }),
  { git: true },
  60_000,
)

const resultParts = (messages: SessionV1.WithParts[]) =>
  messages.flatMap((msg) =>
    msg.parts.filter((part) => part.type === "text" && part.metadata?.[BackgroundTask.RESULT_KEY] !== undefined),
  )

// The test instance itself holds admissions; work started by the test is over once only those remain.
const ownerSettled = (baseline: number) =>
  pollWithTimeout(
    Effect.sync(() => (OwnerQuiescence.status().active <= baseline ? OwnerQuiescence.status() : undefined)),
    "the owner never settled",
    "10 seconds",
  )

it.instance(
  "a background subagent waiting for its parent's unpause is parked, so the owner can be sealed meanwhile",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const baseline = OwnerQuiescence.status().active
      const marker = path.join(ctx.directory, "release")
      const child = firstUser("CHILDPROMPT")
      const parent = firstUser("delegate")
      yield* ctx.llm.toolMatch(parent, "task", {
        description: "child work",
        prompt: "CHILDPROMPT",
        subagent_type: "general",
        background: true,
      })
      yield* ctx.llm.toolMatch(child, "bash", {
        command: `while [ ! -f '${marker}' ]; do sleep 0.01; done; echo child-tool-done`,
        description: "wait",
      })
      yield* ctx.llm.textMatch(parent, "parent waiting")
      yield* ctx.prompt.prompt(text(ctx.chat.id, "delegate"))
      const childID = (yield* ctx.sessions.children(ctx.chat.id))[0].id
      expect(BackgroundTask.read((yield* ctx.sessions.get(childID)).metadata)?.parentSessionID).toBe(ctx.chat.id)

      yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
      yield* (yield* FSUtil.Service).writeWithDirs(marker, "")
      const parked = yield* pollWithTimeout(
        Effect.sync(() => {
          const status = OwnerQuiescence.status()
          return status.active <= baseline && status.parked > 0 ? status : undefined
        }),
        "the waiting subagent never counted as parked",
        "10 seconds",
      )
      expect(parked.parked).toBeGreaterThan(0)
      expect((yield* ctx.pauses.get(childID))?.waiter?.pid).toBe(process.pid)

      const lease = OwnerQuiescence.acquire()
      expect(OwnerQuiescence.status().sealed).toBe(true)
      OwnerQuiescence.release(lease)

      yield* ctx.llm.textMatch(child, "child done")
      yield* ctx.llm.textMatch(parent, "parent ack")
      yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
      const delivered = yield* pollWithTimeout(
        ctx.sessions.messages({ sessionID: ctx.chat.id }).pipe(
          Effect.map((messages) => (resultParts(messages).length ? resultParts(messages) : undefined)),
        ),
        "the parent never received the background result",
        "10 seconds",
      )
      yield* idle(ctx.chat.id)
      yield* ownerSettled(baseline)
      expect(delivered).toHaveLength(1)
      expect(delivered[0].type === "text" && delivered[0].text).toContain("child done")
    }),
  { git: true },
  60_000,
)

it.instance(
  "the result of a subagent resumed by an engine that never saw its launch is only queued when a person chose that",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const baseline = OwnerQuiescence.status().active
      const child = yield* ctx.sessions.create({ parentID: ctx.chat.id, title: "Child", permission: allowAll })
      yield* BackgroundTask.write(ctx.sessions, (yield* Database.Service).db, child.id, {
        parentSessionID: ctx.chat.id,
        callID: "call_launch",
        description: "child work",
      })
      yield* ctx.prompt.prompt(text(child.id, "CHILDPROMPT", { noReply: true }))
      yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
      const inherited = yield* ctx.pauses.get(child.id)
      yield* ctx.pauses.write(child.id, { ...inherited!, state: "paused", stoppedAt: Date.now() })
      const plugin = yield* Plugin.Service
      const trigger = plugin.trigger
      const listing = spyOn(plugin, "trigger").mockImplementation(((name: string, input: { sessionID?: string }, output: { items?: unknown[] }) => {
        if (name === "background.list" && input.sessionID === ctx.chat.id)
          output.items?.push({ id: "bg_1", tool: "task", title: "child work", childSessionID: child.id, startedAt: 1, status: "running", wake: "queue" })
        return trigger(name as never, input as never, output as never)
      }) as typeof trigger)
      yield* Effect.addFinalizer(() => Effect.sync(() => listing.mockRestore()))

      yield* ctx.llm.textMatch(firstUser("CHILDPROMPT"), "child done")
      yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
      yield* pollWithTimeout(
        ctx.sessions.messages({ sessionID: ctx.chat.id }).pipe(
          Effect.map((messages) => (resultParts(messages).length ? true : undefined)),
        ),
        "the parent never received the background result",
        "10 seconds",
      )
      yield* ownerSettled(baseline)
      const messages = yield* ctx.sessions.messages({ sessionID: ctx.chat.id })
      expect(resultParts(messages)).toHaveLength(1)
      expect(messages.filter(({ info }) => info.role === "assistant")).toEqual([])
    }),
  { git: true },
  60_000,
)

it.instance(
  "an engine that never saw the launch resumes a subagent stopped by a pause and reports it to the parent once",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const baseline = OwnerQuiescence.status().active
      const child = yield* ctx.sessions.create({ parentID: ctx.chat.id, title: "Child", permission: allowAll })
      yield* BackgroundTask.write(ctx.sessions, (yield* Database.Service).db, child.id, {
        parentSessionID: ctx.chat.id,
        callID: "call_launch",
        description: "child work",
      })
      yield* ctx.prompt.prompt(text(child.id, "CHILDPROMPT", { noReply: true }))
      yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
      const inherited = yield* ctx.pauses.get(child.id)
      // What a replaced engine left: its loop stopped at the step boundary, and nobody here waits in the pause.
      yield* ctx.pauses.write(child.id, { ...inherited!, state: "paused", stoppedAt: Date.now() })

      yield* ctx.llm.textMatch(firstUser("CHILDPROMPT"), "child done")
      yield* ctx.llm.textMatch(firstUser("Background task completed"), "parent ack")
      yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
      yield* pollWithTimeout(
        ctx.sessions.messages({ sessionID: ctx.chat.id }).pipe(
          Effect.map((messages) => (resultParts(messages).length ? true : undefined)),
        ),
        "the parent never received the resumed subagent's result",
        "10 seconds",
      )
      yield* idle(ctx.chat.id)
      yield* ownerSettled(baseline)
      const delivered = resultParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))
      expect(delivered).toHaveLength(1)
      expect(delivered[0].type === "text" && delivered[0].text).toContain("child done")

      // The same state again, with the result already delivered: the child's turn is over and nothing is repeated.
      yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
      const again = yield* ctx.pauses.get(child.id)
      yield* ctx.pauses.write(child.id, { ...again!, state: "paused", stoppedAt: Date.now() })
      const calls = yield* ctx.llm.calls
      yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
      yield* ownerSettled(baseline)
      yield* idle(child.id)
      expect(resultParts(yield* ctx.sessions.messages({ sessionID: ctx.chat.id }))).toHaveLength(1)
      expect(yield* ctx.llm.calls).toBe(calls)
    }),
  { git: true },
  60_000,
)

const STOPPED = "Stopped before it was finished"
// What the parent is told about its background subagents: a failure's reason, or the answer.
const taskNews = (messages: SessionV1.WithParts[]) =>
  messages.flatMap(({ parts }) => parts.flatMap((part) =>
    part.type === "text" && part.text.includes("Background task") ? [part.text.includes(STOPPED) ? STOPPED : part.text] : []))

/** A subagent of the chat, as one launched in the background before the engine was replaced. */
const launched = Effect.fn("test.launched")(function* (ctx: Effect.Success<ReturnType<typeof setup>>) {
  const child = yield* ctx.sessions.create({ parentID: ctx.chat.id, title: "Child", permission: allowAll })
  yield* BackgroundTask.write(ctx.sessions, (yield* Database.Service).db, child.id, {
    parentSessionID: ctx.chat.id, callID: "call_launch", description: "child work",
  })
  return child.id
})

/** Pauses the chat and leaves `child` as a replaced engine does: its turn is cut, and nobody here waits in the pause. */
const cutOff = Effect.fn("test.cutOff")(function* (ctx: Effect.Success<ReturnType<typeof setup>>, child: SessionID) {
  // An answer the parent must not get as the result of the turn that was cut.
  yield* ctx.llm.text("an old answer")
  yield* ctx.prompt.prompt(text(child, "earlier work"))
  yield* ctx.prompt.prompt(text(child, "the work", { noReply: true }))
  yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
  yield* ctx.pauses.write(child, { ...(yield* ctx.pauses.get(child))!, state: "paused", stoppedAt: Date.now() })
})

// Nobody but the engine that was replaced knew the turn, so the unpause starts a run for it.
for (const when of ["before its run begins", "while another subagent is still released"] as const)
  for (const endsTurn of [true, false])
    it.instance(`${endsTurn ? "a person's Stop" : "an abort"} of a subagent an unpause takes up, ${when}, keeps it from running and ${endsTurn ? "tells the parent nothing" : "tells the parent that it was stopped"}`, () =>
      Effect.gen(function* () {
        const ctx = yield* setup()
        const root = ctx.chat.id
        const baseline = OwnerQuiescence.status().active
        for (const title of ["one", "other"]) yield* ctx.sessions.create({ parentID: root, title, permission: allowAll })
        yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
        const [child, other] = yield* ctx.pauses.inherited(root)
        yield* ctx.prompt.unpause({ sessionID: root })
        yield* BackgroundTask.write(ctx.sessions, (yield* Database.Service).db, child, {
          parentSessionID: root, callID: "call_launch", description: "child work",
        })
        yield* cutOff(ctx, child)
        expect(yield* ctx.pauses.inherited(root)).toEqual([child, other])

        const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
        const hold = Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)))
        const mutate = ctx.pauses.mutate
        if (when === "while another subagent is still released")
          yield* Effect.acquireRelease(
            Effect.sync(() => spyOn(ctx.pauses, "mutate").mockImplementation((input, change) =>
              input.sessionID === other ? hold.pipe(Effect.andThen(mutate(input, change))) : mutate(input, change))),
            (spy) => Effect.sync(() => spy.mockRestore()),
          )
        const unpaused = yield* ctx.prompt.unpause({ sessionID: root }).pipe(
          Effect.provideService(BeforeRun, when === "before its run begins" ? hold : Effect.void),
          Effect.forkScoped,
        )
        yield* awaitWithTimeout(Deferred.await(reached), "the unpause never came that far", "15 seconds")
        // The parent goes on with the news of an abort.
        for (const words of [...(endsTurn ? [] : ["parent ack"]), "the next answer", "unexpected"]) yield* ctx.llm.text(words)
        yield* awaitWithTimeout(ctx.prompt.cancel(child, { requester: "tui", endsTurn }), "the stop never returned", "15 seconds")
        yield* Deferred.succeed(go, undefined)
        yield* awaitWithTimeout(Fiber.join(unpaused), "the unpause never returned", "15 seconds")
        yield* ownerSettled(baseline)
        yield* idle(child)
        yield* idle(root)
        const calls = endsTurn ? 1 : 2
        expect(yield* ctx.llm.calls).toBe(calls)
        expect(taskNews(yield* ctx.sessions.messages({ sessionID: root }))).toEqual(endsTurn ? [] : [STOPPED])

        const next = text(child, "do this instead")
        const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the next prompt never returned", "15 seconds")
        expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
        expect(yield* ctx.llm.calls).toBe(calls + 1)
      }),
      { git: true },
      60_000,
    )

for (const when of ["before their runs begin", "while they run", "while the second is still released"] as const)
  for (const how of when === "while they run" ? ["a Stop", "an abort", "a Stop by run name"] as const : ["a Stop", "an abort"] as const)
    for (const via of when === "while the second is still released"
      ? ["its unpause", "a prompt that unpauses it", "an unpause without a pause of its own"] as const : ["its unpause"] as const)
    it.instance(`${how} of the parent ${when} ends the subagents that ${via} took up, and they tell it nothing`, () =>
      Effect.gen(function* () {
        const ctx = yield* setup()
        const root = ctx.chat.id
        const state = yield* SessionRunState.Service
        const baseline = OwnerQuiescence.status().active
        const children = [yield* launched(ctx), yield* launched(ctx)]
        for (const child of children) yield* ctx.prompt.prompt(text(child, "the work", { noReply: true }))
        yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
        for (const child of children)
          yield* ctx.pauses.write(child, { ...(yield* ctx.pauses.get(child))!, state: "paused", stoppedAt: Date.now() })
        const second = (yield* ctx.pauses.inherited(root))[1]!
        // The parent has a turn of its own to stop.
        if (via === "its unpause") yield* ctx.prompt.prompt(text(root, "the parent's work"))
        if (via === "an unpause without a pause of its own") yield* ctx.pauses.write(root, undefined)

        const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
        const hold = Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)))
        const mutate = ctx.pauses.mutate
        if (when === "while the second is still released")
          yield* Effect.acquireRelease(
            Effect.sync(() => spyOn(ctx.pauses, "mutate").mockImplementation((input, change) =>
              input.sessionID === second ? hold.pipe(Effect.andThen(mutate(input, change))) : mutate(input, change))),
            (spy) => Effect.sync(() => spy.mockRestore()),
          )
        if (when === "while they run") for (const _ of [root, ...children]) yield* ctx.llm.hang
        const unpause: Effect.Effect<unknown, unknown> = via === "a prompt that unpauses it"
          ? ctx.prompt.prompt(text(root, "go on", { unpause: true })) : ctx.prompt.unpause({ sessionID: root })
        const unpaused = yield* unpause.pipe(
          Effect.provideService(BeforeRun, when === "before their runs begin" ? hold : Effect.void),
          Effect.forkScoped,
        )
        if (when === "while they run") yield* awaitWithTimeout(ctx.llm.wait(3), "not all of them ran", "30 seconds")
        else yield* awaitWithTimeout(Deferred.await(reached), "the unpause never came that far", "15 seconds")
        const calls = yield* ctx.llm.calls
        for (const words of ["the next answer", "unexpected", "unexpected"]) yield* ctx.llm.text(words)
        const options = { requester: "tui", endsTurn: how !== "an abort" } as const
        const run = yield* state.current(root)
        yield* awaitWithTimeout(
          how === "a Stop by run name" ? ctx.prompt.cancelRun(root, run!, options) : ctx.prompt.cancel(root, options),
          "the stop never returned", "20 seconds")
        yield* Deferred.succeed(go, undefined)
        yield* awaitWithTimeout(Fiber.join(unpaused), "the unpause never returned", "15 seconds")
        yield* ownerSettled(baseline)
        for (const id of [root, ...children]) yield* idle(id)
        expect(yield* ctx.llm.calls).toBe(calls)
        expect(taskNews(yield* ctx.sessions.messages({ sessionID: root }))).toEqual([])

        const next = text(children[1]!, "do this instead")
        const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the next prompt never returned", "15 seconds")
        expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
        expect(yield* ctx.llm.calls).toBe(calls + 1)
      }),
      { git: true },
      90_000,
    )

for (const via of ["its unpause", "a prompt that unpauses it", "an unpause without a pause of its own"] as const)
  it.instance(`an exact abort of the parent's turn while ${via} releases subagents leaves them running, and they report`, () =>
    Effect.gen(function* () {
      const machineId = "test-exact-abort-release"
      const previous = process.env.VIBETERM_MACHINE_ID
      yield* Effect.addFinalizer(() => Effect.sync(() => {
        if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
        else process.env.VIBETERM_MACHINE_ID = previous
      }))
      process.env.VIBETERM_MACHINE_ID = machineId
      const ctx = yield* setup()
      const root = ctx.chat.id
      const state = yield* SessionRunState.Service
      const baseline = OwnerQuiescence.status().active
      const children = [yield* launched(ctx), yield* launched(ctx)]
      for (const child of children) yield* ctx.prompt.prompt(text(child, "the work", { noReply: true }))
      yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
      for (const child of children)
        yield* ctx.pauses.write(child, { ...(yield* ctx.pauses.get(child))!, state: "paused", stoppedAt: Date.now() })
      const second = (yield* ctx.pauses.inherited(root))[1]!
      if (via === "an unpause without a pause of its own") yield* ctx.pauses.write(root, undefined)
      const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
      const mutate = ctx.pauses.mutate
      yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(ctx.pauses, "mutate").mockImplementation((input, change) =>
          input.sessionID === second
            ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)), Effect.andThen(mutate(input, change)))
            : mutate(input, change))),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )
      const unpause: Effect.Effect<unknown, unknown> = via === "a prompt that unpauses it"
        ? ctx.prompt.prompt(text(root, "go on", { unpause: true })) : ctx.prompt.unpause({ sessionID: root })
      const unpaused = yield* unpause.pipe(Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(reached), "the release never came that far", "15 seconds")
      const calls = yield* ctx.llm.calls
      yield* ctx.llm.hang
      const turn = yield* ctx.prompt.prompt(text(root, "more work")).pipe(Effect.exit, Effect.forkScoped)
      yield* awaitWithTimeout(ctx.llm.wait(calls + 1), "the parent never ran", "20 seconds")
      const target = (yield* state.exactTarget(root))!
      const fence = { machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs: Number.MAX_SAFE_INTEGER } as const
      expect(yield* ctx.prompt.exactAbort(root, target, fence)).toEqual({ kind: "accepted" })
      yield* awaitWithTimeout(Fiber.join(turn), "the aborted turn never ended", "20 seconds")
      for (const _ of Array.from({ length: 6 })) yield* ctx.llm.text("an answer")
      yield* Deferred.succeed(go, undefined)
      yield* awaitWithTimeout(Fiber.join(unpaused), "the release never returned", "20 seconds")
      yield* ownerSettled(baseline)
      for (const id of [root, ...children]) yield* idle(id)
      expect(taskNews(yield* ctx.sessions.messages({ sessionID: root }))).toHaveLength(2)
    }),
    { git: true },
    90_000,
  )

it.instance("a Stop of the parent after a resumed subagent answered keeps the answer's report from starting it again", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const baseline = OwnerQuiescence.status().active
    const child = yield* launched(ctx)
    yield* ctx.prompt.prompt(text(child, "the work", { noReply: true }))
    yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
    yield* ctx.pauses.write(child, { ...(yield* ctx.pauses.get(child))!, state: "paused", stoppedAt: Date.now() })
    yield* ctx.llm.text("the subagent's answer")
    const answers = ctx.sessions.messages({ sessionID: child }).pipe(
      Effect.map((messages) => messages.filter(({ info }) => info.role === "assistant" && info.finish === "stop")))
    const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
    const get = ctx.sessions.get
    // The report reads the parent once the subagent has answered.
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(ctx.sessions, "get").mockImplementation((id) =>
        id !== root ? get(id) : Effect.gen(function* () {
          if ((yield* answers).length && (yield* Deferred.succeed(reached, undefined))) yield* Deferred.await(go)
          return yield* get(id)
        }))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* ctx.prompt.unpause({ sessionID: root })
    yield* awaitWithTimeout(Deferred.await(reached), "the report never came that far", "15 seconds")
    const calls = yield* ctx.llm.calls
    yield* ctx.llm.text("unexpected")
    yield* awaitWithTimeout(ctx.prompt.cancel(root, { requester: "tui", endsTurn: true }), "the stop never returned", "20 seconds")
    yield* Deferred.succeed(go, undefined)
    yield* ownerSettled(baseline)
    for (const id of [root, child]) yield* idle(id)
    expect(yield* ctx.llm.calls).toBe(calls)
    expect(taskNews(yield* ctx.sessions.messages({ sessionID: root }))).toEqual([])
    expect(yield* answers).toHaveLength(1)
  }),
  { git: true },
  90_000,
)

for (const [endsTurn, by] of [[true, "a person's Stop"], [false, "an abort"]] as const)
  it.instance(`${by} of a resumed subagent while its deferred call runs ${endsTurn ? "tells the parent nothing" : "tells the parent that it was stopped"}`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const baseline = OwnerQuiescence.status().active
      const root = ctx.chat.id
      const child = yield* launched(ctx)
      const gate = yield* Deferred.make<void>()
      yield* ctx.llm.push(reply().wait(Effect.runPromise(Deferred.await(gate))).text("I will run a tool")
        .tool("bash", { command: "sleep 30", description: "slow" }))
      const turn = yield* ctx.prompt.prompt(text(child, "do the work")).pipe(Effect.forkScoped)
      yield* awaitWithTimeout(ctx.llm.wait(1), "the subagent never asked the model", "30 seconds")
      yield* ctx.prompt.pause({ sessionID: child, source: { kind: "tui" } })
      yield* Deferred.succeed(gate, undefined)
      yield* awaitWithTimeout(Fiber.join(turn), "the paused turn never ended", "30 seconds")
      yield* idle(child)

      for (const words of ["parent ack", "unexpected"]) yield* ctx.llm.text(words)
      yield* ctx.prompt.unpause({ sessionID: child })
      yield* pollWithTimeout(
        ctx.sessions.messages({ sessionID: child }).pipe(
          Effect.map((messages) => toolParts(messages).some((part) => part.state.status === "running") || undefined)),
        "the deferred call never ran",
        "20 seconds",
      )
      yield* awaitWithTimeout(ctx.prompt.cancel(child, { requester: "api", endsTurn }), "the stop never returned", "20 seconds")
      yield* ownerSettled(baseline)
      yield* idle(root)
      expect(taskNews(yield* ctx.sessions.messages({ sessionID: root }))).toEqual(endsTurn ? [] : [STOPPED])
    }),
    { git: true },
    90_000,
  )

it.instance("an exact abort before a resumed subagent has written anything tells the parent that it was stopped", () =>
  Effect.gen(function* () {
    const machineId = "exact-abort-machine"
    yield* machineIs(machineId)
    const ctx = yield* setup()
    const root = ctx.chat.id
    const state = yield* SessionRunState.Service
    const child = yield* launched(ctx)
    yield* cutOff(ctx, child)
    const baseline = OwnerQuiescence.status().active
    const [chosen, go] = yield* Effect.all([Deferred.make<Runner.ExactTarget>(), Deferred.make<void>()])
    const unpaused = yield* ctx.prompt.unpause({ sessionID: root }).pipe(
      Effect.provideService(BeforeGet, Effect.gen(function* () {
        const target = yield* state.exactTarget(child).pipe(Effect.orDie)
        if (!target || (yield* Deferred.isDone(chosen))) return
        yield* Deferred.succeed(chosen, target)
        yield* Deferred.await(go)
      }) as Effect.Effect<void>),
      Effect.forkScoped,
    )
    const target = yield* awaitWithTimeout(Deferred.await(chosen), "the run never chose its input", "20 seconds")
    for (const words of ["parent ack", "unexpected"]) yield* ctx.llm.text(words)
    const fence = { machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs: Number.MAX_SAFE_INTEGER } as const
    expect(yield* ctx.prompt.exactAbort(child, target, fence)).toEqual({ kind: "accepted" })
    yield* Deferred.succeed(go, undefined)
    yield* Fiber.join(unpaused)
    yield* ownerSettled(baseline)
    yield* idle(root)
    expect(taskNews(yield* ctx.sessions.messages({ sessionID: root }))).toEqual([STOPPED])
    expect(yield* ctx.llm.calls).toBe(2)
  }),
  { git: true },
  60_000,
)

fileBacked.instance("a Stop while a /compact waits for another process's write leaves the undo open", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const undo = yield* SessionRevert.Service
    const { info } = yield* ctx.prompt.prompt(text(sessionID, "undone", { noReply: true }))
    yield* undo.revert({ sessionID, messageID: info.id, files: false })
    const writer = yield* newSqlite(yield* databaseFile)
    let stopped = false
    const waiting = yield* Deferred.make<void>()
    const off = DatabaseTransaction.observeWait(() => {
      Effect.runSync(Deferred.succeed(waiting, undefined))
      return () => {}
    })
    yield* Effect.addFinalizer(() => Effect.sync(off))
    writer.run("BEGIN IMMEDIATE")
    const settled = yield* undo.settle(sessionID, () => stopped).pipe(Effect.forkScoped)
    yield* awaitWithTimeout(Deferred.await(waiting), "it never waited for the writer", "15 seconds")
    stopped = true
    writer.run("ROLLBACK")
    yield* awaitWithTimeout(Fiber.join(settled), "it never came to an end", "15 seconds")
    expect((yield* ctx.sessions.get(sessionID)).revert?.messageID).toBe(info.id)
  }),
  { git: true },
  60_000,
)

it.instance("a person's Stop by run name, before a resumed subagent has read anything, gives the parent no old answer", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const state = yield* SessionRunState.Service
    const child = yield* launched(ctx)
    yield* cutOff(ctx, child)
    const baseline = OwnerQuiescence.status().active
    const [reached, go] = yield* Effect.all([Deferred.make<string>(), Deferred.make<void>()])
    const unpaused = yield* ctx.prompt.unpause({ sessionID: root }).pipe(
      Effect.provideService(BeforeGet, Effect.gen(function* () {
        const run = yield* state.current(child).pipe(Effect.orDie)
        if (run === undefined || (yield* Deferred.isDone(reached))) return
        yield* Deferred.succeed(reached, run)
        yield* Deferred.await(go)
      }) as Effect.Effect<void>),
      Effect.forkScoped,
    )
    const run = yield* awaitWithTimeout(Deferred.await(reached), "the run never read its session", "20 seconds")
    yield* ctx.llm.text("unexpected")
    expect(yield* awaitWithTimeout(
      ctx.prompt.cancelRun(child, run, { requester: "api", endsTurn: true }), "the stop never returned", "20 seconds")).toBe(true)
    yield* Deferred.succeed(go, undefined)
    yield* Fiber.join(unpaused)
    yield* ownerSettled(baseline)
    expect(taskNews(yield* ctx.sessions.messages({ sessionID: root }))).toEqual([])
    expect(yield* ctx.llm.calls).toBe(1)
  }),
  { git: true },
  60_000,
)

// The subagent is released by then, but nobody asks for its run any more.
for (const what of ["its notice", "the session's history"] as const)
  it.instance(`an unpause that fails over ${what} leaves no subagent showing as busy`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const root = ctx.chat.id
      const child = yield* launched(ctx)
      yield* ctx.llm.text("root answer")
      yield* ctx.prompt.prompt(text(root, "root work"))
      yield* cutOff(ctx, child)
      // Only an unpause of a session that was stopped leaves a notice.
      yield* ctx.pauses.write(root, { ...(yield* ctx.pauses.get(root))!, state: "paused", stoppedAt: Date.now() })
      const baseline = OwnerQuiescence.status().active
      let failed = false
      const fail = Effect.suspend(() => {
        if (failed) return Effect.void
        failed = true
        return Effect.die(new Error("SQLiteError: disk I/O error"))
      })
      if (what === "the session's history") {
        const original = MessageV2.filterCompactedEffect
        yield* Effect.acquireRelease(
          Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect").mockImplementation((id) =>
            id === root ? fail.pipe(Effect.andThen(original(id))) : original(id))),
          (spy) => Effect.sync(() => spy.mockRestore()),
        )
      }
      const unpaused = yield* ctx.prompt.unpause({ sessionID: root }).pipe(
        Effect.provideService(BeforeFindMessage, what === "its notice" ? fail : Effect.void),
        Effect.exit,
      )
      expect(Exit.isFailure(unpaused)).toBe(true)
      yield* ownerSettled(baseline)
      expect(yield* ctx.pauses.get(child)).toBeUndefined()

      // Work that shows the subagent as busy and never comes to a run ends that again.
      expect(Exit.isFailure(yield* ctx.prompt.compact(child, () => Effect.fail("refused")).pipe(Effect.exit))).toBe(true)
      expect((yield* (yield* SessionStatus.Service).get(child)).type).toBe("idle")
    }),
    { git: true },
    60_000,
  )

for (const claim of ["is handed over", "cannot be written"] as const) {
  it.instance(
    `a subagent finds a pause it had already stopped for, which ${claim} as it starts to wait`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* setup()
        const root = ctx.chat.id
        const marker = path.join(ctx.directory, "release")
        yield* ctx.llm.tool("task", { description: "child work", prompt: "do child work", subagent_type: "general" })
        yield* ctx.llm.tool("bash", { command: `while [ ! -f '${marker}' ]; do sleep 0.01; done`, description: "wait" })
        const turn = yield* ctx.prompt.prompt(text(root, "delegate")).pipe(Effect.forkChild)
        yield* settledWithin(ctx, root, ctx.llm.wait(2), "the subagent's step never reached the model")
        const child = (yield* ctx.sessions.children(root))[0]!
        const { pause } = yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
        const mutate = ctx.pauses.mutate
        let writes = 0
        // What an engine that is gone left: the pause says that the turn stopped, but nobody waits in it.
        const replace = Effect.gen(function* () {
          const again = { at: pause.at + writes, source: { kind: "api" as const, client: "portal" } }
          for (const id of [root, child.id])
            yield* ctx.pauses.write(id, { ...(yield* ctx.pauses.get(id))!, ...again, state: "paused", stoppedAt: Date.now() })
        })
        const claiming = spyOn(ctx.pauses, "mutate").mockImplementation((input, change) => {
          if (input.sessionID !== child.id || ++writes > 2) return mutate(input, change)
          if (writes === 2 && claim === "cannot be written") return Effect.die(new Error("SQLiteError: database is locked"))
          return replace.pipe(Effect.andThen(mutate(input, change)))
        })
        yield* Effect.addFinalizer(() => Effect.sync(() => claiming.mockRestore()))
        yield* (yield* FSUtil.Service).writeWithDirs(marker, "")
        if (claim === "is handed over") {
          const waiting = yield* pollWithTimeout(
            ctx.pauses.get(child.id).pipe(Effect.map((held) => (held?.waiter ? held : undefined))),
            "the waiting subagent never named its engine",
            "20 seconds",
          )
          expect(waiting).toMatchObject({ at: pause.at + 2, waiter: { pid: process.pid } })
        } else yield* settledWithin(ctx, [root, child.id], Fiber.await(turn), "the paused turn never ended")

        yield* ctx.llm.text("child done")
        yield* ctx.llm.text("parent done")
        yield* ctx.prompt.unpause({ sessionID: root })
        // The subagent's turn goes on exactly once, and so does its parent's.
        yield* settledWithin(ctx, [root, child.id], ctx.llm.wait(4), "the subagent was never resumed")
        yield* Fiber.await(turn)
        yield* idle(child.id)
        yield* idle(root)
        const resumed = (yield* ctx.llm.inputs).slice(2).filter((body) => !JSON.stringify(body).includes("delegate"))
        expect(resumed).toHaveLength(1)
      }),
    { git: true },
    180_000,
  )
}

for (const [held, machine] of [[false], [true], [false, { machineId: "this-machine" }]] as const)
  it.instance(`a subagent another living engine waits for is left to that engine${held ? ", with the prompt held for it" : ""}${machine ? ", also by one without a machine ID" : ""}`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      if (machine) yield* machineIs(undefined)
      const baseline = OwnerQuiescence.status().active
      const child = yield* ctx.sessions.create({ parentID: ctx.chat.id, title: "Child", permission: allowAll })
      yield* ctx.prompt.prompt(text(child.id, "CHILDPROMPT", { noReply: true }))
      yield* ctx.prompt.pause({ sessionID: ctx.chat.id, source: { kind: "tui" } })
      if (held) yield* ctx.prompt.prompt(text(child.id, "do this instead"))
      const inherited = yield* ctx.pauses.get(child.id)
      expect(inherited?.held?.length ?? 0).toBe(held ? 1 : 0)
      const waiter = { owner: "another-engine", pid: process.ppid, host: os.hostname(), ...machine }
      yield* ctx.pauses.write(child.id, { ...inherited!, state: "paused", stoppedAt: Date.now(), waiter })
      const calls = yield* ctx.llm.calls
      yield* ctx.llm.text("unexpected")
      yield* ctx.prompt.unpause({ sessionID: ctx.chat.id })
      yield* ownerSettled(baseline)
      expect(yield* ctx.llm.calls).toBe(calls)
      expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
    }),
    { git: true },
    60_000,
  )

it.effect("a tool part of the parent describes the background child it launched", () =>
  Effect.sync(() => {
    const part = (metadata: Record<string, unknown>) =>
      ({
        id: "prt_1",
        sessionID: "ses_parent",
        messageID: "msg_1",
        type: "tool",
        callID: "call_1",
        tool: "task",
        state: {
          status: "completed",
          input: { description: "child work" },
          output: "",
          title: "",
          metadata,
          time: { start: 1, end: 2 },
        },
      }) as unknown as SessionV1.Part
    expect(BackgroundTask.fromToolPart("ses_child", part({ sessionId: "ses_child", run_in_background: true, backgroundTaskId: "bg_1" }))).toEqual({
      parentSessionID: "ses_parent",
      callID: "call_1",
      jobID: "bg_1",
      description: "child work",
    })
    expect(BackgroundTask.fromToolPart("ses_child", part({ sessionId: "ses_child", background: true }))?.callID).toBe("call_1")
    expect(BackgroundTask.fromToolPart("ses_child", part({ sessionId: "ses_child" }))).toBeUndefined()
    expect(BackgroundTask.fromToolPart("ses_child", part({ sessionId: "ses_other", background: true }))).toBeUndefined()
  }),
)

/*
 * A coordinator-sized session written straight into the database: `turns` finished turns whose user rows carry
 * `diffBytes` of summary diff bodies, as m4max's long coordinator sessions do.
 */
const longHistory = Effect.fnUntraced(function* (sessionID: SessionID, turns: number, diffBytes: number) {
  const { db } = yield* Database.Service
  const body = "x".repeat(diffBytes)
  const start = Date.now() - turns * 10
  const rows = Array.from({ length: turns }, (_, i) => {
    const created = start + i * 10
    const user = MessageID.ascending()
    const assistant = MessageID.ascending()
    const message = (id: MessageID, at: number, data: object) =>
      ({ id, session_id: sessionID, time_created: at, time_updated: at, data }) as typeof MessageTable.$inferInsert
    const part = (messageID: MessageID, at: number, text: string) =>
      ({
        id: PartID.ascending(),
        message_id: messageID,
        session_id: sessionID,
        time_created: at,
        time_updated: at,
        data: { type: "text", text },
      }) as typeof PartTable.$inferInsert
    return {
      messages: [
        message(user, created, {
          role: "user",
          time: { created },
          agent: "build",
          model: ref,
          summary: { diffs: [{ file: "a.ts", before: body, after: body, patch: body, additions: 1, deletions: 1 }] },
        }),
        message(assistant, created + 1, {
          role: "assistant",
          parentID: user,
          time: { created: created + 1, completed: created + 2 },
          modelID: ref.modelID,
          providerID: ref.providerID,
          agent: "build",
          mode: "build",
          path: { cwd: "/", root: "/" },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
        }),
      ],
      parts: [part(user, created, `question ${i}`), part(assistant, created + 1, `answer ${i}`)],
    }
  })
  const messages = rows.flatMap((row) => row.messages)
  const parts = rows.flatMap((row) => row.parts)
  for (let i = 0; i < messages.length; i += 400)
    yield* db.insert(MessageTable).values(messages.slice(i, i + 400)).run().pipe(Effect.orDie)
  for (let i = 0; i < parts.length; i += 400)
    yield* db.insert(PartTable).values(parts.slice(i, i + 400)).run().pipe(Effect.orDie)
})

// Every write transaction that ends while `work` runs, with its statement count.
const underLock = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const holds: WriteHold.Released[] = []
    const stop = WriteHold.observe((hold) => holds.push(hold))
    const result = yield* work.pipe(Effect.ensuring(Effect.sync(stop)))
    return { result, holds }
  })

/*
 * The write lock is shared by every opencode process on the machine. Unpausing a coordinator on m4max held it for 55
 * and 78 s (2026-12-18): one transaction read the whole history and released every subagent's inherited pause.
 * Each transaction these actions run is bounded by a constant, whatever the history and the subagent tree.
 */
it.instance(
  "pause, unpause and prompt admission hold the write lock for a bounded number of statements in a long session",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = ctx.chat.id
      yield* longHistory(sessionID, 1500, 4000)
      const children = yield* Effect.forEach(Array.from({ length: 20 }, (_, i) => i), (i) =>
        ctx.sessions.create({ parentID: sessionID, title: `Child ${i}` }),
      )
      const bounded = <A, E, R>(work: Effect.Effect<A, E, R>) =>
        underLock(work).pipe(
          Effect.map(({ result, holds }) => {
            expect(holds.length).toBeGreaterThan(0)
            expect(Math.max(...holds.map((hold) => hold.statements))).toBeLessThanOrEqual(80)
            return result
          }),
        )

      yield* bounded(ctx.prompt.pause({ sessionID, source: { kind: "tui" } }))
      expect((yield* ctx.pauses.get(children[19].id))?.root).toBe(sessionID)
      const held = text(sessionID, "held")
      yield* bounded(ctx.prompt.prompt(held))
      yield* bounded(ctx.prompt.prompt({ ...text(sessionID, "note"), noReply: true }))
      yield* ctx.llm.text("resumed")
      yield* bounded(ctx.prompt.unpause({ sessionID }))
      // Unpause forks the loop and returns while the session still reads idle; the model call proves the loop ran.
      yield* ctx.llm.wait(1)
      yield* idle(sessionID)
      for (const child of children) expect(yield* ctx.pauses.get(child.id)).toBeUndefined()

      const selectedPause = yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
      const again = text(sessionID, "held again")
      yield* ctx.prompt.prompt(again)
      yield* ctx.llm.text("resumed again")
      yield* bounded(ctx.prompt.unpause({
        sessionID,
        expectedPauseAt: selectedPause.pause.at,
        expectedPauseSource: selectedPause.pause.source,
        selection: { agent: "plan", model: other },
      }))
      yield* ctx.llm.wait(2)
      yield* idle(sessionID)
      expect((yield* MessageV2.get({ sessionID, messageID: again.messageID })).info).toMatchObject({
        agent: "plan",
        model: other,
      })
      for (const child of children) expect(yield* ctx.pauses.get(child.id)).toBeUndefined()

      yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
      yield* ctx.llm.text("third")
      yield* bounded(ctx.prompt.prompt(text(sessionID, "go", { unpause: true })))
      expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
      for (const child of children) expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
    }),
  { git: true },
  120_000,
)

/*
 * Admission and unpause each run a few dozen statements under the machine's write lock. A transaction that hands the
 * event loop to other fibers between them holds the lock for as long as that other work takes: on a swapping m2pro
 * (2026-12-21/22) admission held it 56 s over 56 statements and an unpause 62 s over 45.
 */
fileBacked.instance("pause, unpause, prompt admission and run start do not give the event loop away while they hold the writer", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const filename = yield* databaseFile

    const { holds } = yield* writerDispatches(
      filename,
      Effect.gen(function* () {
        yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
        yield* ctx.prompt.prompt(text(sessionID, "held"))
        yield* ctx.llm.text("resumed")
        yield* ctx.prompt.unpause({ sessionID, selection: { agent: "plan", model: other } })
        yield* ctx.llm.wait(1)
        yield* idle(sessionID)
        yield* ctx.prompt.prompt({ ...text(sessionID, "note"), noReply: true })
      }),
    )

    const admission = holds.filter((hold) => hold.operation?.startsWith("SessionPrompt.createUserMessage"))
    const unpause = holds.filter((hold) => hold.operation?.startsWith("SessionPrompt.unpause"))
    const pause = holds.filter((hold) => hold.operation?.startsWith("SessionPrompt.pause"))
    const execution = holds.filter((hold) => hold.operation?.startsWith("Session.recordExecution"))
    for (const operation of [admission, unpause, pause, execution]) {
      expect(operation.length).toBeGreaterThan(0)
      expect(operation.map((hold) => hold.dispatches)).toEqual(operation.map(() => 0))
    }
  }),
  60_000,
)

/*
 * Runs `work` against a second connection, standing in for another engine, that holds the writer whenever `work` asks
 * for it. Each time the engine waits, the next of `moves` changes the session and lets the writer go; it is taken
 * again the moment the engine's own transaction ends, so every retry meets the next move.
 */
const whileMoving = <A, E, R>(
  moves: readonly ((writer: import("bun:sqlite").Database) => Effect.Effect<void>)[],
  work: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const filename = yield* databaseFile
    // Let the engine retry in Effect instead of blocking the main thread that holds the other connection.
    yield* db.run("PRAGMA busy_timeout = 0")
    const { Database: SqliteDatabase } = yield* Effect.promise(() => import("bun:sqlite"))
    using writer = new SqliteDatabase(filename, { create: false })
    const clock = yield* Clock.Clock
    const holds: WriteHold.Released[] = []
    let moved = 0
    const stop = WriteHold.observe((hold) => {
      holds.push(hold)
      if (moved < moves.length && !writer.inTransaction) writer.run("BEGIN IMMEDIATE")
    })
    writer.run("BEGIN IMMEDIATE")
    const result = yield* work.pipe(
      Effect.provideService(Clock.Clock, {
        currentTimeMillis: clock.currentTimeMillis,
        currentTimeNanos: clock.currentTimeNanos,
        currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
        currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
        // A refused BEGIN backs off for some milliseconds; Effect.retry's own sleep between attempts lasts zero.
        sleep: (duration) =>
          Effect.suspend(() =>
            writer.inTransaction && Duration.toMillis(duration) > 0 ? moves[moved++](writer) : Effect.void,
          ).pipe(
            Effect.provideService(Clock.Clock, clock),
            Effect.andThen(clock.sleep(duration)),
          ),
      }),
      Effect.result,
      Effect.ensuring(Effect.sync(stop)),
    )
    return { result, holds, moved }
  })

// Another engine writes the session's newest message, so a history read before that is out of date.
const touchNewest = (sessionID: SessionID) => (writer: import("bun:sqlite").Database) =>
  Effect.sync(() => {
    writer.run(
      `UPDATE message SET time_updated = time_updated + 1 WHERE id =
        (SELECT id FROM message WHERE session_id = ? ORDER BY time_created DESC, id DESC LIMIT 1)`,
      [sessionID],
    )
    writer.run("COMMIT")
  })

const heldBy = (holds: readonly WriteHold.Released[], operation: string) =>
  holds.filter((hold) => hold.operation?.startsWith(operation)).map((hold) => hold.statements)

const pausedLongSession = Effect.gen(function* () {
  const ctx = yield* setup()
  const sessionID = ctx.chat.id
  yield* longHistory(sessionID, 1500, 100)
  yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
  const held = text(sessionID, "held")
  yield* ctx.prompt.prompt(held)
  return { ...ctx, sessionID, held, selection: { agent: "plan", model: other } }
})

/*
 * An unpause with a selection reads the history before it takes the writer. When the history moves on in between,
 * reading it again under the lock held the writer, and since those transactions stopped yielding the whole engine,
 * for as long as a long session takes to read. It is read again outside the lock, however many times it moves.
 */
for (const moves of [1, 3])
  fileBacked.instance(
    `unpause rereads a history that moved ${moves}x before it got the writer outside the lock`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* pausedLongSession
        yield* ctx.llm.text("resumed")

        const { result, holds, moved } = yield* whileMoving(
          Array.from({ length: moves }, () => touchNewest(ctx.sessionID)),
          ctx.prompt.unpause({ sessionID: ctx.sessionID, selection: ctx.selection }),
        )
        yield* ctx.llm.wait(1)
        yield* idle(ctx.sessionID)

        expect(result).toMatchObject({ _tag: "Success", success: { changed: true } })
        expect(moved).toBe(moves)
        const unpause = heldBy(holds, "SessionPrompt.unpause")
        // One rolled-back transaction per move, then the one that released the pause.
        expect(unpause).toHaveLength(moves + 1)
        expect(Math.max(...unpause)).toBeLessThanOrEqual(80)
        expect((yield* MessageV2.get({ sessionID: ctx.sessionID, messageID: ctx.held.messageID })).info).toMatchObject(
          ctx.selection,
        )
      }),
    120_000,
  )

fileBacked.instance(
  "unpause gives up on a history that never stops moving and leaves the pause in place",
  () =>
    Effect.gen(function* () {
      const ctx = yield* pausedLongSession
      const pause = yield* ctx.pauses.get(ctx.sessionID)

      const { result, holds, moved } = yield* whileMoving(
        Array.from({ length: 50 }, () => touchNewest(ctx.sessionID)),
        ctx.prompt.unpause({ sessionID: ctx.sessionID, selection: ctx.selection }),
      )

      expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "PauseChangedError" } })
      if (Result.isFailure(result)) expect(result.failure).toBeInstanceOf(SessionPrompt.HistoryMoved)
      expect(moved).toBeLessThan(50)
      expect(Math.max(...heldBy(holds, "SessionPrompt.unpause"))).toBeLessThanOrEqual(80)
      expect(yield* ctx.pauses.get(ctx.sessionID)).toEqual(pause)
      expect((yield* MessageV2.get({ sessionID: ctx.sessionID, messageID: ctx.held.messageID })).info).toMatchObject({
        agent: "build",
        model: ref,
      })
      expect(yield* ctx.llm.calls).toBe(0)
    }),
  120_000,
)

fileBacked.instance(
  "an unpause that lands between another's attempts is the only one that resumes the turn",
  () =>
    Effect.gen(function* () {
      const ctx = yield* pausedLongSession
      yield* ctx.llm.text("resumed")
      const competing = yield* Deferred.make<SessionPrompt.UnpauseResult>()

      const { result, moved } = yield* whileMoving(
        [
          touchNewest(ctx.sessionID),
          (writer) =>
            Effect.gen(function* () {
              writer.run("COMMIT")
              yield* Deferred.succeed(
                competing,
                yield* ctx.prompt.unpause({ sessionID: ctx.sessionID, selection: ctx.selection }).pipe(Effect.orDie),
              )
            }),
        ],
        ctx.prompt.unpause({ sessionID: ctx.sessionID, selection: { agent: "build", model: ref } }),
      )
      yield* ctx.llm.wait(1)
      yield* idle(ctx.sessionID)

      expect(moved).toBe(2)
      expect(yield* Deferred.await(competing)).toMatchObject({ changed: true })
      expect(result).toMatchObject({ _tag: "Success", success: { changed: false, deferred: 0 } })
      expect(yield* ctx.pauses.get(ctx.sessionID)).toBeUndefined()
      expect((yield* MessageV2.get({ sessionID: ctx.sessionID, messageID: ctx.held.messageID })).info).toMatchObject(
        ctx.selection,
      )
      expect(yield* ctx.llm.calls).toBe(1)
    }),
  120_000,
)

for (const moves of [1, 50])
  fileBacked.instance(
    `discard never reads a history that moved ${moves}x under the lock`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* pausedLongSession
        const answer = (yield* ctx.sessions.messages({ sessionID: ctx.sessionID, limit: 10 })).findLast(
          (msg) => msg.info.role === "assistant",
        )
        if (!answer) throw new Error("expected an assistant message")
        const part = {
          id: PartID.ascending(),
          sessionID: ctx.sessionID,
          messageID: answer.info.id,
          type: "tool" as const,
          tool: "bash",
          callID: "call_deferred",
          state: { status: "pending" as const, input: {}, raw: "", metadata: SessionPause.deferredResult(1).metadata },
        }
        yield* ctx.sessions.updatePart(part)

        const { result, holds, moved } = yield* whileMoving(
          Array.from({ length: moves }, () => touchNewest(ctx.sessionID)),
          ctx.prompt.discard({ sessionID: ctx.sessionID }),
        )

        const discard = heldBy(holds, "SessionPrompt.discard")
        expect(Math.max(...discard)).toBeLessThanOrEqual(80)
        const stored = (yield* ctx.sessions.messages({ sessionID: ctx.sessionID })).flatMap((msg) => msg.parts)
          .find((item) => item.id === part.id)
        if (moves > 1) {
          expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "PauseChangedError" } })
          if (Result.isFailure(result)) expect(result.failure).toBeInstanceOf(SessionPrompt.HistoryMoved)
          expect(moved).toBeLessThan(moves)
          expect(stored).toMatchObject({ state: { status: "pending" } })
          return
        }
        expect(result).toMatchObject({ _tag: "Success", success: { discarded: 1 } })
        expect(discard).toHaveLength(2)
        expect(stored).toMatchObject({ state: { status: "error", error: "not run: discarded by /discard" } })
      }),
    120_000,
  )

const databaseFile = Effect.gen(function* () {
  const { db } = yield* Database.Service
  const paths = yield* db.all<{ name: string; file: string }>(sql`PRAGMA database_list`)
  const filename = paths.find((entry) => entry.name === "main")?.file
  if (!filename) throw new Error("expected a file-backed database")
  return filename
})

/*
 * Another process that can hold SQLite's writer, and a shifted clock for work that waits for it: every retry of a
 * refused BEGIN (2-40 ms) moves it on by a second, so minutes of waiting pass in as many real milliseconds. The pauses
 * between two attempts to record a step's completion move it on by their length. Nothing else does: a background loop
 * started under this clock would run round and round and carry it past every limit, so its sleeps only follow.
 */
const otherWriter = Effect.fnUntraced(function* () {
  const writer = yield* newSqlite(yield* databaseFile)
  const clock = yield* Clock.Clock
  let shift = 0
  const now = () => clock.currentTimeMillisUnsafe() + shift
  const follow = (duration: Duration.Duration) =>
    Effect.suspend(() => {
      const due = now() + Duration.toMillis(duration)
      return clock.sleep(Duration.millis(1)).pipe(Effect.repeat({ until: () => now() >= due }), Effect.asVoid)
    })
  const shifted = {
    currentTimeMillis: Effect.sync(now),
    currentTimeNanos: Effect.sync(() => BigInt(now()) * 1_000_000n),
    currentTimeMillisUnsafe: now,
    currentTimeNanosUnsafe: () => BigInt(now()) * 1_000_000n,
    sleep: (duration: Duration.Duration) =>
      Effect.gen(function* () {
        const ms = Duration.toMillis(duration)
        if (!writer.inTransaction) return yield* clock.sleep(duration)
        if (ms > 40 && !(yield* insideCleanup)) return yield* follow(duration)
        shift += Math.max(ms, 1000)
        yield* clock.sleep(Duration.millis(1))
      }),
  }
  return { writer, now, shifted, follow }
})

const insideCleanup = Effect.currentSpan.pipe(
  Effect.map((span) => {
    for (let current: Tracer.AnySpan | undefined = span; current?._tag === "Span"; current = Option.getOrUndefined(current.parent))
      if (current.name === "SessionProcessor.cleanup") return true
    return false
  }),
  Effect.orElseSucceed(() => false),
)

// A turn whose answer arrives while another process holds SQLite's writer.
const turnWithoutWriter = Effect.gen(function* () {
  const ctx = yield* setup()
  const sessionID = ctx.chat.id
  const { writer, now, shifted, follow } = yield* otherWriter()
  // For work beside the turn: it sleeps until the turn's retries have moved time that far.
  const following = { ...shifted, sleep: follow }
  const gate = yield* Deferred.make<void>()
  yield* ctx.llm.hold("answered once", Effect.runPromise(Deferred.await(gate)))
  const turn = yield* ctx.prompt
    .prompt(text(sessionID, "do the work"))
    .pipe(Effect.provideService(Clock.Clock, shifted), Effect.forkScoped)
  yield* awaitWithTimeout(ctx.llm.wait(1), "the turn never reached the model", "60 seconds")
  const waiting = yield* Deferred.make<void>()
  const stop = DatabaseTransaction.observeWait(() => {
    Effect.runSync(Deferred.succeed(waiting, undefined))
    return () => {}
  })
  yield* Effect.addFinalizer(() => Effect.sync(stop))
  writer.run("BEGIN IMMEDIATE")
  yield* Deferred.succeed(gate, undefined)
  yield* awaitWithTimeout(Deferred.await(waiting), "the turn never waited for the writer", "30 seconds")
  const began = now()
  const waitedFor = (ms: number) =>
    pollWithTimeout(Effect.sync(() => (now() - began >= ms ? true : undefined)), "time never moved on", "60 seconds")
  return { ...ctx, sessionID, writer, turn, shifted, following, now, waitedFor }
})

const answers = (ctx: { sessions: Session.Interface }, sessionID: SessionID) =>
  ctx.sessions.messages({ sessionID }).pipe(Effect.map((messages) => messages.filter((msg) => msg.info.role === "assistant")))

fileBacked.instance(
  "a turn that waits minutes for SQLite's writer shows it and then finishes once",
  () =>
    Effect.gen(function* () {
      const ctx = yield* turnWithoutWriter
      yield* ctx.waitedFor(300_000)
      expect(Busy.stage(ctx.sessionID)?.path.at(-1)?.name).toBe("sqlite.wait")
      expect(ctx.turn.pollUnsafe()).toBeUndefined()

      ctx.writer.run("ROLLBACK")
      const answer = yield* awaitWithTimeout(Fiber.join(ctx.turn), "the turn never finished", "30 seconds")

      expect(answer.info.role === "assistant" && answer.info.error).toBeUndefined()
      const stored = yield* answers(ctx, ctx.sessionID)
      expect(stored).toHaveLength(1)
      expect(stored[0].parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual(["answered once"])
      expect(stored[0].parts.filter((part) => part.type === "step-finish")).toHaveLength(1)
      expect(yield* ctx.llm.calls).toBe(1)
      yield* idle(ctx.sessionID)
    }),
  120_000,
)

fileBacked.instance(
  "Stop ends a turn that waits for SQLite's writer within a minute, though the writer never comes free",
  () =>
    Effect.gen(function* () {
      const ctx = yield* turnWithoutWriter
      yield* ctx.waitedFor(120_000)
      const stopped = ctx.now()
      yield* awaitWithTimeout(ctx.prompt.cancel(ctx.sessionID), "Stop waited for the writer", "30 seconds")
      yield* idle(ctx.sessionID)
      expect(ctx.writer.inTransaction).toBe(true)
      expect(ctx.now() - stopped).toBeLessThan(75_000)
      ctx.writer.run("ROLLBACK")
    }),
  120_000,
)

fileBacked.instance(
  "a pause asked for while a turn waits for SQLite's writer stops it at its step boundary",
  () =>
    Effect.gen(function* () {
      const ctx = yield* turnWithoutWriter
      yield* ctx.waitedFor(30_000)
      const pausing = yield* Deferred.make<void>()
      const stop = DatabaseTransaction.observeWait(() => {
        Effect.runSync(Deferred.succeed(pausing, undefined))
        return () => {}
      })
      yield* Effect.addFinalizer(() => Effect.sync(stop))
      const pause = yield* ctx.prompt.pause({ sessionID: ctx.sessionID, source: { kind: "tui" } }).pipe(Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(pausing), "the pause never waited for the writer", "30 seconds")
      expect(pause.pollUnsafe()).toBeUndefined()
      ctx.writer.run("ROLLBACK")
      expect(yield* awaitWithTimeout(Fiber.join(pause), "the pause never landed", "30 seconds")).toMatchObject({ changed: true })
      yield* awaitWithTimeout(Fiber.join(ctx.turn), "the turn never ended", "30 seconds")
      expect((yield* ctx.pauses.get(ctx.sessionID))?.state).toBe("paused")
      expect(yield* ctx.llm.calls).toBe(1)
    }),
  120_000,
)

fileBacked.instance(
  "a turn that never gets SQLite's writer ends with an error after ten minutes",
  () =>
    Effect.gen(function* () {
      const ctx = yield* turnWithoutWriter
      const errors: string[] = []
      const listener = (event: GlobalEvent) => {
        if (event.payload?.type === "session.error") errors.push(JSON.stringify(event.payload.properties))
      }
      GlobalBus.on("event", listener)
      yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", listener)))
      const began = ctx.now()
      yield* ctx.waitedFor(590_000)
      expect(ctx.turn.pollUnsafe()).toBeUndefined()
      yield* awaitWithTimeout(Fiber.await(ctx.turn), "the turn never gave up", "60 seconds")
      yield* idle(ctx.sessionID)
      // Ten minutes for the write that gave up, one for the writes that close the turn, and the completion retries.
      expect(ctx.now() - began).toBeLessThan(16 * 60_000)
      expect(errors).toHaveLength(1)
      expect(errors[0]).toContain("database is locked")
      ctx.writer.run("ROLLBACK")
    }),
  120_000,
)

const newSqlite = (filename: string) =>
  Effect.acquireRelease(
    Effect.promise(() => import("bun:sqlite")).pipe(Effect.map((sqlite) => new sqlite.Database(filename, { create: false }))),
    (writer) => Effect.sync(() => writer.close()),
  )

const isUnpauseNotice = (parts: unknown[]) => JSON.stringify(parts).includes('"action":"unpause"')

fileBacked.instance(
  "a prompt that lifts a pause gives up on a locked subagent after a minute, though it waits longer for itself",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = ctx.chat.id
      const { writer, now, shifted } = yield* otherWriter()
      const children = yield* Effect.forEach(["First", "Second"], (title) => ctx.sessions.create({ parentID: sessionID, title }))
      yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
      yield* ctx.llm.text("answered")
      let began = 0
      let released = 0
      yield* ctx.prompt.prompt(text(sessionID, "go on", { unpause: true })).pipe(
        Effect.provideService(BeforeRelease, () => Effect.sync(() => {
          began = now()
          writer.run("BEGIN IMMEDIATE")
        })),
        // The notice comes right after the subagents.
        Effect.provideService(ChatMessageFixture, (parts) => Effect.sync(() => {
          if (!isUnpauseNotice(parts)) return
          released = now()
          writer.run("ROLLBACK")
        })),
        Effect.provideService(Clock.Clock, shifted),
      )
      expect(released - began).toBeGreaterThanOrEqual(60_000)
      expect(released - began).toBeLessThan(75_000)
      expect([...(yield* ctx.pauses.list()).keys()].toSorted()).toEqual(children.map((child) => child.id).toSorted())
      expect(yield* ctx.llm.calls).toBe(1)
    }),
  120_000,
)

fileBacked.instance(
  "Stop ends a prompt that waits for SQLite's writer to lift a pause within a minute",
  () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = ctx.chat.id
      const { writer, now, shifted } = yield* otherWriter()
      yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
      let began = 0
      const turn = yield* ctx.prompt.prompt(text(sessionID, "go on", { unpause: true })).pipe(
        Effect.provideService(ChatMessageFixture, (parts) => Effect.sync(() => {
          if (!isUnpauseNotice(parts)) return
          began = now()
          writer.run("BEGIN IMMEDIATE")
        })),
        Effect.provideService(Clock.Clock, shifted),
        Effect.forkScoped,
      )
      yield* pollWithTimeout(
        Effect.sync(() => (began > 0 && now() - began >= 120_000 ? true : undefined)),
        "the prompt never waited two minutes",
        "60 seconds",
      )
      expect(turn.pollUnsafe()).toBeUndefined()
      const stopped = now()
      yield* awaitWithTimeout(ctx.prompt.cancel(sessionID), "Stop waited for the writer", "30 seconds")
      yield* awaitWithTimeout(Fiber.await(turn), "the stopped prompt never ended", "30 seconds")
      expect(now() - stopped).toBeLessThan(75_000)
      expect(writer.inTransaction).toBe(true)
      writer.run("ROLLBACK")
      yield* idle(sessionID)
      expect(yield* ctx.llm.calls).toBe(0)
    }),
  120_000,
)

for (const operation of ["Stop", "a rename", "a prompt"] as const)
  fileBacked.instance(
    `attaching to a turn that waits for SQLite's writer does not add the attach's wait to ${operation}`,
    () =>
      Effect.gen(function* () {
        const ctx = yield* turnWithoutWriter
        const live = yield* LiveEvents.Service
        const attach = yield* live
          .open({ sessionID: ctx.sessionID }, Effect.succeed({ messages: [], status: { type: "busy" as const } }))
          .pipe(Effect.provideService(Clock.Clock, ctx.following), Effect.result, Effect.forkScoped({ startImmediately: true }))
        const began = ctx.now()
        const work: Effect.Effect<unknown, unknown, never> =
          operation === "Stop"
            ? ctx.prompt.cancel(ctx.sessionID)
            : operation === "a rename"
              ? ctx.sessions.setTitle({ sessionID: ctx.sessionID, title: "Renamed" })
              : ctx.prompt.prompt(text(ctx.sessionID, "another"))
        yield* awaitWithTimeout(
          work.pipe(Effect.exit, Effect.provideService(Clock.Clock, ctx.shifted)),
          `${operation} waited for the attach`,
          "30 seconds",
        )
        // The attach's own limit, the minute each of them waits by itself, and the retries' one-second steps.
        expect(ctx.now() - began).toBeLessThan(100_000)
        const attached = yield* awaitWithTimeout(Fiber.join(attach), "the attach never ended", "30 seconds")
        // Stop also ends the write the attach waited for, so that attach may get through.
        if (operation !== "Stop")
          expect(attached).toMatchObject({ _tag: "Failure", failure: { name: "LiveEventsBusyError", status: 503 } })
        ctx.writer.run("ROLLBACK")
      }),
    120_000,
  )

it.instance("Stop between a prompt's admission and its run ends it without a model call", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const reached = yield* Deferred.make<void>()
    const go = yield* Deferred.make<void>()
    const turn = yield* ctx.prompt.prompt(text(ctx.chat.id, "never run")).pipe(
      Effect.provideService(BeforeRun, Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)))),
      Effect.forkScoped,
    )
    yield* awaitWithTimeout(Deferred.await(reached), "the prompt never reached its run", "15 seconds")
    yield* ctx.prompt.cancel(ctx.chat.id)
    yield* Deferred.succeed(go, undefined)
    yield* awaitWithTimeout(Fiber.join(turn), "the stopped prompt never returned", "15 seconds")
    yield* idle(ctx.chat.id)
    expect(yield* ctx.llm.calls).toBe(0)

    yield* ctx.llm.text("answered")
    yield* ctx.prompt.prompt(text(ctx.chat.id, "run this"))
    expect(yield* ctx.llm.calls).toBe(1)
  }),
)

for (const [name, begin] of [
  ["a /compact", (ctx: Effect.Success<ReturnType<typeof setup>>) => Effect.gen(function* () {
    yield* (yield* SessionCompaction.Service).create({ sessionID: ctx.chat.id, agent: "build", model: ref, auto: false })
    return ctx.prompt.loop({ sessionID: ctx.chat.id }).pipe(Effect.asVoid)
  })],
  ["a note a person asks an answer for", (ctx: Effect.Success<ReturnType<typeof setup>>) => Effect.gen(function* () {
    const note = text(ctx.chat.id, "a waiting note", { noReply: true })
    yield* ctx.prompt.prompt(note)
    return ctx.prompt.sendNow(ctx.chat.id, note.messageID).pipe(Effect.asVoid, Effect.orDie)
  })],
  ["an approved action's outcome", (ctx: Effect.Success<ReturnType<typeof setup>>) => Effect.succeed(
    ctx.prompt.settleApprovedAction({
      sessionID: ctx.chat.id, actionID: "qac_FixtureRun01", messageID: MessageID.ascending(),
      outcome: { kind: "exited", exitCode: 0, output: "done" },
    }).pipe(Effect.tap((result) => Effect.sync(() => expect(result.kind).toBe("stored"))), Effect.asVoid),
  )],
] as const)
  it.instance(`Stop just before the run of ${name} begins ends it without a model call`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = ctx.chat.id
      yield* ctx.llm.text("the first answer")
      yield* ctx.prompt.prompt(text(sessionID, "the work"))
      const [reached, go, over] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>()])
      const run = yield* (yield* begin(ctx)).pipe(
        Effect.provideService(BeforeRun, Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)))),
        Effect.provideService(AfterRun, Deferred.succeed(over, undefined).pipe(Effect.asVoid)),
        Effect.forkScoped,
      )
      yield* awaitWithTimeout(Deferred.await(reached), "the run was never about to begin", "15 seconds")
      for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
      yield* awaitWithTimeout(ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true }), "Stop never returned", "15 seconds")
      yield* Deferred.succeed(go, undefined)
      yield* awaitWithTimeout(Fiber.join(run), "the stopped run never returned", "15 seconds")
      // A send-now and an outcome return before their run is over. The next prompt would join one that still goes.
      yield* awaitWithTimeout(Deferred.await(over), "the stopped run was never over", "15 seconds")
      expect(yield* ctx.llm.calls).toBe(1)

      const next = text(sessionID, "do this instead")
      const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the next prompt never returned", "15 seconds")
      expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
      expect(answerTexts([answer])).toEqual(["the next answer"])
      expect(yield* ctx.llm.calls).toBe(2)
    }),
    { git: true },
    60_000,
  )

// Before the run is asked for: a /compact still stores its request, and a send-now still reads the history.
for (const what of ["a /compact is stored", "a send-now reads the history"] as const)
  it.instance(`Stop while ${what} keeps it from calling the model`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = ctx.chat.id
      const compaction = yield* SessionCompaction.Service
      yield* ctx.llm.text("the first answer")
      yield* ctx.prompt.prompt(text(sessionID, "the work"))
      const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
      const hold = Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)))
      const note = text(sessionID, "a waiting note", { noReply: true })
      if (what === "a send-now reads the history") {
        yield* ctx.prompt.prompt(note)
        const original = MessageV2.filterCompactedEffect
        yield* Effect.acquireRelease(
          Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect").mockImplementationOnce((id) => hold.pipe(Effect.andThen(original(id))))),
          (spy) => Effect.sync(() => spy.mockRestore()),
        )
      }
      yield* idle(sessionID)
      const atRest = OwnerQuiescence.status().active
      const run = yield* (what === "a /compact is stored"
        ? ctx.prompt.compact(sessionID, () => hold.pipe(
            Effect.andThen(compaction.create({ sessionID, agent: "build", model: ref, auto: false }))))
        : ctx.prompt.sendNow(sessionID, note.messageID).pipe(Effect.asVoid)
      ).pipe(Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(reached), "it never came that far", "15 seconds")
      // Without it, ESC in the terminal sends no Stop.
      if (what === "a /compact is stored")
        expect((yield* (yield* SessionStatus.Service).get(sessionID)).type).toBe("busy")
      for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
      yield* awaitWithTimeout(ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true }), "Stop never returned", "15 seconds")
      yield* Deferred.succeed(go, undefined)
      yield* awaitWithTimeout(Fiber.join(run), "the stopped call never returned", "15 seconds")
      // A send-now returns before its run is over. The next prompt would join one that still goes, and share its answer.
      yield* pollWithTimeout(
        Effect.sync(() => OwnerQuiescence.status().active <= atRest || undefined), "the stopped run was never over", "15 seconds")
      yield* idle(sessionID)
      expect(yield* ctx.llm.calls).toBe(1)

      const next = text(sessionID, "do this instead")
      const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the next prompt never returned", "15 seconds")
      expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
      expect(answerTexts([answer])).toEqual(["the next answer"])
      expect(yield* ctx.llm.calls).toBe(2)
      // The /compact stays in the chat and says that it was canceled.
      if (what === "a /compact is stored") expect((yield* cancelMarks(ctx, sessionID)).compaction).toBe(true)
    }),
    { git: true },
    60_000,
  )

it.instance("a /compact that was stopped while it was stored marks its own request, not one stored behind it", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const create = (yield* SessionCompaction.Service).create({ sessionID, agent: "build", model: ref, auto: false })
    yield* ctx.llm.text("the first answer")
    yield* ctx.prompt.prompt(text(sessionID, "the work"))
    const [asked, store, stored, go] = yield* Effect.all([
      Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(),
    ])
    const first = yield* ctx.prompt.compact(sessionID, () => Deferred.succeed(asked, undefined).pipe(
      Effect.andThen(Deferred.await(store)), Effect.andThen(create),
      Effect.tap(() => Deferred.succeed(stored, undefined).pipe(Effect.andThen(Deferred.await(go)))),
    )).pipe(Effect.forkScoped)
    yield* awaitWithTimeout(Deferred.await(asked), "the /compact never began", "15 seconds")
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* Deferred.succeed(store, undefined)
    yield* awaitWithTimeout(Deferred.await(stored), "the /compact was never stored", "15 seconds")
    const [ready, run] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
    yield* ctx.llm.text("the summary")
    const second = yield* ctx.prompt.compact(sessionID, () => create).pipe(
      Effect.provideService(BeforeRun, Deferred.succeed(ready, undefined).pipe(Effect.andThen(Deferred.await(run)))),
      Effect.forkScoped,
    )
    yield* awaitWithTimeout(Deferred.await(ready), "the second /compact never came to its run", "15 seconds")
    yield* Deferred.succeed(go, undefined)
    yield* awaitWithTimeout(Fiber.join(first), "the stopped /compact never returned", "15 seconds")
    yield* Deferred.succeed(run, undefined)
    yield* awaitWithTimeout(Fiber.join(second), "the second /compact never returned", "15 seconds")

    const requests = (yield* ctx.sessions.messages({ sessionID })).filter(({ parts }) => parts.some((part) => part.type === "compaction"))
    expect(requests.map(({ parts }) =>
      parts.some((part) => part.type === "text" && part.metadata?.compaction_canceled !== undefined))).toEqual([true, false])
    expect(yield* ctx.llm.calls).toBe(2)
  }),
  { git: true },
  60_000,
)

it.instance("Stop just before a shell command begins keeps it from running, and ends nothing else in a paused session", () =>
  Effect.gen(function* () {
    const ctx = yield* pausedWithThreeCalls()
    const sessionID = ctx.chat.id
    const marker = path.join(ctx.directory, "marker")
    const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
    const shell = yield* ctx.prompt.shell({ sessionID, agent: "build", model: ref, command: `echo ran > '${marker}'` }).pipe(
      Effect.provideService(BeforeRun, Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)))),
      Effect.forkScoped,
    )
    yield* awaitWithTimeout(Deferred.await(reached), "the command was never about to begin", "15 seconds")
    yield* awaitWithTimeout(ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true }), "Stop never returned", "15 seconds")
    yield* Deferred.succeed(go, undefined)
    const { parts } = yield* awaitWithTimeout(Fiber.join(shell), "the stopped command never returned", "15 seconds")

    // As one that is stopped right after it began: it stays in the chat and says so.
    expect(parts.map((part) => part.type === "tool" && part.state.status === "completed" && part.state.output.trim()))
      .toEqual(["<metadata>\nUser aborted the command\n</metadata>"])
    expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
    expect(toolParts(yield* ctx.sessions.messages({ sessionID })).filter(SessionPause.isDeferred)).toHaveLength(3)
  }),
  { git: true },
  60_000,
)

it.instance("a prompt that joins the run a Stop ended before it began is answered", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const [ready, go, ending, end] = yield* Effect.all([
      Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(),
    ])
    let armed = false
    let joined = () => false
    const make = Runner.make
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(Runner, "make").mockImplementation((scope, options) => {
        const runner = make(scope, options)
        joined = () => runner.state._tag === "Running" && runner.state.run.again.length > 0
        return runner
      })),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const stopped = yield* ctx.prompt.prompt(text(sessionID, "never run")).pipe(
      Effect.provideService(BeforeRun, Deferred.succeed(ready, undefined).pipe(Effect.andThen(Deferred.await(go)))),
      // The stopped run's only read: the message it answers its caller with.
      Effect.provideService(BeforeFindMessage, Effect.suspend(() => {
        if (!armed) return Effect.void
        armed = false
        return Deferred.succeed(ending, undefined).pipe(Effect.andThen(Deferred.await(end)))
      })),
      Effect.forkScoped,
    )
    yield* awaitWithTimeout(Deferred.await(ready), "the first prompt never reached its run", "15 seconds")
    yield* ctx.prompt.cancel(sessionID)
    armed = true
    yield* Deferred.succeed(go, undefined)
    yield* awaitWithTimeout(Deferred.await(ending), "the stopped run never began", "15 seconds")

    yield* ctx.llm.text("answered")
    const input = text(sessionID, "run this")
    const next = yield* ctx.prompt.prompt(input).pipe(Effect.forkScoped)
    yield* pollWithTimeout(Effect.sync(() => joined() || undefined), "the next prompt never joined the stopped run", "15 seconds")
    yield* Deferred.succeed(end, undefined)

    const answer = yield* awaitWithTimeout(Fiber.join(next), "the next prompt never returned", "15 seconds")
    expect(answer.info).toMatchObject({ role: "assistant", parentID: input.messageID })
    yield* awaitWithTimeout(Fiber.join(stopped), "the stopped prompt never returned", "15 seconds")
    expect(yield* ctx.llm.calls).toBe(1)
    yield* idle(sessionID)
  }),
)

it.instance("a Stop before the runs of two prompts ends both, though one joins the other", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const go = yield* Deferred.make<void>()
    const turns = yield* Effect.forEach(["first", "second"], (body) =>
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>()
        const turn = yield* ctx.prompt.prompt(text(sessionID, body)).pipe(
          Effect.provideService(BeforeRun, Deferred.succeed(ready, undefined).pipe(Effect.andThen(Deferred.await(go)))),
          Effect.forkScoped,
        )
        yield* awaitWithTimeout(Deferred.await(ready), `the ${body} prompt never reached its run`, "15 seconds")
        return turn
      }))
    yield* ctx.prompt.cancel(sessionID)
    yield* Deferred.succeed(go, undefined)
    for (const turn of turns) yield* awaitWithTimeout(Fiber.join(turn), "a stopped prompt never returned", "15 seconds")
    yield* idle(sessionID)
    expect(yield* ctx.llm.calls).toBe(0)
  }),
)

fileBacked.instance("a prompt stopped before its run does not wait for SQLite's writer", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const writer = yield* newSqlite(yield* databaseFile)
    const ready = yield* Deferred.make<void>()
    const go = yield* Deferred.make<void>()
    const turn = yield* ctx.prompt.prompt(text(ctx.chat.id, "never run")).pipe(
      Effect.provideService(BeforeRun, Deferred.succeed(ready, undefined).pipe(Effect.andThen(Deferred.await(go)))),
      Effect.forkScoped,
    )
    yield* awaitWithTimeout(Deferred.await(ready), "the prompt never reached its run", "15 seconds")
    yield* ctx.prompt.cancel(ctx.chat.id)
    writer.run("BEGIN IMMEDIATE")
    yield* Deferred.succeed(go, undefined)
    yield* awaitWithTimeout(Fiber.join(turn), "the stopped prompt waited for the writer", "15 seconds")
    expect(writer.inTransaction).toBe(true)
    writer.run("ROLLBACK")
    yield* idle(ctx.chat.id)
    expect(yield* ctx.llm.calls).toBe(0)
  }),
)

it.instance("a prompt that lifted a pause and then cannot run leaves the session idle", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const statuses = yield* SessionStatus.Service
    yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
    let before: string | undefined
    const result = yield* ctx.prompt.prompt(text(sessionID, "go on", { unpause: true })).pipe(
      Effect.provideService(BeforeRun, Effect.gen(function* () {
        before = (yield* statuses.get(sessionID)).type
        yield* moveHome(sessionID)
      }).pipe(Effect.provideService(Database.Service, yield* Database.Service))),
      Effect.result,
    )
    expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "ExecutionHomeChangedAfterAdmission" } })
    expect(before).toBe("busy")
    expect((yield* statuses.get(sessionID)).type).toBe("idle")
    expect(yield* ctx.llm.calls).toBe(0)
  }),
)

it.instance("a Stop just before a prompt shows its pause release as busy leaves the session idle", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const statuses = yield* SessionStatus.Service
    yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
    const reached = yield* Deferred.make<void>()
    const go = yield* Deferred.make<void>()
    const set = statuses.set
    let held = false
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(statuses, "set").mockImplementation((id, status) => {
        if (held || status.type !== "busy") return set(id, status)
        held = true
        return Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)), Effect.andThen(set(id, status)))
      })),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const turn = yield* ctx.prompt.prompt(text(sessionID, "go on", { unpause: true })).pipe(Effect.forkScoped)
    // Added after the fork, so a failed check lets the held prompt end before the scope waits for it.
    yield* Effect.addFinalizer(() => Deferred.succeed(go, undefined))
    yield* awaitWithTimeout(Deferred.await(reached), "the prompt never showed as busy", "15 seconds")
    yield* ctx.prompt.cancel(sessionID)
    yield* Deferred.succeed(go, undefined)
    yield* awaitWithTimeout(Fiber.join(turn), "the stopped prompt never returned", "15 seconds")
    expect((yield* statuses.get(sessionID)).type).toBe("idle")
    expect(yield* ctx.llm.calls).toBe(0)
  }),
)

it.instance("a prompt that ends without a run leaves the session busy while another one still releases a pause", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const statuses = yield* SessionStatus.Service
    const [ready, fail, releasing, go] = yield* Effect.all([
      Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(),
    ])
    yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
    const first = yield* ctx.prompt.prompt(text(sessionID, "first", { unpause: true })).pipe(
      Effect.provideService(BeforeRun, Deferred.succeed(ready, undefined).pipe(
        Effect.andThen(Deferred.await(fail)),
        Effect.andThen(Effect.die(new Error("no run"))),
      )),
      Effect.forkScoped,
    )
    yield* Effect.addFinalizer(() => Deferred.succeed(fail, undefined))
    yield* awaitWithTimeout(Deferred.await(ready), "the first prompt never reached its run", "15 seconds")
    yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
    yield* ctx.llm.text("answered")
    const second = yield* ctx.prompt.prompt(text(sessionID, "second", { unpause: true })).pipe(
      Effect.provideService(ChatMessageFixture, (parts) =>
        isUnpauseNotice(parts)
          ? Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Deferred.await(go)))
          : Effect.void,
      ),
      Effect.forkScoped,
    )
    yield* Effect.addFinalizer(() => Deferred.succeed(go, undefined))
    yield* awaitWithTimeout(Deferred.await(releasing), "the second prompt never released the pause", "15 seconds")
    yield* Deferred.succeed(fail, undefined)
    expect(Exit.isFailure(yield* awaitWithTimeout(Fiber.await(first), "the first prompt never failed", "15 seconds"))).toBe(true)
    expect((yield* statuses.get(sessionID)).type).toBe("busy")
    yield* Deferred.succeed(go, undefined)
    yield* awaitWithTimeout(Fiber.join(second), "the second prompt never returned", "15 seconds")
    yield* idle(sessionID)
    expect(yield* ctx.llm.calls).toBe(1)
  }),
)

for (const lift of ["prompt", "unpause"] as const) {
  it.instance(`a Stop while a pause is lifted by ${lift === "prompt" ? "a prompt" : "an unpause"} ends the turn that pause had cut`, () =>
    Effect.gen(function* () {
      const ctx = yield* refusedAfterTool(() => Effect.void)
      const { sessionID } = ctx
      const compaction = yield* SessionCompaction.Service
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
      const releasing = yield* Deferred.make<void>()
      const go = yield* Deferred.make<void>()
      const work: Effect.Effect<unknown, unknown> = lift === "prompt"
        ? ctx.prompt.prompt(text(sessionID, "go on", { unpause: true }))
        : ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
      const calls = yield* ctx.llm.calls
      const lifting = yield* work.pipe(
        Effect.provideService(ChatMessageFixture, (parts) =>
          isUnpauseNotice(parts)
            ? Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Deferred.await(go)))
            : Effect.void,
        ),
        Effect.forkScoped,
      )
      yield* Effect.addFinalizer(() => Deferred.succeed(go, undefined))
      yield* awaitWithTimeout(Deferred.await(releasing), "the pause was never released", "15 seconds")
      yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
      const stored = yield* ctx.sessions.messages({ sessionID })
      expect(assistants(stored).map(({ info }) => info.role === "assistant" && [info.finish, info.ended])).toEqual([
        ["tool-calls", "cancel"],
        // The prompt that lifted the pause was stopped before its first step.
        ...(lift === "prompt" ? [[undefined, "cancel"]] : []),
      ])
      const due = stored.find((msg) => msg.parts.some((part) => part.type === "compaction"))
      expect(due?.parts.some((part) => part.type === "text" && part.metadata?.compaction_canceled !== undefined)).toBe(true)
      yield* Deferred.succeed(go, undefined)
      yield* awaitWithTimeout(Fiber.join(lifting), "the stopped call never returned", "15 seconds")
      yield* idle(sessionID)
      expect(yield* ctx.llm.calls).toBe(calls)
    }),
    { git: true },
    60_000,
  )
}

// A Stop around a stored subtask command, while a pause is lifted. The next prompt is answered once, and what the Stop ended
// does not go on.
const subtaskCommand = (sessionID: SessionID) => ({
  sessionID, messageID: MessageID.ascending(), agent: "build", model: ref,
  parts: [{ type: "subtask" as const, agent: "general", description: "inspect", command: "inspect", prompt: "look into it", model: ref }],
})
const commandSteps = (messages: SessionV1.WithParts[]) =>
  assistants(messages).filter(({ parts }) => parts.some((part) => part.type === "tool" && part.tool === "task"))

/** Stops the session after `lift` released its pause and before its run begins. */
const stopWhileLifted = Effect.fn("test.stopWhileLifted")(function* (sessionID: SessionID, how: Partial<typeof stopBeside> = {}) {
  const prompt = yield* SessionPrompt.Service
  const releasing = yield* Deferred.make<void>()
  const go = yield* Deferred.make<void>()
  const lifting = yield* prompt.unpause({ sessionID, source: { kind: "tui" } }).pipe(
    Effect.provideService(ChatMessageFixture, (parts) =>
      isUnpauseNotice(parts) ? Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Deferred.await(go))) : Effect.void,
    ),
    Effect.forkScoped,
  )
  yield* Effect.addFinalizer(() => Deferred.succeed(go, undefined))
  yield* awaitWithTimeout(Deferred.await(releasing), "the pause was never released", "15 seconds")
  yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true, ...how })
  yield* Deferred.succeed(go, undefined)
  yield* awaitWithTimeout(Fiber.join(lifting), "the stopped unpause never returned", "15 seconds")
  yield* idle(sessionID)
})

/** The requests that hold the person's next prompt. */
const askedNext = (inputs: Record<string, unknown>[]) => inputs.filter((input) => JSON.stringify(input).includes("do this instead"))

it.instance("a Stop during a command that runs before the prompt a lifted park brings back leaves the next prompt its own answer", () =>
  Effect.gen(function* () {
    const ctx = yield* setup({ queued_prompts: "next_step" })
    const sessionID = ctx.chat.id
    yield* ctx.llm.push(httpError(429, refusalBody))
    yield* ctx.prompt.prompt(text(sessionID, "the parked work"))
    const command = subtaskCommand(sessionID)
    yield* ctx.prompt.prompt(command)
    yield* ctx.llm.push(reply().hang())
    const parked = yield* ctx.llm.calls
    yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
    yield* ctx.llm.wait(parked + 1)
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* idle(sessionID)

    const calls = yield* ctx.llm.calls
    for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
    const answer = yield* awaitWithTimeout(ctx.prompt.prompt(text(sessionID, "do this instead")), "the next prompt never returned", "15 seconds")
    expect(answerTexts([answer])).toEqual(["the next answer"])
    expect(yield* ctx.llm.calls).toBe(calls + 1)
    expect(commandSteps(yield* ctx.sessions.messages({ sessionID })).map(({ info }) =>
      info.role === "assistant" && [info.parentID, info.finish, info.ended])).toEqual([[command.messageID, "tool-calls", "cancel"]])
  }),
  { git: true },
  60_000,
)

it.instance("a Stop before the run of a lifted pause ends the turn at a finished command, whose result the next prompt still reads", () =>
  Effect.gen(function* () {
    const ctx = yield* setup({ queued_prompts: "next_step" })
    const sessionID = ctx.chat.id
    const gate = yield* Deferred.make<void>()
    yield* Effect.addFinalizer(() => Deferred.succeed(gate, undefined))
    yield* ctx.llm.push(reply().wait(Effect.runPromise(Deferred.await(gate))).text("the command's result").stop())
    const command = subtaskCommand(sessionID)
    const turn = yield* ctx.prompt.prompt(command).pipe(Effect.forkChild)
    yield* ctx.llm.wait(1)
    yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
    yield* Deferred.succeed(gate, undefined)
    yield* awaitWithTimeout(Fiber.await(turn), "the paused turn never returned", "15 seconds")
    expect((yield* ctx.pauses.get(sessionID))?.state).toBe("paused")
    const calls = yield* ctx.llm.calls
    yield* stopWhileLifted(sessionID)
    expect(yield* ctx.llm.calls).toBe(calls)
    const [step] = commandSteps(yield* ctx.sessions.messages({ sessionID }))
    expect(step?.info.role === "assistant" && [step.info.parentID, step.info.finish, step.info.ended]).toEqual([command.messageID, "tool-calls", "cancel"])
    expect(step?.parts.find((part) => part.type === "tool")).toMatchObject({ state: { status: "completed" } })

    for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
    const answer = yield* awaitWithTimeout(ctx.prompt.prompt(text(sessionID, "do this instead")), "the next prompt never returned", "15 seconds")
    expect(answerTexts([answer])).toEqual(["the next answer"])
    expect(yield* ctx.llm.calls).toBe(calls + 1)
    const [asked] = askedNext(yield* ctx.llm.inputs)
    expect(JSON.stringify(asked)).toContain("the command's result")
    expect(commandSteps(yield* ctx.sessions.messages({ sessionID }))).toHaveLength(1)
  }),
  { git: true },
  60_000,
)

// A command that had not started when the Stop came waits like a queued prompt: the next run runs it, once.
it.instance("a Stop before the run of a lifted park with a command waiting ends the cut turn, and the next prompt is answered once", () =>
  Effect.gen(function* () {
    const ctx = yield* refusedAfterTool(() => Effect.void)
    const { sessionID } = ctx
    const command = subtaskCommand(sessionID)
    yield* ctx.prompt.prompt(command)
    const calls = yield* ctx.llm.calls
    yield* stopWhileLifted(sessionID)
    expect(yield* ctx.llm.calls).toBe(calls)
    const stopped = yield* ctx.sessions.messages({ sessionID })
    expect(assistants(stopped).map(({ info }) => info.role === "assistant" && [info.finish, info.ended])).toEqual([["tool-calls", "cancel"]])

    for (const words of ["the command's result", "the next answer", "unexpected"]) yield* ctx.llm.text(words)
    const answer = yield* awaitWithTimeout(ctx.prompt.prompt(text(sessionID, "do this instead")), "the next prompt never returned", "15 seconds")
    expect(answerTexts([answer])).toEqual(["the next answer"])
    expect(askedNext(yield* ctx.llm.inputs)).toHaveLength(1)
    expect(yield* ctx.llm.calls).toBe(calls + 2)
    const steps = assistants(yield* ctx.sessions.messages({ sessionID }))
    expect(commandSteps(steps).map(({ info }) => info.role === "assistant" && info.parentID)).toEqual([command.messageID])
    expect(steps).toHaveLength(3)
  }),
  { git: true },
  60_000,
)

for (const step of ["kept", "dropped"] as const) {
  it.instance(`the prompt after a Stop is answered though the Stop ended the release of a park that ${step} its step`, () =>
    Effect.gen(function* () {
      const ctx = step === "kept"
        ? yield* refusedAfterTool(() => Effect.void)
        : yield* Effect.gen(function* () {
            const ctx = yield* setup({ queued_prompts: "next_step" })
            yield* ctx.llm.push(httpError(429, refusalBody))
            yield* ctx.prompt.prompt(text(ctx.chat.id, "send it"))
            return { ...ctx, sessionID: ctx.chat.id }
          })
      const { sessionID } = ctx
      expect((yield* ctx.pauses.get(sessionID))?.error?.retryMessageID).toBeDefined()
      const releasing = yield* Deferred.make<void>()
      const go = yield* Deferred.make<void>()
      const lifting = yield* ctx.prompt.prompt(text(sessionID, "go on", { unpause: true })).pipe(
        Effect.provideService(ChatMessageFixture, (parts) =>
          isUnpauseNotice(parts)
            ? Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Deferred.await(go)))
            : Effect.void,
        ),
        Effect.forkScoped,
      )
      yield* Effect.addFinalizer(() => Deferred.succeed(go, undefined))
      yield* awaitWithTimeout(Deferred.await(releasing), "the pause was never released", "15 seconds")
      yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
      yield* Deferred.succeed(go, undefined)
      yield* awaitWithTimeout(Fiber.join(lifting), "the stopped prompt never returned", "15 seconds")
      yield* idle(sessionID)

      const calls = yield* ctx.llm.calls
      for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
      const next = text(sessionID, "do this instead")
      const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the next prompt never returned", "15 seconds")
      expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
      expect(answerTexts([answer])).toEqual(["the next answer"])
      expect(yield* ctx.llm.calls).toBe(calls + 1)
    }),
    { git: true },
    60_000,
  )
}

/** What a cancel marked in a session with one step and one compaction that was due. */
const cancelMarks = (ctx: { sessions: Session.Interface }, sessionID: SessionID) =>
  ctx.sessions.messages({ sessionID }).pipe(Effect.map((messages) => ({
    ended: assistants(messages).map(({ info }) => info.role === "assistant" && info.ended),
    compaction: messages.some((msg) => msg.parts.some(
      (part) => part.type === "text" && part.metadata?.compaction_canceled !== undefined)),
  })))

fileBacked.instance("a Stop while another process keeps a run from being recorded ends the turn left between two steps", () =>
  Effect.gen(function* () {
    const ctx = yield* refusedAfterTool(() => Effect.void)
    const { sessionID } = ctx
    yield* ctx.pauses.write(sessionID, undefined)
    yield* (yield* SessionCompaction.Service).create({ sessionID, agent: "build", model: ref, auto: true })
    const calls = yield* ctx.llm.calls
    const writer = yield* newSqlite(yield* databaseFile)
    const waiting = yield* Deferred.make<void>()
    const stop = DatabaseTransaction.observeWait(() => {
      Effect.runSync(Deferred.succeed(waiting, undefined))
      return () => {}
    })
    yield* Effect.addFinalizer(() => Effect.sync(stop))
    const marked = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(SessionAbort, "markCanceled")),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    writer.run("BEGIN IMMEDIATE")
    const run = yield* ctx.prompt.loop({ sessionID }).pipe(Effect.forkScoped)
    // Added after the fork, so a failed check frees the writer before the scope waits for the run.
    yield* Effect.addFinalizer(() => Effect.sync(() => {
      if (writer.inTransaction) writer.run("ROLLBACK")
    }))
    yield* awaitWithTimeout(Deferred.await(waiting), "the run never waited for the writer", "15 seconds")
    const cancel = yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped)
    yield* pollWithTimeout(Effect.sync(() => marked.mock.calls.length > 0 || undefined), "the cancel never reached the run")
    writer.run("ROLLBACK")
    yield* awaitWithTimeout(Fiber.join(cancel), "Stop never returned", "15 seconds")
    yield* awaitWithTimeout(Fiber.await(run), "the stopped run never ended", "15 seconds")
    expect(yield* cancelMarks(ctx, sessionID)).toEqual({ ended: ["cancel"], compaction: true })
    expect(yield* ctx.llm.calls).toBe(calls)
  }),
  { git: true },
  60_000,
)

it.instance("a prompt after a Stop with nothing to mark does not wait for a background subagent to end", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const background = yield* BackgroundJob.Service
    const [running, ending, end] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>()])
    yield* background.start({
      type: "task",
      metadata: { parentSessionId: sessionID, background: true },
      run: Deferred.succeed(running, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(ending, undefined).pipe(Effect.andThen(Deferred.await(end)))),
      ),
    })
    yield* awaitWithTimeout(Deferred.await(running), "the background subagent never began", "15 seconds")
    const stop = yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped)
    yield* Effect.gen(function* () {
      yield* awaitWithTimeout(Deferred.await(ending), "Stop never reached the background subagent", "15 seconds")
      yield* ctx.llm.text("the next answer")
      const answer = yield* awaitWithTimeout(
        ctx.prompt.prompt(text(sessionID, "do this instead")), "the next prompt waited for the subagent", "15 seconds")
      expect(answerTexts([answer])).toEqual(["the next answer"])
      expect(stop.pollUnsafe()).toBeUndefined()
    }).pipe(Effect.ensuring(Deferred.succeed(end, undefined)))
    yield* awaitWithTimeout(Fiber.join(stop), "Stop never returned", "15 seconds")
  }),
  { git: true },
  60_000,
)

it.instance("a Stop stores its marks before the background subagents have ended", () =>
  Effect.gen(function* () {
    const ctx = yield* refusedAfterTool(() => Effect.void)
    const { sessionID } = ctx
    const background = yield* BackgroundJob.Service
    const [running, ending, end, releasing, go] = yield* Effect.all([
      Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(),
    ])
    yield* background.start({
      type: "task",
      metadata: { parentSessionId: sessionID, background: true },
      run: Deferred.succeed(running, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(ending, undefined).pipe(Effect.andThen(Deferred.await(end)))),
      ),
    })
    yield* awaitWithTimeout(Deferred.await(running), "the background subagent never began", "15 seconds")
    const lifting = yield* ctx.prompt.prompt(text(sessionID, "go on", { unpause: true })).pipe(
      Effect.provideService(ChatMessageFixture, (parts) =>
        isUnpauseNotice(parts)
          ? Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Deferred.await(go)))
          : Effect.void,
      ),
      Effect.forkScoped,
    )
    yield* awaitWithTimeout(Deferred.await(releasing), "the pause was never released", "15 seconds")
    const stop = yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped)
    yield* Effect.gen(function* () {
      yield* awaitWithTimeout(Deferred.await(ending), "Stop never reached the background subagent", "15 seconds")
      yield* Deferred.succeed(go, undefined)
      yield* awaitWithTimeout(Fiber.join(lifting), "the stopped prompt never returned", "15 seconds")
      const calls = yield* ctx.llm.calls
      for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
      const answer = yield* awaitWithTimeout(
        ctx.prompt.prompt(text(sessionID, "do this instead")), "the next prompt waited for the subagent", "15 seconds")
      expect(answerTexts([answer])).toEqual(["the next answer"])
      // The cut step, and the prompt that lifted the pause and was stopped before its first step.
      expect((yield* cancelMarks(ctx, sessionID)).ended).toEqual(["cancel", "cancel", undefined])
      expect(yield* ctx.llm.calls).toBe(calls + 1)
      expect(stop.pollUnsafe()).toBeUndefined()
    }).pipe(Effect.ensuring(Effect.all([Deferred.succeed(go, undefined), Deferred.succeed(end, undefined)])))
    yield* awaitWithTimeout(Fiber.join(stop), "Stop never returned", "15 seconds")
  }),
  { git: true },
  60_000,
)

it.instance("an abort that does not end the turn leaves a person's Stop to store its marks", () =>
  Effect.gen(function* () {
    const ctx = yield* refusedAfterTool(() => Effect.void)
    const { sessionID } = ctx
    const [reading, read, releasing, go] = yield* Effect.all([
      Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(),
    ])
    const lifting = yield* ctx.prompt.prompt(text(sessionID, "go on", { unpause: true })).pipe(
      Effect.provideService(ChatMessageFixture, (parts) =>
        isUnpauseNotice(parts)
          ? Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Deferred.await(go)))
          : Effect.void,
      ),
      Effect.forkScoped,
    )
    yield* awaitWithTimeout(Deferred.await(releasing), "the pause was never released", "15 seconds")
    const original = MessageV2.filterCompactedEffect
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect").mockImplementationOnce((id) =>
        Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(read)), Effect.andThen(original(id))))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const stop = yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped)
    yield* Effect.gen(function* () {
      yield* awaitWithTimeout(Deferred.await(reading), "Stop never began to store its marks", "15 seconds")
      yield* awaitWithTimeout(ctx.prompt.cancel(sessionID, { requester: "api" }), "the abort never returned", "15 seconds")
      yield* Deferred.succeed(go, undefined)
      yield* awaitWithTimeout(Fiber.join(lifting), "the stopped prompt never returned", "15 seconds")

      // Nor does that abort end the wait for the marks of the Stop.
      const calls = yield* ctx.llm.calls
      yield* ctx.llm.text("the next answer")
      const next = yield* ctx.prompt.prompt(text(sessionID, "do this instead")).pipe(Effect.forkScoped)
      yield* pollWithTimeout(
        Effect.sync(() => Busy.stage(sessionID)?.path.some((node) => node.name === "cancel.wait") || undefined),
        "the next run never waited for the marks",
        "10 seconds",
      )
      expect(yield* ctx.llm.calls).toBe(calls)
      yield* Deferred.succeed(read, undefined)
      yield* awaitWithTimeout(Fiber.join(stop), "Stop never returned", "15 seconds")
      yield* awaitWithTimeout(Fiber.join(next), "the next prompt never returned", "15 seconds")
      // The cut step, and the prompt that lifted the pause and was stopped before its first step.
      expect((yield* cancelMarks(ctx, sessionID)).ended).toEqual(["cancel", "cancel", undefined])
    }).pipe(Effect.ensuring(Effect.all([Deferred.succeed(go, undefined), Deferred.succeed(read, undefined)])))
  }),
  { git: true },
  60_000,
)

it.instance("a Stop right after a step failed by itself leaves that step its own error and no mark", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const hold = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>(), unpaused: true as const }
    const release = Effect.suspend(() => {
      settleHold.current = undefined
      return Deferred.succeed(hold.release, undefined)
    })
    settleHold.current = hold
    yield* ctx.llm.error(400, { error: { type: "invalid_request_error", message: "invalid request" } })
    const turn = yield* ctx.prompt.prompt(text(sessionID, "work that fails")).pipe(Effect.forkScoped)
    yield* Effect.gen(function* () {
      yield* awaitWithTimeout(Deferred.await(hold.reached), "the failed run never waited for its snapshots", "15 seconds")
      const stop = yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped)
      yield* release
      yield* awaitWithTimeout(Fiber.join(stop), "the Stop never returned", "15 seconds")
    }).pipe(Effect.ensuring(release))
    yield* awaitWithTimeout(Fiber.await(turn), "the failed prompt never returned", "15 seconds")
    const [step] = assistants(yield* ctx.sessions.messages({ sessionID }))
    expect(step?.info).toMatchObject({ role: "assistant", error: { name: "APIError" } })
    expect(step?.info).not.toHaveProperty("ended")
  }),
  { git: true },
  60_000,
)

it.instance("a Stop before a prompt's run stores its marks, though the run canceled before still saves its snapshots", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const hold = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>(), unpaused: true as const }
    const [ready, go, reading, read] = yield* Effect.all([
      Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(),
    ])
    yield* ctx.llm.hang
    const first = yield* ctx.prompt.prompt(text(sessionID, "canceled work")).pipe(Effect.forkScoped)
    yield* ctx.llm.wait(1)
    settleHold.current = hold
    const abort = yield* ctx.prompt.cancel(sessionID, { requester: "api" }).pipe(Effect.forkScoped)
    const released = Effect.suspend(() => {
      settleHold.current = undefined
      return Effect.all([hold.release, go, read].map((gate) => Deferred.succeed(gate, undefined)))
    })
    yield* Effect.gen(function* () {
      yield* awaitWithTimeout(Deferred.await(hold.reached), "the canceled run never waited for its snapshots", "15 seconds")
      yield* (yield* SessionCompaction.Service).create({ sessionID, agent: "build", model: ref, auto: true })
      const second = yield* ctx.prompt.prompt(text(sessionID, "stopped before its run")).pipe(
        Effect.provideService(BeforeRun, Deferred.succeed(ready, undefined).pipe(Effect.andThen(Deferred.await(go)))),
        Effect.forkScoped,
      )
      yield* awaitWithTimeout(Deferred.await(ready), "the second prompt never reached its run", "15 seconds")
      const original = MessageV2.filterCompactedEffect
      yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect").mockImplementationOnce((id) =>
          Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(read)), Effect.andThen(original(id))))),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )
      const stop = yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(reading), "Stop never began to store its marks", "10 seconds")

      const calls = yield* ctx.llm.calls
      yield* ctx.llm.text("the next answer")
      const next = yield* ctx.prompt.prompt(text(sessionID, "do this instead")).pipe(Effect.forkScoped)
      yield* pollWithTimeout(
        Effect.sync(() => Busy.stage(sessionID)?.path.some((node) => node.name === "cancel.wait") || undefined),
        "the next run never waited for the marks",
        "10 seconds",
      )
      expect(yield* ctx.llm.calls).toBe(calls)
      yield* Deferred.succeed(read, undefined)
      yield* awaitWithTimeout(Fiber.join(stop), "Stop never returned", "15 seconds")
      expect((yield* cancelMarks(ctx, sessionID)).compaction).toBe(true)
      const answer = yield* awaitWithTimeout(Fiber.join(next), "the next prompt never returned", "15 seconds")
      expect(answerTexts([answer])).toEqual(["the next answer"])
      yield* released
      yield* awaitWithTimeout(
        Effect.all([Fiber.join(abort), Fiber.await(first), Fiber.await(second)]), "the canceled work never ended", "15 seconds")
    }).pipe(Effect.ensuring(released))
  }),
  { git: true },
  60_000,
)

fileBacked.instance("a prompt waits for the marks of a run nobody sent, though the run canceled before still saves its snapshots", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const hold = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>(), unpaused: true as const }
    const [waiting, reading, read] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>()])
    yield* ctx.prompt.prompt({ ...text(sessionID, "canceled work"), noReply: true })
    yield* ctx.llm.hang
    const first = yield* ctx.prompt.loop({ sessionID }).pipe(Effect.forkScoped)
    yield* ctx.llm.wait(1)
    settleHold.current = hold
    const abort = yield* ctx.prompt.cancel(sessionID, { requester: "api" }).pipe(Effect.forkScoped)
    const writer = yield* newSqlite(yield* databaseFile)
    const released = Effect.suspend(() => {
      settleHold.current = undefined
      if (writer.inTransaction) writer.run("ROLLBACK")
      return Effect.all([hold.release, read].map((gate) => Deferred.succeed(gate, undefined)))
    })
    yield* Effect.gen(function* () {
      yield* awaitWithTimeout(Deferred.await(hold.reached), "the canceled run never waited for its snapshots", "15 seconds")
      yield* (yield* SessionCompaction.Service).create({ sessionID, agent: "build", model: ref, auto: true })
      const stop = DatabaseTransaction.observeWait(() => {
        Effect.runSync(Deferred.succeed(waiting, undefined))
        return () => {}
      })
      yield* Effect.addFinalizer(() => Effect.sync(stop))
      writer.run("BEGIN IMMEDIATE")
      const second = yield* ctx.prompt.loop({ sessionID }).pipe(Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(waiting), "the second run never waited for the writer", "15 seconds")
      const original = MessageV2.filterCompactedEffect
      yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect").mockImplementationOnce((id) =>
          Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(read)), Effect.andThen(original(id))))),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )
      const stopping = yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(reading), "the second run never began to store the marks", "10 seconds")
      writer.run("ROLLBACK")

      yield* ctx.llm.text("the next answer")
      const next = yield* ctx.prompt.prompt(text(sessionID, "do this instead")).pipe(Effect.forkScoped)
      yield* pollWithTimeout(
        Effect.sync(() => Busy.stage(sessionID)?.path.some((node) => node.name === "cancel.wait") || undefined),
        "the next run never waited for the marks",
        "10 seconds",
      )
      yield* Deferred.succeed(read, undefined)
      const answer = yield* awaitWithTimeout(Fiber.join(next), "the next prompt never returned", "15 seconds")
      expect(answerTexts([answer])).toEqual(["the next answer"])
      expect((yield* cancelMarks(ctx, sessionID)).compaction).toBe(true)
      yield* released
      yield* awaitWithTimeout(
        Effect.all([Fiber.join(abort), Fiber.join(stopping), Fiber.await(first), Fiber.await(second)]),
        "the canceled work never ended",
        "15 seconds",
      )
    }).pipe(Effect.ensuring(released))
  }),
  { git: true },
  60_000,
)

fileBacked.instance("a Stop before a prompt's run is recorded waits a minute at most for a writer that never comes free", () =>
  Effect.gen(function* () {
    const ctx = yield* refusedAfterTool(() => Effect.void)
    const { sessionID } = ctx
    yield* ctx.pauses.write(sessionID, undefined)
    const { writer, now, shifted } = yield* otherWriter()
    const waiting = yield* Deferred.make<void>()
    const turn = yield* ctx.prompt.prompt(text(sessionID, "go on")).pipe(
      Effect.provideService(BeforeRun, Effect.sync(() => {
        writer.run("BEGIN IMMEDIATE")
        const stop = DatabaseTransaction.observeWait(() => {
          stop()
          Effect.runSync(Deferred.succeed(waiting, undefined))
          return () => {}
        })
      })),
      Effect.provideService(Clock.Clock, shifted),
      Effect.forkScoped,
    )
    yield* Effect.addFinalizer(() => Effect.sync(() => {
      if (writer.inTransaction) writer.run("ROLLBACK")
    }))
    yield* awaitWithTimeout(Deferred.await(waiting), "the run never waited for the writer", "15 seconds")
    const stopped = now()
    yield* awaitWithTimeout(
      ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.provideService(Clock.Clock, shifted)),
      "Stop waited for the writer",
      "30 seconds",
    )
    expect(writer.inTransaction).toBe(true)
    expect(now() - stopped).toBeGreaterThanOrEqual(60_000)
    expect(now() - stopped).toBeLessThan(75_000)
    writer.run("ROLLBACK")
    yield* awaitWithTimeout(Fiber.await(turn), "the stopped prompt never returned", "15 seconds")
    yield* idle(sessionID)
  }),
  { git: true },
  60_000,
)

it.instance("a Stop stores the marks of the step and of the compaction together or not at all", () =>
  Effect.gen(function* () {
    const ctx = yield* refusedAfterTool(() => Effect.void)
    const { sessionID } = ctx
    const { db } = yield* Database.Service
    yield* (yield* SessionCompaction.Service).create({ sessionID, agent: "build", model: ref, auto: true })
    const releasing = yield* Deferred.make<void>()
    const go = yield* Deferred.make<void>()
    const lifting = yield* ctx.prompt.prompt(text(sessionID, "go on", { unpause: true })).pipe(
      Effect.provideService(ChatMessageFixture, (parts) =>
        isUnpauseNotice(parts)
          ? Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Deferred.await(go)))
          : Effect.void,
      ),
      Effect.forkScoped,
    )
    yield* Effect.addFinalizer(() => Deferred.succeed(go, undefined))
    yield* awaitWithTimeout(Deferred.await(releasing), "the pause was never released", "15 seconds")
    // The step is marked first, then the write of the compaction's mark fails.
    yield* db.run(sql.raw(`CREATE TRIGGER refuse_mark BEFORE INSERT ON part WHEN NEW.data LIKE '%compaction_canceled%'
      BEGIN SELECT RAISE(ABORT, 'mark refused'); END`))
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    expect(yield* cancelMarks(ctx, sessionID)).toEqual({ ended: [undefined], compaction: false })
    yield* db.run(sql.raw("DROP TRIGGER refuse_mark"))
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    // The cut step, and the prompt that lifted the pause and was stopped before its first step.
    expect(yield* cancelMarks(ctx, sessionID)).toEqual({ ended: ["cancel", "cancel"], compaction: true })
    yield* Deferred.succeed(go, undefined)
    yield* awaitWithTimeout(Fiber.join(lifting), "the stopped prompt never returned", "15 seconds")
  }),
  { git: true },
  60_000,
)

it.instance("a Stop leaves the copy of a session that moved to another machine unmarked", () =>
  Effect.gen(function* () {
    const ctx = yield* refusedAfterTool(() => Effect.void)
    const { sessionID } = ctx
    yield* (yield* SessionCompaction.Service).create({ sessionID, agent: "build", model: ref, auto: true })
    const releasing = yield* Deferred.make<void>()
    const go = yield* Deferred.make<void>()
    const lifting = yield* ctx.prompt.prompt(text(sessionID, "go on", { unpause: true })).pipe(
      Effect.provideService(ChatMessageFixture, (parts) =>
        isUnpauseNotice(parts)
          ? Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Deferred.await(go)))
          : Effect.void,
      ),
      Effect.forkScoped,
    )
    yield* Effect.addFinalizer(() => Deferred.succeed(go, undefined))
    yield* awaitWithTimeout(Deferred.await(releasing), "the pause was never released", "15 seconds")
    yield* moveHome(sessionID)
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    expect(yield* cancelMarks(ctx, sessionID)).toEqual({ ended: [undefined], compaction: false })
    yield* Deferred.succeed(go, undefined)
    yield* awaitWithTimeout(Fiber.await(lifting), "the stopped prompt never returned", "15 seconds")
  }),
  { git: true },
  60_000,
)

it.instance("a Stop while an unpause releases a park that dropped its step keeps the session from going on", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    yield* ctx.llm.push(httpError(429, refusalBody))
    yield* ctx.prompt.prompt(text(sessionID, "send it"))
    const calls = yield* ctx.llm.calls
    const releasing = yield* Deferred.make<void>()
    const go = yield* Deferred.make<void>()
    let started = false
    const lifting = yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } }).pipe(
      Effect.provideService(ChatMessageFixture, (parts) =>
        isUnpauseNotice(parts)
          ? Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Deferred.await(go)))
          : Effect.void,
      ),
      Effect.provideService(BeforeRun, Effect.sync(() => {
        started = true
      })),
      Effect.forkScoped,
    )
    yield* Effect.addFinalizer(() => Deferred.succeed(go, undefined))
    yield* awaitWithTimeout(Deferred.await(releasing), "the pause was never released", "15 seconds")
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* ctx.llm.text("the next answer")
    yield* Deferred.succeed(go, undefined)
    yield* awaitWithTimeout(Fiber.join(lifting), "the unpause never returned", "15 seconds")

    // The unpause leaves its run to a fiber of its own, which has begun by the time the next prompt is answered. That
    // prompt would join its run, so its answer alone does not show that there was none.
    const next = text(sessionID, "do this instead")
    const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the next prompt never returned", "15 seconds")
    expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
    expect(yield* ctx.llm.calls).toBe(calls + 1)
    yield* idle(sessionID)
    expect(started).toBe(false)
  }),
  { git: true },
  60_000,
)

for (const { when, endsTurn } of [
  { when: "before its run begins", endsTurn: true },
  { when: "before its first step", endsTurn: true },
  { when: "before its first step", endsTurn: false },
]) {
  it.instance(`a prompt ${endsTurn ? "a person stopped" : "an abort cut off"} ${when} ${endsTurn ? "says so, and the next one is answered on its own" : "stays open"}`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = ctx.chat.id
      const reached = yield* Deferred.make<void>()
      const runs = yield* SessionRunState.Service
      const hold = Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never))
      const stopped = text(sessionID, "stop this")
      const asked = yield* ctx.prompt.prompt(stopped).pipe(
        when === "before its run begins"
          ? Effect.provideService(BeforeRun, hold)
          : Effect.provideService(BeforeGet, Effect.flatMap(runs.exactTarget(sessionID), (target) => (target ? hold : Effect.void))),
        Effect.forkScoped,
      )
      yield* awaitWithTimeout(Deferred.await(reached), "the prompt never came that far", "15 seconds")
      yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn })
      if (when === "before its run begins") yield* Fiber.interrupt(asked)
      else yield* awaitWithTimeout(Fiber.await(asked), "the stopped prompt never returned", "15 seconds")
      expect(yield* ctx.llm.calls).toBe(0)
      const answers = Effect.map((yield* Session.Service).messages({ sessionID }), (history) =>
        history.flatMap(({ info, parts }) => (info.role === "assistant" ? [{ info, parts }] : [])))
      const own = yield* answers
      expect(own.map(({ info }) => info)).toMatchObject(endsTurn
        ? [{ parentID: stopped.messageID, ended: "cancel", error: { name: "MessageAbortedError", data: { cause: "cancel", endsTurn: true } } }] : [])

      yield* ctx.llm.text("the next answer")
      const next = text(sessionID, "do this instead")
      const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the next prompt never returned", "15 seconds")
      expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
      expect(yield* ctx.llm.calls).toBe(1)
      expect((yield* answers).length).toBe(own.length + 1)
    }),
    { git: true },
    60_000,
  )
}

for (const stop of ["a Stop that still waits for its snapshots", "an exact abort", "an exact abort that still waits for its snapshots"] as const) {
  it.instance(`the next prompt is answered alone when ${stop} ended an unpaused run before its first model call`, () =>
    Effect.gen(function* () {
      const machineId = "pause-exact-abort-owner"
      const previous = process.env.VIBETERM_MACHINE_ID
      yield* Effect.addFinalizer(() => Effect.sync(() => {
        if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
        else process.env.VIBETERM_MACHINE_ID = previous
      }))
      process.env.VIBETERM_MACHINE_ID = machineId
      let joined = () => false
      const make = Runner.make
      yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(Runner, "make").mockImplementation((scope, options) => {
          const runner = make(scope, options)
          joined = () => runner.state._tag === "Running" && (runner.state.run.again.length > 0 || !!runner.state.run.next)
          return runner
        })),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )
      const ctx = yield* refusedAfterTool(() => Effect.void)
      const { sessionID } = ctx
      const runs = yield* SessionRunState.Service
      const selected = yield* Deferred.make<Runner.ExactTarget>()
      const hold = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>(), unpaused: true as const }
      yield* ctx.prompt.unpause({ sessionID }).pipe(
        Effect.provideService(BeforeGet, Effect.gen(function* () {
          const target = yield* runs.exactTarget(sessionID)
          if (!target || (yield* Deferred.isDone(selected))) return
          yield* Deferred.succeed(selected, target)
          yield* Effect.never
        })),
        Effect.forkScoped,
      )
      const target = yield* awaitWithTimeout(Deferred.await(selected), "the unpaused run never chose its input", "15 seconds")

      const calls = yield* ctx.llm.calls
      for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
      const exact = stop !== "a Stop that still waits for its snapshots"
      const held = stop !== "an exact abort"
      if (held) settleHold.current = hold
      const fence = { machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs: Number.MAX_SAFE_INTEGER } as const
      const stopping = yield* (exact
        ? ctx.prompt.exactAbort(sessionID, target, fence)
        : ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
      ).pipe(Effect.forkScoped)
      yield* Effect.gen(function* () {
        if (exact) expect(yield* Fiber.join(stopping)).toEqual({ kind: "accepted" })
        if (!held) yield* idle(sessionID)
        if (held) yield* awaitWithTimeout(Deferred.await(hold.reached), "the stopped run never waited for its snapshots", "15 seconds")
        const next = text(sessionID, "do this instead")
        const answering = yield* ctx.prompt.prompt(next).pipe(Effect.forkScoped)
        // An exact abort keeps the session busy until its run has ended.
        if (exact && held) {
          yield* pollWithTimeout(Effect.sync(() => joined() || undefined), "the next prompt never joined the aborted run", "15 seconds")
          expect(yield* ctx.llm.calls).toBe(calls)
          yield* Deferred.succeed(hold.release, undefined)
        }
        const answer = yield* awaitWithTimeout(Fiber.join(answering), "the next prompt never returned", "15 seconds")
        expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
        expect(answerTexts([answer])).toEqual(["the next answer"])
        expect(yield* ctx.llm.calls).toBe(calls + 1)
        if (!exact) expect(stopping.pollUnsafe()).toBeUndefined()
      }).pipe(Effect.ensuring(Effect.suspend(() => {
        settleHold.current = undefined
        return Deferred.succeed(hold.release, undefined)
      })))
      yield* awaitWithTimeout(Fiber.join(stopping), "the Stop never returned", "15 seconds")
    }),
    { git: true },
    60_000,
  )
}

// A turn ended by an exact abort in the middle of its step, whose run still waits for its snapshots until `release`. The
// prompts `send` brings in that time wait for a run of their own.
const abortedWhileSaving = Effect.gen(function* () {
  const machineId = "pause-exact-abort-owner"
  const previous = process.env.VIBETERM_MACHINE_ID
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
    else process.env.VIBETERM_MACHINE_ID = previous
  }))
  process.env.VIBETERM_MACHINE_ID = machineId
  let waiting = () => 0
  let busy = () => true
  const make = Runner.make
  yield* Effect.acquireRelease(
    Effect.sync(() => spyOn(Runner, "make").mockImplementation((scope, options) => {
      const runner = make(scope, options)
      // The first one's own check is asked by nobody: its run is the one that waits.
      busy = () => runner.busy
      waiting = () => (runner.state._tag === "Running" && runner.state.run.next ? 1 + runner.state.run.next.again.length : 0)
      return runner
    })),
    (spy) => Effect.sync(() => spy.mockRestore()),
  )
  const ctx = yield* setup()
  const sessionID = ctx.chat.id
  const runs = yield* SessionRunState.Service
  yield* ctx.llm.hang
  const aborted = yield* ctx.prompt.prompt(text(sessionID, "aborted work")).pipe(Effect.forkScoped)
  yield* ctx.llm.wait(1)
  const hold = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>(), unpaused: true as const }
  const release = Effect.suspend(() => {
    settleHold.current = undefined
    return Deferred.succeed(hold.release, undefined)
  })
  settleHold.current = hold
  const target = yield* runs.exactTarget(sessionID)
  if (!target) throw new Error("the running turn has no exact target")
  const fence = { machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs: Number.MAX_SAFE_INTEGER } as const
  expect(yield* ctx.prompt.exactAbort(sessionID, target, fence)).toEqual({ kind: "accepted" })
  yield* awaitWithTimeout(Deferred.await(hold.reached), "the aborted run never waited for its snapshots", "15 seconds")
  const send = Effect.fnUntraced(function* (value: string) {
    const input = text(sessionID, value)
    const before = waiting()
    const fiber = yield* ctx.prompt.prompt(input).pipe(Effect.forkScoped)
    yield* pollWithTimeout(Effect.sync(() => waiting() > before || undefined), `"${value}" never waited for a run`, "15 seconds")
    return { fiber, messageID: input.messageID, returned: awaitWithTimeout(Fiber.join(fiber), `"${value}" never returned`, "15 seconds") }
  })
  // The status can say idle while a run that nobody waits for is about to begin.
  const settled = pollWithTimeout(Effect.sync(() => !busy() || undefined), "the session never stopped running", "15 seconds")
  return { ...ctx, sessionID, aborted, release, send, settled, waiting: () => waiting() }
})
const whileAbortedSaves = <A, E, R>(use: (ctx: Effect.Success<typeof abortedWhileSaving>) => Effect.Effect<A, E, R>) =>
  Effect.flatMap(abortedWhileSaving, (ctx) => use(ctx).pipe(Effect.ensuring(ctx.release)))

for (const other of [false, true]) {
  it.instance(`a prompt unqueued while an aborted run still ends ${other ? "leaves another one its own answer" : "does not start the aborted turn again"}`, () =>
    whileAbortedSaves(Effect.fnUntraced(function* (ctx) {
      for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
      const taken = yield* ctx.send("never mind")
      const kept = other ? yield* ctx.send("do this instead") : undefined
      yield* ctx.prompt.unqueue({ sessionID: ctx.sessionID, messageID: taken.messageID })
      yield* ctx.release
      yield* taken.returned
      if (kept) {
        const answer = yield* kept.returned
        expect(answer.info).toMatchObject({ role: "assistant", parentID: kept.messageID })
        expect(answerTexts([answer])).toEqual(["the next answer"])
      }
      yield* awaitWithTimeout(Fiber.await(ctx.aborted), "the aborted prompt never returned", "15 seconds")
      yield* idle(ctx.sessionID)
      expect(yield* ctx.llm.calls).toBe(other ? 2 : 1)
    })),
    { git: true },
    60_000,
  )
}

it.instance("a note asked for by name and unqueued while an aborted run still ends does not start the aborted turn again", () =>
  whileAbortedSaves(Effect.fnUntraced(function* (ctx) {
    yield* ctx.llm.text("unexpected")
    const note = text(ctx.sessionID, "never mind", { noReply: true })
    yield* ctx.prompt.prompt(note)
    expect(yield* ctx.prompt.sendNow(ctx.sessionID, note.messageID)).toEqual([note.messageID])
    yield* pollWithTimeout(Effect.sync(() => ctx.waiting() > 0 || undefined), "send now never waited for a run", "15 seconds")
    yield* ctx.prompt.unqueue({ sessionID: ctx.sessionID, messageID: note.messageID })
    yield* ctx.release
    yield* awaitWithTimeout(Fiber.await(ctx.aborted), "the aborted prompt never returned", "15 seconds")
    yield* ctx.settled
    expect(yield* ctx.llm.calls).toBe(1)
  })),
  { git: true },
  60_000,
)

for (const other of [false, true]) {
  it.instance(`an unpause for held prompts ${other ? "answers the one that is left when another was unqueued" : "that were all unqueued does not start an aborted turn again"}`, () =>
    whileAbortedSaves(Effect.fnUntraced(function* (ctx) {
      for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
      yield* ctx.prompt.pause({ sessionID: ctx.sessionID, source: { kind: "tui" } })
      const held = [text(ctx.sessionID, "never mind"), ...(other ? [text(ctx.sessionID, "do this instead")] : [])]
      for (const input of held) yield* ctx.prompt.prompt(input)
      expect((yield* ctx.pauses.get(ctx.sessionID))?.held).toHaveLength(held.length)
      yield* ctx.prompt.unpause({ sessionID: ctx.sessionID })
      yield* pollWithTimeout(Effect.sync(() => ctx.waiting() > 0 || undefined), "the unpause never waited for a run", "15 seconds")
      yield* ctx.prompt.unqueue({ sessionID: ctx.sessionID, messageID: held[0].messageID })
      yield* ctx.release
      yield* awaitWithTimeout(Fiber.await(ctx.aborted), "the aborted prompt never returned", "15 seconds")
      yield* ctx.settled
      expect(yield* ctx.llm.calls).toBe(other ? 2 : 1)
      if (other) expect(JSON.stringify((yield* ctx.llm.inputs).at(-1))).not.toContain("never mind")
    })),
    { git: true },
    60_000,
  )
}

for (const meanwhile of [false, true]) {
  it.instance(`a prompt sent again ${meanwhile ? "before" : "after"} its first send ended, but was unqueued, is refused and never stored`, () =>
    whileAbortedSaves(Effect.fnUntraced(function* (ctx) {
      yield* ctx.llm.text("unexpected")
      const taken = yield* ctx.send("never mind")
      const again = ctx.prompt.prompt(text(ctx.sessionID, "never mind", { messageID: taken.messageID })).pipe(Effect.flip)
      const retry = meanwhile ? yield* again.pipe(Effect.forkScoped({ startImmediately: true })) : undefined
      yield* ctx.prompt.unqueue({ sessionID: ctx.sessionID, messageID: taken.messageID })
      expect(retry?.pollUnsafe()).toBeUndefined()
      yield* ctx.release
      yield* taken.returned
      const refused = yield* awaitWithTimeout(retry ? Fiber.join(retry) : again, "the second send never returned", "15 seconds")
      expect(refused).toBeInstanceOf(SessionPrompt.AdmissionRejected)
      yield* ctx.settled
      expect((yield* ctx.sessions.messages({ sessionID: ctx.sessionID })).map(({ info }) => info.id)).not.toContain(taken.messageID)
      expect(yield* ctx.llm.calls).toBe(1)
    })),
    { git: true },
    60_000,
  )
}

// A compaction stores a waiting prompt again under a new ID. Its deletion also deletes the note of which ID it had before.
it.instance("a prompt sent again under the ID it had before a compaction is refused once it was unqueued", () =>
  whileAbortedSaves(Effect.fnUntraced(function* (ctx) {
    const { sessionID } = ctx
    const taken = yield* ctx.send("never mind")
    const { info, parts } = yield* MessageV2.get({ sessionID, messageID: taken.messageID })
    const moved = MessageID.ascending()
    yield* ctx.sessions.updateMessage({ ...info, id: moved })
    for (const part of parts) yield* ctx.sessions.updatePart({ ...part, id: PartID.ascending(), messageID: moved })
    yield* ctx.sessions.recordPromptMoves(sessionID, new Map([[taken.messageID, moved]]))
    yield* ctx.sessions.removeMessage({ sessionID, messageID: taken.messageID })

    yield* ctx.prompt.unqueue({ sessionID, messageID: moved })
    yield* ctx.llm.text("unexpected")
    yield* ctx.release
    yield* taken.returned
    yield* ctx.settled
    const refused = yield* awaitWithTimeout(
      ctx.prompt.prompt(text(sessionID, "never mind", { messageID: taken.messageID })).pipe(Effect.flip),
      "the second send never returned", "15 seconds")
    expect(refused).toBeInstanceOf(SessionPrompt.AdmissionRejected)
    expect(JSON.stringify(yield* ctx.sessions.messages({ sessionID }))).not.toContain("never mind")
    expect(yield* ctx.llm.calls).toBe(1)
  })),
  { git: true },
  60_000,
)

it.instance("a prompt is refused a second unqueue while the first one still deletes it, also when that one then fails", () =>
  whileAbortedSaves(Effect.fnUntraced(function* (ctx) {
    for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
    const kept = yield* ctx.send("do this instead")
    const [deleting, fail] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
    const removals = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(ctx.sessions, "removeMessage").mockImplementationOnce(() =>
        Deferred.succeed(deleting, undefined).pipe(
          Effect.andThen(Deferred.await(fail)), Effect.andThen(Effect.die(new Error("database is locked")))))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const target = { sessionID: ctx.sessionID, messageID: kept.messageID }
    yield* Effect.gen(function* () {
      const first = yield* ctx.prompt.unqueue(target).pipe(Effect.exit, Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(deleting), "the first unqueue never began to delete", "15 seconds")
      const second = yield* ctx.prompt.unqueue(target).pipe(Effect.flip)
      expect(second).toMatchObject({ _tag: "SessionPromptNotQueuedError", reason: "unqueued" })
      expect(removals).toHaveBeenCalledTimes(1)
      yield* Deferred.succeed(fail, undefined)
      expect(Exit.isFailure(yield* awaitWithTimeout(Fiber.join(first), "the first unqueue never returned", "15 seconds"))).toBe(true)
    }).pipe(Effect.ensuring(Deferred.succeed(fail, undefined)))
    yield* ctx.release
    expect(answerTexts([yield* kept.returned])).toEqual(["the next answer"])
    expect(yield* ctx.llm.calls).toBe(2)
  })),
  { git: true },
  60_000,
)

it.instance("a prompt whose deletion failed is still queued, and is answered", () =>
  whileAbortedSaves(Effect.fnUntraced(function* (ctx) {
    for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
    const kept = yield* ctx.send("do this instead")
    const failing = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(ctx.sessions, "removeMessage").mockImplementationOnce(() => Effect.die(new Error("database or disk is full")))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const exit = yield* ctx.prompt.unqueue({ sessionID: ctx.sessionID, messageID: kept.messageID }).pipe(Effect.exit)
    expect(Exit.isFailure(exit)).toBe(true)
    expect(failing).toHaveBeenCalledTimes(1)
    yield* ctx.release
    const answer = yield* kept.returned
    expect(answer.info).toMatchObject({ role: "assistant", parentID: kept.messageID })
    expect(answerTexts([answer])).toEqual(["the next answer"])
    expect(yield* ctx.llm.calls).toBe(2)
  })),
  { git: true },
  60_000,
)

for (const guarded of [false, true]) {
  it.instance(`an unpause${guarded ? " of one exact pause" : ""} with a selection does not leave an aborted turn to the next prompt when its held prompt was unqueued`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = ctx.chat.id
      yield* ctx.llm.hang
      const turn = yield* ctx.prompt.prompt(text(sessionID, "aborted work")).pipe(Effect.forkScoped)
      yield* ctx.llm.wait(1)
      const { pause } = yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
      const held = text(sessionID, "never mind")
      yield* ctx.prompt.prompt(held)
      yield* ctx.prompt.unqueue({ sessionID, messageID: held.messageID })
      yield* ctx.prompt.cancel(sessionID, { requester: "api" })
      yield* awaitWithTimeout(Fiber.await(turn), "the aborted turn never ended", "15 seconds")

      for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
      yield* ctx.prompt.unpause({
        sessionID, selection: { agent: "build", model: ref },
        ...(guarded && { expectedPauseAt: pause.at, expectedPauseSource: pause.source }),
      })
      yield* idle(sessionID)
      const next = text(sessionID, "do this instead")
      const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the next prompt never returned", "15 seconds")
      expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
      expect(answerTexts([answer])).toEqual(["the next answer"])
      expect(yield* ctx.llm.calls).toBe(2)
    }),
    { git: true },
    60_000,
  )
}

it.instance("an unpause runs the deferred calls of a turn though every held prompt was unqueued", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const gate = yield* Deferred.make<void>()
    yield* ctx.llm.push(reply().wait(Effect.runPromise(Deferred.await(gate))).tool("bash", { command: "printf done", description: "work" }))
    const turn = yield* ctx.prompt.prompt(text(sessionID, "do the work")).pipe(Effect.forkScoped)
    yield* ctx.llm.wait(1)
    yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
    const held = text(sessionID, "never mind")
    yield* ctx.prompt.prompt(held)
    yield* ctx.prompt.unqueue({ sessionID, messageID: held.messageID })
    yield* Deferred.succeed(gate, undefined)
    yield* awaitWithTimeout(Fiber.await(turn), "the paused turn never ended", "30 seconds")
    yield* stoppedAtBoundary(ctx.pauses, sessionID)
    yield* idle(sessionID)
    expect(yield* ctx.llm.calls).toBe(1)

    for (const words of ["the work is done", "unexpected"]) yield* ctx.llm.text(words)
    yield* ctx.prompt.unpause({ sessionID })
    yield* awaitWithTimeout(ctx.llm.wait(2), "the turn never went on", "30 seconds")
    yield* idle(sessionID)
    const messages = yield* ctx.sessions.messages({ sessionID })
    expect(toolParts(messages).map((part) => part.state.status)).toEqual(["completed"])
    expect(answerTexts(messages)).toEqual(["the work is done"])
    expect(yield* ctx.llm.calls).toBe(2)
  }),
  { git: true },
  60_000,
)

it.instance("an unpause goes on with a turn cut between two steps though every held prompt was unqueued", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    // The tool has run when the pause comes, so the turn is cut with nothing deferred.
    const running = path.join(ctx.directory, "running")
    const go = path.join(ctx.directory, "go")
    yield* ctx.llm.tool("bash", { command: `touch '${running}'; until [ -e '${go}' ]; do sleep 0.05; done; printf done`, description: "work" })
    const turn = yield* ctx.prompt.prompt(text(sessionID, "do the work")).pipe(Effect.forkScoped)
    yield* pollWithTimeout(Effect.promise(() => Bun.file(running).exists()).pipe(Effect.map((ran) => ran || undefined)), "the tool never ran", "30 seconds")
    yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
    const held = text(sessionID, "never mind")
    yield* ctx.prompt.prompt(held)
    yield* ctx.prompt.unqueue({ sessionID, messageID: held.messageID })
    yield* Effect.promise(() => Bun.write(go, ""))
    yield* awaitWithTimeout(Fiber.await(turn), "the paused turn never ended", "30 seconds")
    yield* stoppedAtBoundary(ctx.pauses, sessionID)
    yield* idle(sessionID)
    expect(toolParts(yield* ctx.sessions.messages({ sessionID })).map((part) => part.state.status)).toEqual(["completed"])
    expect(yield* ctx.llm.calls).toBe(1)

    for (const words of ["the work is done", "unexpected"]) yield* ctx.llm.text(words)
    yield* ctx.prompt.unpause({ sessionID, selection: { agent: "build", model: ref } })
    yield* awaitWithTimeout(ctx.llm.wait(2), "the turn never went on", "30 seconds")
    yield* idle(sessionID)
    expect(answerTexts(yield* ctx.sessions.messages({ sessionID }))).toEqual(["the work is done"])
    expect(yield* ctx.llm.calls).toBe(2)
  }),
  { git: true },
  60_000,
)

it.instance("a parent's unpause releases no held prompt of a subagent that was unqueued", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const child = yield* ctx.sessions.create({ parentID: root, title: "Child", permission: allowAll })
    yield* ctx.llm.hang
    const turn = yield* ctx.prompt.prompt(text(child.id, "aborted work")).pipe(Effect.forkScoped)
    yield* ctx.llm.wait(1)
    yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
    expect((yield* ctx.pauses.get(child.id))?.root).toBe(root)
    const held = text(child.id, "never mind")
    yield* ctx.prompt.prompt(held)
    yield* ctx.prompt.unqueue({ sessionID: child.id, messageID: held.messageID })
    yield* ctx.prompt.cancel(child.id, { requester: "api" })
    yield* awaitWithTimeout(Fiber.await(turn), "the aborted turn never ended", "15 seconds")

    const released: string[] = []
    const off = yield* (yield* EventV2Bridge.Service).listen((event) => Effect.sync(() => {
      if (event.type !== SessionPause.Event.Released.type) return
      released.push(...(event.data as { held: SessionPause.Held[] }).held.map(({ messageID }) => messageID))
    }))
    yield* Effect.addFinalizer(() => off)
    for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
    yield* ctx.prompt.unpause({ sessionID: root })
    expect(yield* ctx.pauses.get(child.id)).toBeUndefined()
    const next = text(child.id, "do this instead")
    const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the next prompt never returned", "15 seconds")
    expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
    expect(released).toEqual([])
    expect(yield* ctx.llm.calls).toBe(2)
  }),
  { git: true },
  60_000,
)

it.instance("a subagent handed to a newer pause still holds a prompt whose deletion then fails", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const root = ctx.chat.id
    const child = yield* ctx.sessions.create({ parentID: root, title: "Child", permission: allowAll })
    yield* ctx.llm.hang
    const turn = yield* ctx.prompt.prompt(text(child.id, "work")).pipe(Effect.forkScoped)
    yield* ctx.llm.wait(1)
    yield* ctx.prompt.pause({ sessionID: root, source: { kind: "tui" } })
    const held = text(child.id, "do this instead")
    yield* ctx.prompt.prompt(held)
    const [deleting, fail, reached, proceed] = yield* Effect.all([
      Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>(),
    ])
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(ctx.sessions, "removeMessage").mockImplementationOnce(() =>
        Deferred.succeed(deleting, undefined).pipe(
          Effect.andThen(Deferred.await(fail)), Effect.andThen(Effect.die(new Error("database is locked")))))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* Effect.gen(function* () {
      const unqueue = yield* ctx.prompt.unqueue({ sessionID: child.id, messageID: held.messageID }).pipe(Effect.exit, Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(deleting), "the unqueue never began to delete", "15 seconds")
      const releasing = yield* ctx.prompt.unpause({ sessionID: root }).pipe(
        Effect.provideService(BeforeRelease, () =>
          Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(proceed)))),
        Effect.forkScoped,
      )
      yield* awaitWithTimeout(Deferred.await(reached), "the unpause did not list its subagents", "15 seconds")
      const { pause } = yield* ctx.prompt.pause({ sessionID: root, source: { kind: "api", client: "portal" } })
      yield* Deferred.succeed(proceed, undefined)
      yield* awaitWithTimeout(Fiber.join(releasing), "the unpause never returned", "15 seconds")
      yield* Deferred.succeed(fail, undefined)
      expect(Exit.isFailure(yield* awaitWithTimeout(Fiber.join(unqueue), "the unqueue never returned", "15 seconds"))).toBe(true)
      const handed = yield* ctx.pauses.get(child.id)
      expect(handed?.at).toBe(pause.at)
      expect(handed?.held?.map(({ messageID }) => messageID)).toEqual([held.messageID])
    }).pipe(Effect.ensuring(Effect.all([fail, proceed].map((gate) => Deferred.succeed(gate, undefined)))))
    yield* ctx.prompt.cancel(child.id, { requester: "api" })
    yield* awaitWithTimeout(Fiber.await(turn), "the aborted turn never ended", "15 seconds")
  }),
  { git: true },
  60_000,
)

it.instance("send now answers what is left while the deletion of an unqueued prompt still waits", () =>
  whileAbortedSaves(Effect.fnUntraced(function* (ctx) {
    for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
    const [kept, taken] = [text(ctx.sessionID, "do this instead", { noReply: true }), text(ctx.sessionID, "never mind", { noReply: true })]
    for (const input of [kept, taken]) yield* ctx.prompt.prompt(input)
    const [deleting, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
    const remove = ctx.sessions.removeMessage
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(ctx.sessions, "removeMessage").mockImplementationOnce((input) =>
        Deferred.succeed(deleting, undefined).pipe(Effect.andThen(Deferred.await(go)), Effect.andThen(remove(input))))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const unqueued = yield* ctx.prompt.unqueue({ sessionID: ctx.sessionID, messageID: taken.messageID }).pipe(Effect.forkScoped)
    yield* Effect.gen(function* () {
      yield* awaitWithTimeout(Deferred.await(deleting), "the unqueued prompt was never deleted", "15 seconds")
      yield* ctx.release
      yield* awaitWithTimeout(Fiber.await(ctx.aborted), "the aborted prompt never returned", "15 seconds")
      yield* idle(ctx.sessionID)
      expect(yield* ctx.prompt.sendNow(ctx.sessionID)).toEqual([kept.messageID])
      yield* awaitWithTimeout(ctx.llm.wait(2), "send now never called the model", "15 seconds")
      expect(JSON.stringify((yield* ctx.llm.inputs).at(-1))).not.toContain("never mind")
    }).pipe(Effect.ensuring(Deferred.succeed(go, undefined)))
    yield* awaitWithTimeout(Fiber.join(unqueued), "unqueue never returned", "15 seconds")
    yield* idle(ctx.sessionID)
    expect(yield* ctx.llm.calls).toBe(2)
  })),
  { git: true },
  60_000,
)

it.instance("two prompts sent while an aborted run still ends are answered together", () =>
  whileAbortedSaves(Effect.fnUntraced(function* (ctx) {
    for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
    const sent = [yield* ctx.send("do this instead"), yield* ctx.send("and this")]
    expect(yield* ctx.llm.calls).toBe(1)
    yield* ctx.release
    for (const { returned } of sent) expect(answerTexts([yield* returned])).toEqual(["the next answer"])
    yield* idle(ctx.sessionID)
    expect(yield* ctx.llm.calls).toBe(2)
    const input = JSON.stringify((yield* ctx.llm.inputs).at(-1))
    for (const words of ["do this instead", "and this"]) expect(input).toContain(words)
  })),
  { git: true },
  60_000,
)

it.instance("a stop by name of an aborted run that still ends leaves the prompt behind it its answer", () =>
  whileAbortedSaves(Effect.fnUntraced(function* (ctx) {
    for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
    const waiting = yield* ctx.send("do this instead")
    const run = yield* (yield* SessionRunState.Service).current(ctx.sessionID)
    if (!run) return yield* Effect.die(new Error("the aborted run has no name"))
    const stop = yield* ctx.prompt.cancelRun(ctx.sessionID, run, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped({ startImmediately: true }))
    yield* ctx.release
    expect(yield* awaitWithTimeout(Fiber.join(stop), "the stop never returned", "15 seconds")).toBe(true)
    const answer = yield* waiting.returned
    expect(answer.info).toMatchObject({ role: "assistant", parentID: waiting.messageID })
    expect(answerTexts([answer])).toEqual(["the next answer"])
    yield* awaitWithTimeout(Fiber.await(ctx.aborted), "the aborted prompt never returned", "15 seconds")
    yield* idle(ctx.sessionID)
    expect(yield* ctx.llm.calls).toBe(2)
  })),
  { git: true },
  60_000,
)

it.instance("a Stop ends a prompt that waits for an aborted run at once, and the next one is answered", () =>
  whileAbortedSaves(Effect.fnUntraced(function* (ctx) {
    for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
    const stopped = yield* ctx.send("stopped before its run")
    const stop = yield* ctx.prompt.cancel(ctx.sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped)
    // The aborted run still waits for its snapshots, and so does the Stop.
    yield* stopped.returned
    expect(stop.pollUnsafe()).toBeUndefined()
    yield* ctx.release
    yield* awaitWithTimeout(Fiber.join(stop), "the Stop never returned", "15 seconds")
    yield* idle(ctx.sessionID)
    expect(yield* ctx.llm.calls).toBe(1)

    const next = text(ctx.sessionID, "do this instead")
    const answer = yield* awaitWithTimeout(ctx.prompt.prompt(next), "the next prompt never returned", "15 seconds")
    expect(answer.info).toMatchObject({ role: "assistant", parentID: next.messageID })
    expect(answerTexts([answer])).toEqual(["the next answer"])
    expect(yield* ctx.llm.calls).toBe(2)
  })),
  { git: true },
  60_000,
)

it.instance("a pause holds a prompt that waits for an aborted run, and unpause answers it", () =>
  whileAbortedSaves(Effect.fnUntraced(function* (ctx) {
    for (const words of ["the next answer", "unexpected"]) yield* ctx.llm.text(words)
    const paused = yield* ctx.send("do this instead")
    yield* ctx.prompt.pause({ sessionID: ctx.sessionID, source: { kind: "tui" } })
    yield* ctx.release
    yield* paused.returned
    yield* idle(ctx.sessionID)
    expect((yield* ctx.pauses.get(ctx.sessionID))?.state).toBe("paused")
    expect(yield* ctx.llm.calls).toBe(1)

    yield* ctx.prompt.unpause({ sessionID: ctx.sessionID })
    yield* awaitWithTimeout(ctx.llm.wait(2), "the unpause never went on with the prompt", "15 seconds")
    yield* idle(ctx.sessionID)
    const answers = assistants(yield* ctx.sessions.messages({ sessionID: ctx.sessionID }))
      .filter(({ info }) => info.role === "assistant" && info.parentID === paused.messageID)
    expect(answerTexts(answers)).toEqual(["the next answer"])
    expect(yield* ctx.llm.calls).toBe(2)
  })),
  { git: true },
  60_000,
)

it.instance("a prompt that is still releasing a pause shows as busy, and Stop ends it without a model call", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
    const releasing = yield* Deferred.make<void>()
    const go = yield* Deferred.make<void>()
    const turn = yield* ctx.prompt.prompt(text(sessionID, "go on", { unpause: true })).pipe(
      Effect.provideService(ChatMessageFixture, (parts) =>
        // The unpause notice, written after the prompt was admitted.
        isUnpauseNotice(parts)
          ? Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Deferred.await(go)))
          : Effect.void,
      ),
      Effect.forkScoped,
    )
    yield* awaitWithTimeout(Deferred.await(releasing), "the prompt never released the pause", "15 seconds")
    expect((yield* (yield* SessionStatus.Service).get(sessionID)).type).toBe("busy")
    yield* ctx.prompt.cancel(sessionID)
    expect((yield* (yield* SessionStatus.Service).get(sessionID)).type).toBe("idle")
    yield* Deferred.succeed(go, undefined)
    yield* awaitWithTimeout(Fiber.join(turn), "the stopped prompt never returned", "15 seconds")
    expect((yield* (yield* SessionStatus.Service).get(sessionID)).type).toBe("idle")
    expect(yield* ctx.llm.calls).toBe(0)
  }),
)

fileBacked.instance("a pause changed while a live view attaches waits for the attach without holding the writer", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = ctx.chat.id
    const { db } = yield* Database.Service
    const probe = yield* newSqlite(yield* databaseFile)
    yield* ctx.prompt.pause({ sessionID, source: { kind: "tui" } })
    const held = Effect.sync(() => {
      try {
        probe.run("BEGIN IMMEDIATE")
        probe.run("ROLLBACK")
        return false
      } catch {
        return true
      }
    })
    const live = yield* LiveEvents.Service
    const attach = live.open(
      { sessionID },
      Effect.gen(function* () {
        const unpause = yield* ctx.prompt.unpause({ sessionID }).pipe(Effect.forkScoped({ startImmediately: true }))
        // The unpause gets every chance to take the writer; the read below then needs the same connection.
        yield* held.pipe(Effect.repeat({ until: (value) => value, schedule: Schedule.spaced("10 millis"), times: 50 }))
        yield* db.run("SELECT 1")
        return { unpause, messages: [], status: { type: "idle" as const } }
      }),
    )
    const attachment = yield* awaitWithTimeout(attach, "the attach and the unpause waited for each other", "15 seconds")
    attachment.close()
    yield* pollWithTimeout(
      ctx.pauses.get(sessionID).pipe(Effect.map((pause) => (pause ? undefined : true))),
      "the unpause never landed",
      "15 seconds",
    )
  }),
)
