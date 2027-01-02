import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { OwnerQuiescence } from "@/owner/quiescence"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Engine } from "@/owner/engine"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Global } from "@opencode-ai/core/global"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { eq, sql } from "drizzle-orm"
import { disposeInstance } from "@/effect/instance-registry"
import { EventV2Bridge } from "@/event-v2-bridge"
import { parseProvenanceBlock } from "@opencode-ai/tui/util/vibeterm-provenance"
import { describe, expect, spyOn, test } from "bun:test"
import { APICallError } from "ai"
import { LLMEvent } from "@opencode-ai/llm"
import { Cause, Clock, Context, Deferred, Duration, Effect, Exit, Fiber, Layer, Option, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import type { ModelMessage } from "ai"
import { ChildProcessSpawner } from "effect/unstable/process"
import os from "node:os"
import path from "path"
import { closeSync, constants, openSync } from "fs"
import { chmod, mkdtemp, rm } from "fs/promises"
import { randomBytes } from "crypto"
import { crc32, deflateSync } from "zlib"
import { fileURLToPath, pathToFileURL } from "url"
import { NamedError } from "@opencode-ai/core/util/error"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { BackgroundJob } from "@/background/job"
import { BackgroundTask } from "@/session/background-task"
import { Command } from "../../src/command"
import { Config } from "@/config/config"
import { LSP } from "@/lsp/lsp"
import { MCP } from "../../src/mcp"
import { Permission } from "../../src/permission"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Plugin } from "../../src/plugin"
import { Provider as ProviderSvc } from "@/provider/provider"
import { Env } from "../../src/env"
import { Git } from "../../src/git"
import { Image } from "../../src/image/image"

import { Question } from "../../src/question"
import { Todo } from "../../src/session/todo"
import { Session } from "@/session/session"
import { MessageTable, PartTable, SessionMessageTable, SessionTable } from "@opencode-ai/core/session/sql"
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { SessionCompaction } from "../../src/session/compaction"
import { LiveEvents } from "../../src/session/live-events"
import { MovedPromptAliases } from "../../src/session/moved-prompt-aliases"
import { SessionPause } from "../../src/session/pause"
import { continuationPart, pendingCompactions, unreadContinuations } from "../../src/session/compaction-continuation"
import { SessionAbort } from "../../src/session/abort"
import { SessionSummary } from "../../src/session/summary"
import { Instruction } from "../../src/session/instruction"
import { SessionProcessor } from "../../src/session/processor"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { ToolBackground } from "../../src/tool/background"
import { TuiEvent } from "../../src/server/tui-event"
import { SessionV2 } from "@opencode-ai/core/session"
import { ShellBackgroundEvent } from "@opencode-ai/schema/shell-background-event"
import { SessionExecution } from "@opencode-ai/core/session/execution"
import { Skill } from "../../src/skill"
import { SystemPrompt } from "../../src/session/system"
import { Shell } from "@opencode-ai/core/shell"
import { Snapshot } from "../../src/snapshot"
import { ToolRegistry } from "@/tool/registry"
import type { ToolContext, ToolResult } from "@opencode-ai/plugin/tool"
import { Truncate } from "@/tool/truncate"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Npm } from "@opencode-ai/core/npm"
import { NpmTest } from "../fake/npm"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { Format } from "../../src/format"
import { TestInstance, tmpdirScoped } from "../fixture/fixture"
import { MeridianRouting } from "@/provider/meridian-routing"
import { otherEngine } from "../fixture/other-engine"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"
import { httpError, reply, TestLLMServer, raw } from "../lib/llm-server"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Busy } from "@/busy"
import { Runner } from "@/effect/runner"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { LocationServiceMap, locationServiceMapLayer } from "@opencode-ai/core/location-services"
import { InstanceStore } from "@/project/instance-store"

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const ref = {
  providerID: ProviderV2.ID.make("test"),
  modelID: ModelV2.ID.make("test-model"),
}

function withSh<A, E, R>(fx: () => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const prev = process.env.SHELL
      process.env.SHELL = "/bin/sh"
      Shell.preferred.reset()
      return prev
    }),
    () => fx(),
    (prev) =>
      Effect.sync(() => {
        if (prev === undefined) delete process.env.SHELL
        else process.env.SHELL = prev
        Shell.preferred.reset()
      }),
  )
}

function toolPart(parts: SessionV1.Part[]) {
  return parts.find((part): part is SessionV1.ToolPart => part.type === "tool")
}

type CompletedToolPart = SessionV1.ToolPart & { state: SessionV1.ToolStateCompleted }
type ErrorToolPart = SessionV1.ToolPart & { state: SessionV1.ToolStateError }

function completedTool(parts: SessionV1.Part[]) {
  const part = toolPart(parts)
  expect(part?.state.status).toBe("completed")
  return part?.state.status === "completed" ? (part as CompletedToolPart) : undefined
}

function errorTool(parts: SessionV1.Part[]) {
  const part = toolPart(parts)
  expect(part?.state.status).toBe("error")
  return part?.state.status === "error" ? (part as ErrorToolPart) : undefined
}

function makeMcp(instructions: MCP.ServerInstructions[] = []) {
  return Layer.succeed(
    MCP.Service,
    MCP.Service.of({
      status: () => Effect.succeed({}),
      clients: () => Effect.succeed({}),
      instructions: () => Effect.succeed(instructions),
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
      startAuth: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
      authenticate: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
      finishAuth: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
      removeAuth: () => Effect.void,
      supportsOAuth: () => Effect.succeed(false),
      hasStoredTokens: () => Effect.succeed(false),
      getAuthStatus: () => Effect.succeed("not_authenticated" as const),
    }),
  )
}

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

const processorCreateStarted: Array<() => void> = []
const blockingProcessor = Layer.succeed(
  SessionProcessor.Service,
  SessionProcessor.Service.of({
    create: () => Effect.sync(() => processorCreateStarted.shift()?.()).pipe(Effect.andThen(Effect.never)),
    settle: () => Effect.void,
    discardSnapshots: () => Effect.void,
  }),
)

const runtimeFlags = RuntimeFlags.layer({ experimentalEventSystem: true })

const testLLMServerNode = LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] })

const promptRoot = LayerNode.group([
  SessionPrompt.node,
  Session.node,
  SessionProjector.node,
  MessageV2.node,
  Snapshot.node,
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
  SessionPause.node,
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
])

function makePrompt(input?: { mcpInstructions?: MCP.ServerInstructions[]; processor?: "blocking" }) {
  const replacements = [
    [SessionSummary.node, summary],
    [LSP.node, lsp],
    [MCP.node, makeMcp(input?.mcpInstructions)],
    [RuntimeFlags.node, runtimeFlags],
    // A plugin tool in a test project would have its dependency downloaded from npm.
    [Npm.node, NpmTest.noop],
  ] as const
  if (input?.processor === "blocking") {
    return LayerNode.compile(promptRoot, [...replacements, [SessionProcessor.node, blockingProcessor]])
  }
  return LayerNode.compile(promptRoot, replacements)
}

function makeHttp(input?: { mcpInstructions?: MCP.ServerInstructions[]; processor?: "blocking"; database?: "file" }) {
  const root = LayerNode.group([promptRoot, testLLMServerNode])
  const replacements = [
    [SessionSummary.node, summary],
    [LSP.node, lsp],
    [MCP.node, makeMcp(input?.mcpInstructions)],
    [RuntimeFlags.node, runtimeFlags],
    // A plugin tool in a test project would have its dependency downloaded from npm.
    [Npm.node, NpmTest.noop],
  ] as const
  if (input?.processor === "blocking") {
    return LayerNode.compile(root, [...replacements, [SessionProcessor.node, blockingProcessor]])
  }
  if (input?.database === "file") {
    const file = Layer.unwrap(
      tmpdirScoped().pipe(Effect.map((dir) => Database.layerFromPath(path.join(dir, "prompt.sqlite")))),
    ).pipe(Layer.provide(LayerNode.compile(CrossSpawnSpawner.node)), Layer.orDie)
    return LayerNode.compile(root, [...replacements, [Database.node, file]])
  }
  return LayerNode.compile(root, replacements)
}

function makeHttpNoLLMServer(input?: { mcpInstructions?: MCP.ServerInstructions[]; processor?: "blocking" }) {
  return makePrompt(input)
}

const it = testEffect(makeHttp())
// Another connection can hold its writer.
const fileBacked = testEffect(makeHttp({ database: "file" }))
it.instance("owner seal refuses cross-session admissions before persistence or command execution", () =>
  Effect.gen(function* () {
    const test = yield* TestInstance
    const marker = path.join(test.directory, "quiescence-side-effect")
    yield* useServerConfig((url) => ({
      ...providerCfg(url),
      command: { probe: { native: true, template: `!\`touch '${marker}'\`` } },
    }))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const background = yield* BackgroundJob.Service
    const question = yield* Question.Service
    const permission = yield* Permission.Service
    const registry = yield* ToolRegistry.Service
    const tools = yield* registry.named()
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    yield* pollWithTimeout(Effect.sync(() => OwnerQuiescence.status().active === 0 ? true : undefined), "owner fixture did not become idle")
    yield* Effect.acquireUseRelease(Effect.sync(OwnerQuiescence.lease), () => Effect.gen(function* () {
      const work: readonly Effect.Effect<unknown, unknown>[] = [
        prompt.prompt({ sessionID: parent.id, parts: [{ type: "text", text: "input" }], noReply: true }),
        prompt.prompt({ sessionID: child.id, parts: [{ type: "text", text: "input" }] }),
        prompt.loop({ sessionID: child.id }),
        prompt.command({ sessionID: parent.id, command: "probe", arguments: "" }),
        prompt.shell({ sessionID: child.id, agent: "build", command: "touch quiescence-side-effect" }),
        compaction.create({ sessionID: child.id, agent: "build", model: ref, auto: false }),
        background.start({ type: "probe", run: Effect.succeed("output") }),
        question.ask({ sessionID: child.id, questions: [{ header: "probe", question: "probe", options: [] }] }),
        permission.ask({ sessionID: child.id, permission: "probe", patterns: ["*"], always: ["*"], metadata: {}, ruleset: [] }),
        tools.task.execute({ description: "probe", prompt: "input", subagent_type: "explore" }, {
          sessionID: child.id,
          messageID: MessageID.ascending(),
          agent: "build",
          abort: new AbortController().signal,
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        }),
      ]
      for (const effect of work) {
        const exit = yield* effect.pipe(Effect.exit)
        expect(Exit.isFailure(exit) && Cause.squash(exit.cause) instanceof OwnerQuiescence.Sealed).toBe(true)
      }
      expect(yield* sessions.messages({ sessionID: parent.id })).toEqual([])
      expect(yield* sessions.messages({ sessionID: child.id })).toEqual([])
      expect(yield* Effect.promise(() => Bun.file(path.join(test.directory, "quiescence-side-effect")).exists())).toBe(false)
    }), (seal) => Effect.sync(() => seal[Symbol.dispose]()))
    const result = yield* prompt.prompt({ sessionID: child.id, parts: [{ type: "text", text: "input" }], noReply: true })
    expect(result.info.role).toBe("user")
  }), { git: true }, 30_000)
const noLLMServer = testEffect(makeHttpNoLLMServer())
it.instance("owner acquisition refuses native command preparation without cutting its execution", () =>
  Effect.gen(function* () {
    const test = yield* TestInstance
    const ready = path.join(test.directory, "quiescence-ready")
    const finish = path.join(test.directory, "quiescence-finish")
    yield* useServerConfig((url) => ({
      ...providerCfg(url),
      command: { probe: { native: true, template: `!\`touch '${ready}'; while [ ! -f '${finish}' ]; do sleep 0.01; done\`` } },
    }))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const fs = yield* FSUtil.Service
    const chat = yield* sessions.create({ title: "Preparation" })
    const fiber = yield* prompt.command({ sessionID: chat.id, command: "probe", arguments: "" }).pipe(Effect.forkChild)
    yield* pollWithTimeout(fs.existsSafe(ready).pipe(
      Effect.map((exists) => exists ? true : undefined)), "command did not enter preparation")
    expect(OwnerQuiescence.control.acquire().status).toBe("busy")
    expect(yield* sessions.messages({ sessionID: chat.id })).toEqual([])
    yield* Effect.promise(() => Bun.write(finish, ""))
    const result = yield* Fiber.join(fiber)
    expect(result.info.role).toBe("user")
  }), { git: true }, 30_000)
const raceNoLLMServer = testEffect(makeHttpNoLLMServer({ processor: "blocking" }))
it.instance("owner acquisition refuses an active child model turn without interrupting it", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const gate = yield* Deferred.make<void>()
    yield* llm.hold("output", deferredAsPromise(gate))
    const turn = yield* prompt.prompt(queuedPrompt(child.id, MessageID.ascending(), "input")).pipe(Effect.forkChild)
    yield* llm.wait(1)
    expect(OwnerQuiescence.control.acquire().status).toBe("busy")
    yield* Deferred.succeed(gate, undefined)
    const result = yield* Fiber.join(turn)
    expect(result.info.role).toBe("assistant")
    if (result.info.role === "assistant") {
      expect(result.info.finish).toBe("stop")
      expect(result.info.error).toBeUndefined()
    }
    expect(yield* llm.calls).toBe(1)
  }), { git: true }, 30_000)
it.instance("owner acquisition accounts for pending questions without a runner", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const question = yield* Question.Service
    const chat = yield* sessions.create({ title: "Question" })
    const fiber = yield* question.ask({ sessionID: chat.id, questions: [{ header: "probe", question: "probe", options: [{ label: "ok", description: "probe" }] }] }).pipe(Effect.forkChild)
    const pending = yield* pollWithTimeout(question.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === chat.id))), "question did not become pending")
    expect(OwnerQuiescence.control.acquire().status).toBe("busy")
    yield* question.reply({ requestID: pending.id, answers: [["ok"]] })
    expect(yield* Fiber.join(fiber)).toEqual([["ok"]])
  }), { git: true }, 30_000)
const withMcpInstructions = testEffect(
  makeHttp({
    mcpInstructions: [
      {
        name: "guide-server",
        instructions: "Use lookup before mutate.",
        tools: ["guide-server_lookup"],
      },
    ],
  }),
)
const unix = process.platform !== "win32" ? it.instance : it.instance.skip
const unixNoLLMServer = process.platform !== "win32" ? noLLMServer.instance : noLLMServer.instance.skip

// Config that registers a custom "test" provider with a "test-model" model
// so provider model lookup succeeds inside the loop.
const cfg = {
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
      },
      options: {
        apiKey: "test-key",
        baseURL: "http://localhost:1/v1",
      },
    },
  },
}

function providerCfg(url: string) {
  return {
    ...cfg,
    provider: {
      ...cfg.provider,
      test: {
        ...cfg.provider.test,
        options: {
          ...cfg.provider.test.options,
          baseURL: url,
        },
      },
    },
  }
}

const writeText = Effect.fn("test.writeText")(function* (file: string, text: string) {
  const fs = yield* FSUtil.Service
  yield* fs.writeWithDirs(file, text)
})

const writeConfig = Effect.fn("test.writeConfig")(function* (dir: string, config: Partial<ConfigV1.Info>) {
  yield* writeText(
    path.join(dir, "opencode.json"),
    JSON.stringify({ $schema: "https://opencode.ai/config.json", ...config }),
  )
})

const useServerConfig = Effect.fn("test.useServerConfig")(function* (config: (url: string) => Partial<ConfigV1.Info>) {
  const { directory: dir } = yield* TestInstance
  const llm = yield* TestLLMServer
  yield* writeConfig(dir, config(llm.url))
  return { dir, llm }
})

// Wait for a session's runner to enter a busy state. SessionStatus is flipped
// inside Runner.startShell's serialized transition, so cancel can't no-op once
// we observe it.
/** Cancels a run that a test holds at `release`, and lets it go only once the cancel has reached it. */
const cancelHeld = Effect.fn("test.cancelHeld")(function* (
  sessionID: SessionID,
  release: Deferred.Deferred<void>,
  options: SessionAbort.CancelOptions = { requester: "tui", endsTurn: true },
) {
  const prompt = yield* SessionPrompt.Service
  // Called right before the interrupt, in the same turn of the event loop.
  const marked = yield* Effect.acquireRelease(
    Effect.sync(() => spyOn(SessionAbort, "markCanceled")),
    (spy) => Effect.sync(() => spy.mockRestore()),
  )
  const cancel = yield* prompt.cancel(sessionID, options).pipe(Effect.forkChild)
  yield* pollWithTimeout(Effect.sync(() => marked.mock.calls.length > 0 || undefined), "the cancel never reached the run")
  yield* Deferred.succeed(release, undefined)
  yield* Fiber.join(cancel)
}, Effect.scoped)

const waitForBusy = (sessionID: SessionID, duration: Duration.Input = "2 seconds") =>
  pollWithTimeout(
    Effect.gen(function* () {
      const status = yield* SessionStatus.Service
      const s = yield* status.get(sessionID)
      return s.type === "busy" ? (true as const) : undefined
    }),
    `session ${sessionID} never became busy`,
    duration,
  )

const hasBash = Effect.sync(() => Bun.which("bash") !== null)

const deferredAsPromise = <A>(deferred: Deferred.Deferred<A>): PromiseLike<A> => ({
  then: (onfulfilled, onrejected) => {
    Effect.runFork(
      Deferred.await(deferred).pipe(
        Effect.match({
          onFailure: (error) => {
            onrejected?.(error)
          },
          onSuccess: (value) => {
            onfulfilled?.(value)
          },
        }),
      ),
    )
    return deferredAsPromise(deferred) as PromiseLike<never>
  },
})

function defer<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const succeedVoid = (deferred: Deferred.Deferred<void>) => {
  Effect.runSync(Deferred.succeed(deferred, void 0).pipe(Effect.ignore))
}

const user = Effect.fn("test.user")(function* (sessionID: SessionID, text: string, admitted = false) {
  const session = yield* Session.Service
  const msg = yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID,
    agent: "build",
    model: ref,
    ...(admitted && { noReply: false }),
    time: { created: Date.now() },
  })
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: msg.id,
    sessionID,
    type: "text",
    text,
  })
  return msg
})

const seed = Effect.fn("test.seed")(function* (sessionID: SessionID, opts?: { finish?: string }) {
  const session = yield* Session.Service
  const msg = yield* user(sessionID, "hello")
  const assistant: SessionV1.Assistant = {
    id: MessageID.ascending(),
    role: "assistant",
    parentID: msg.id,
    sessionID,
    mode: "build",
    agent: "build",
    cost: 0,
    path: { cwd: "/tmp", root: "/tmp" },
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ref.modelID,
    providerID: ref.providerID,
    time: { created: Date.now() },
    ...(opts?.finish ? { finish: opts.finish } : {}),
  }
  yield* session.updateMessage(assistant)
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: assistant.id,
    sessionID,
    type: "text",
    text: "hi there",
  })
  return { user: msg, assistant }
})

const addSubtask = (sessionID: SessionID, messageID: MessageID, model = ref) =>
  Effect.gen(function* () {
    const session = yield* Session.Service
    yield* session.updatePart({
      id: PartID.ascending(),
      messageID,
      sessionID,
      type: "subtask",
      prompt: "look into the cache key path",
      description: "inspect bug",
      agent: "general",
      model,
    })
  })

const boot = Effect.fn("test.boot")(function* (input?: { title?: string }) {
  const config = yield* Config.Service
  const prompt = yield* SessionPrompt.Service
  const run = yield* SessionRunState.Service
  const sessions = yield* Session.Service
  yield* config.get()
  const chat = yield* sessions.create(input ?? { title: "Pinned" })
  return { prompt, run, sessions, chat }
})

// Loop semantics

it.instance("drops an interrupted trailing assistant so the request does not end on a prefill", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      title: "Pinned",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })

    const firstUser = yield* user(chat.id, "first request")
    const aborted: SessionV1.Assistant = {
      id: MessageID.ascending(),
      role: "assistant",
      parentID: firstUser.id,
      sessionID: chat.id,
      mode: "build",
      agent: "build",
      cost: 0,
      path: { cwd: "/tmp", root: "/tmp" },
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      modelID: ref.modelID,
      providerID: ref.providerID,
      time: { created: Date.now() },
      error: new SessionV1.AbortedError({ message: "interrupted" }).toObject(),
    }
    yield* sessions.updateMessage(aborted)
    yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: aborted.id,
      sessionID: chat.id,
      type: "text",
      text: "partial answer before interruption",
    })

    yield* llm.text("done")

    yield* prompt.loop({ sessionID: chat.id })

    const hits = yield* llm.hits
    expect(hits.length).toBeGreaterThan(0)
    const sent = hits[0]!.body as { messages: { role: string }[] }
    expect(sent.messages.at(-1)?.role).not.toBe("assistant")
  }),
)

noLLMServer.instance(
  "loop exits immediately when last assistant has stop finish",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* seed(chat.id, { finish: "stop" })

      const result = yield* prompt.loop({ sessionID: chat.id })
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") expect(result.info.finish).toBe("stop")
    }),
  { config: cfg },
)

noLLMServer.instance(
  "loop exits for a completed parent turn with nonmonotonic message IDs",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      const userID = MessageID.make("msg_z_user")
      const assistantID = MessageID.make("msg_a_assistant")
      yield* sessions.updateMessage({
        id: userID,
        role: "user",
        sessionID: chat.id,
        agent: "build",
        model: ref,
        time: { created: 100 },
      })
      yield* sessions.updateMessage({
        id: assistantID,
        role: "assistant",
        parentID: userID,
        sessionID: chat.id,
        mode: "build",
        agent: "build",
        cost: 0,
        path: { cwd: "/tmp", root: "/tmp" },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: ref.modelID,
        providerID: ref.providerID,
        time: { created: 200, completed: 201 },
        finish: "stop",
      })

      const result = yield* prompt.loop({ sessionID: chat.id })

      expect(result.info.id).toBe(assistantID)
    }),
  { config: cfg },
)

it.instance("loop exits without an LLM request for interrupted orphan tool calls", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    const seeded = yield* seed(chat.id, { finish: "stop" })
    yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: seeded.assistant.id,
      sessionID: chat.id,
      type: "tool",
      callID: "interrupted-call",
      tool: "edit",
      state: {
        status: "error",
        input: {},
        error: "Tool execution aborted",
        metadata: { interrupted: true },
        time: { start: 1, end: 2 },
      },
    })

    const result = yield* prompt.loop({ sessionID: chat.id })
    expect(result.info.id).toBe(seeded.assistant.id)
    expect(yield* llm.hits).toHaveLength(0)
  }),
)

it.instance("stores a prompt text part's metadata without sending it to the model", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      title: "Pinned",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    const metadata = { delivery: { compact: true, source: "metadata-marker-7f3a" } }
    const user = yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "condensed body", metadata }],
    })
    yield* llm.text("world")
    yield* prompt.loop({ sessionID: chat.id })

    const stored = (yield* sessions.messages({ sessionID: chat.id }))
      .find((msg) => msg.info.id === user.info.id)
      ?.parts.find((part) => part.type === "text")
    expect(stored?.type === "text" && stored.metadata).toEqual(metadata)
    const body = JSON.stringify((yield* llm.hits)[0]?.body)
    expect(body).toContain("condensed body")
    expect(body).not.toContain("metadata-marker-7f3a")
  }),
)

it.instance("loop calls LLM and returns assistant message", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      title: "Pinned",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })
    yield* llm.text("world")

    const result = yield* prompt.loop({ sessionID: chat.id })
    expect(result.info.role).toBe("assistant")
    const parts = result.parts.filter((p) => p.type === "text")
    expect(parts.some((p) => p.type === "text" && p.text === "world")).toBe(true)
    expect(yield* llm.hits).toHaveLength(1)
  }),
)

it.instance("a person's queued prompt sets the profile for machine input queued around it", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      title: "Pinned",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    const queue = (agent: string, parts: SessionPrompt.PromptInput["parts"]) =>
      prompt.prompt({ sessionID: chat.id, agent, model: ref, noReply: true, parts })
    const delivery = (text: string) => ({
      type: "text" as const,
      text,
      metadata: { vibeterm: { schema: 1, provenance: { modelText: text } } },
    })
    yield* queue("plan", [{ type: "text", text: "omo notice\n<!-- OMO_INTERNAL_INITIATOR -->" }])
    yield* queue("plan", [delivery("inbox notice before")])
    const person = yield* queue("build", [{ type: "text", text: "person prompt" }])
    yield* queue("plan", [delivery("inbox notice after")])
    yield* llm.text("answered")

    const result = yield* prompt.loop({ sessionID: chat.id })

    expect(yield* llm.hits).toHaveLength(1)
    const body = JSON.stringify((yield* llm.hits)[0]?.body)
    for (const text of ["omo notice", "inbox notice before", "person prompt", "inbox notice after"])
      expect(body).toContain(text)
    expect(result.info.role === "assistant" && result.info.agent).toBe("build")
    const stored = yield* sessions.messages({ sessionID: chat.id })
    expect(stored.flatMap(({ info }) => info.role === "user" ? [info.agent] : [])).toEqual(["plan", "plan", "build", "plan"])
    expect(person.info.agent).toBe("build")
  }),
)

it.instance("machine input queued after a person's answered prompt keeps that prompt's profile", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      title: "Pinned",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    const queue = (agent: string, parts: SessionPrompt.PromptInput["parts"]) =>
      prompt.prompt({ sessionID: chat.id, agent, model: ref, noReply: true, parts })
    yield* queue("build", [{ type: "text", text: "person prompt" }])
    yield* llm.text("first answer")
    yield* prompt.loop({ sessionID: chat.id })
    yield* queue("plan", [{ type: "text", text: "omo notice\n<!-- OMO_INTERNAL_INITIATOR -->" }])
    yield* queue("plan", [{
      type: "text",
      text: "bash notice\n<!-- OMO_INTERNAL_INITIATOR -->",
      metadata: { vibeterm: { schema: 1, provenance: { modelText: "bash notice\n<!-- OMO_INTERNAL_INITIATOR -->" } } },
    }])
    yield* llm.tool("first", { value: "first" })
    yield* llm.text("second answer")

    const result = yield* prompt.loop({ sessionID: chat.id })

    expect(yield* llm.hits).toHaveLength(3)
    const body = JSON.stringify((yield* llm.hits)[1]?.body)
    for (const text of ["omo notice", "bash notice"]) expect(body).toContain(text)
    expect(result.info.role === "assistant" && result.info.agent).toBe("build")
    const stored = yield* sessions.messages({ sessionID: chat.id })
    expect(stored.flatMap(({ info }) => info.role === "assistant" ? [info.agent] : [])).toEqual(["build", "build", "build"])
  }),
)

it.instance("with no person input visible, machine input follows the session's chosen profile and leaves it", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      title: "Pinned",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* sessions.setAgentModel({
      sessionID: chat.id,
      agent: "build",
      model: { id: ref.modelID, providerID: ref.providerID, variant: "default" },
      time: Date.now(),
    })
    const queue = (parts: SessionPrompt.PromptInput["parts"]) =>
      prompt.prompt({ sessionID: chat.id, agent: "plan", model: ref, noReply: true, parts })
    yield* queue([{ type: "text", text: "first omo notice\n<!-- OMO_INTERNAL_INITIATOR -->" }])
    yield* queue([{ type: "text", text: "second omo notice\n<!-- OMO_INTERNAL_INITIATOR -->" }])
    yield* llm.text("answered")

    const result = yield* prompt.loop({ sessionID: chat.id })

    expect(yield* llm.hits).toHaveLength(1)
    const body = JSON.stringify((yield* llm.hits)[0]?.body)
    for (const text of ["first omo notice", "second omo notice"]) expect(body).toContain(text)
    expect(result.info.role === "assistant" && result.info.agent).toBe("build")
    expect((yield* sessions.get(chat.id)).agent).toBe("build")
  }),
)

const other = { providerID: ref.providerID, modelID: ModelV2.ID.make("other-model") }

function twoModelCfg(url: string) {
  const config = providerCfg(url)
  const model = config.provider.test.models["test-model"]
  return {
    ...config,
    provider: {
      test: { ...config.provider.test, models: { ...config.provider.test.models, "other-model": { ...model, id: "other-model" } } },
    },
  }
}

const noticeHead = (call: string) => `[vibeterm_metadata]\ncall: ${call}\nstatus: completed\n[/vibeterm_metadata]`
const deliveredPart = (call: string, body: string, block = noticeHead(call)) => {
  const text = `${block}\n\n---\n\n${body}`
  return {
    type: "text" as const,
    text,
    metadata: { vibeterm: { schema: 1, provenance: { modelText: text, block, entries: [] } } },
  }
}
const ticketedHead = noticeHead("vibeterm_bash_exit").replace("\n", "\nprofile_override: e00aa110-ef06-49d3-bbdd-15e16bd8fc70\n")
const markedNotice = { type: "text" as const, text: "marked notice\n<!-- OMO_INTERNAL_INITIATOR -->" }
const ownNotice = {
  type: "text" as const,
  text: `${noticeHead("background_task")}\n\n---\n\nown notice`,
  metadata: { backgroundNotice: { head: noticeHead("background_task").replace("completed", "completed\nrun: 1") } },
}

for (const [form, parts] of [
  ["marked in its text", [markedNotice]],
  ["marked in its metadata", [ownNotice]],
  ["delivered by Vibeterm", [deliveredPart("vibeterm_bash_exit", "delivered notice")]],
  ["delivered by Vibeterm with a profile ticket", [deliveredPart("vibeterm_bash_exit", "ticketed notice", ticketedHead)]],
  ["in both forms, the marked one first", [markedNotice, ownNotice]],
  ["in both forms, the marked one last", [ownNotice, markedNotice]],
] as const) {
  it.instance(`a background notice ${form} never moves the session to its stale agent and model`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(twoModelCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        model: ref,
        noReply: true,
        parts: [{ type: "text", text: "typed prompt" }],
      })
      yield* llm.text("typed answer")
      yield* prompt.loop({ sessionID: chat.id })
      const chosen = yield* sessions.get(chat.id)

      yield* prompt.prompt({ sessionID: chat.id, agent: "plan", model: other, noReply: true, parts: [...parts] })
      const after = yield* sessions.get(chat.id)
      expect([after.agent, after.model]).toEqual([chosen.agent, chosen.model])
      yield* llm.text("notice answer")

      const result = yield* prompt.loop({ sessionID: chat.id })

      expect(result.info.role === "assistant" && [result.info.agent, result.info.modelID]).toEqual(["build", ref.modelID])
      const hits = yield* llm.hits
      expect(hits.map((hit) => (hit.body as { model?: string }).model)).toEqual([ref.modelID, ref.modelID])
      const body = JSON.stringify(hits[1]?.body)
      for (const part of parts) expect(body).toContain(JSON.stringify(part.text).slice(1, -1))
    }),
  )
}

for (const [what, parts] of [
  ["a delivery with a notice's head but another call", [deliveredPart("vibeterm_prompt_session", "go on")]],
  ["a prompt that opens with a pasted notice", [{ type: "text" as const, text: ownNotice.text }]],
  ["a prompt with a mark left from another text", [{ ...ownNotice, text: "go on" }]],
  ["a prompt in front of a notice", [{ type: "text" as const, text: "go on" }, ownNotice]],
  ["a prompt behind a delivered notice", [deliveredPart("vibeterm_bash_exit", "delivered notice"), { type: "text" as const, text: "go on" }]],
] as const) it.instance(`${what} still chooses the session's profile`, () =>
  Effect.gen(function* () {
    yield* useServerConfig(twoModelCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    const queue = (agent: string, input: readonly { type: "text"; text: string }[]) =>
      prompt.prompt({ sessionID: chat.id, agent, model: ref, noReply: true, parts: [...input] })
    yield* queue("build", [{ type: "text", text: "typed prompt" }])
    yield* queue("plan", parts)
    expect((yield* sessions.get(chat.id)).agent).toBe("plan")
  }),
)

for (const [typed, delivered] of [
  [{ agent: "build", model: ref }, { agent: "plan", model: other }],
  [{ agent: "plan", model: other }, { agent: "build", model: ref }],
] as const) {
  it.instance(`a delivered prompt runs on its own ${delivered.model.modelID} though the person last typed ${typed.model.modelID}`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(twoModelCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* prompt.prompt({ sessionID: chat.id, ...typed, noReply: true, parts: [{ type: "text", text: "typed prompt" }] })
      yield* llm.text("typed answer")
      yield* prompt.loop({ sessionID: chat.id })
      const text = "delivered prompt"
      yield* prompt.prompt({
        sessionID: chat.id,
        ...delivered,
        noReply: true,
        parts: [{ type: "text", text, metadata: { vibeterm: { schema: 1, provenance: { modelText: text } } } }],
      })
      yield* llm.text("delivered answer")

      const result = yield* prompt.loop({ sessionID: chat.id })

      expect(result.info.role === "assistant" && [result.info.agent, result.info.modelID]).toEqual([
        delivered.agent,
        delivered.model.modelID,
      ])
      expect((yield* llm.hits).map((hit) => (hit.body as { model?: string }).model)).toEqual([
        typed.model.modelID,
        delivered.model.modelID,
      ])
    }),
  )
}

for (const [typed, chosen] of [
  [{ agent: "build", model: ref }, { agent: "plan", model: other }],
  [{ agent: "plan", model: other }, { agent: "build", model: ref }],
] as const) {
  it.instance(`a plain delivery follows the session's chosen ${chosen.model.modelID}, not its ${typed.model.modelID} stamp`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(twoModelCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const delivery = (text: string) => [
        { type: "text" as const, text, metadata: { vibeterm: { schema: 1, provenance: { modelText: text } } } },
      ]
      yield* prompt.prompt({ sessionID: chat.id, ...typed, noReply: true, parts: [{ type: "text", text: "typed prompt" }] })
      yield* llm.text("typed answer")
      yield* prompt.loop({ sessionID: chat.id })
      yield* prompt.prompt({ sessionID: chat.id, ...typed, noReply: true, parts: delivery("plain delivery") })
      yield* prompt.prompt({ sessionID: chat.id, ...chosen, noReply: true, parts: delivery("explicit delivery") })
      yield* llm.text("both answered")

      const result = yield* prompt.loop({ sessionID: chat.id })

      expect((yield* llm.hits).map((hit) => (hit.body as { model?: string }).model)).toEqual([
        typed.model.modelID,
        chosen.model.modelID,
      ])
      const body = JSON.stringify((yield* llm.hits)[1]?.body)
      for (const text of ["plain delivery", "explicit delivery"]) expect(body).toContain(text)
      expect(result.info.role === "assistant" && [result.info.agent, result.info.modelID]).toEqual([
        chosen.agent,
        chosen.model.modelID,
      ])
    }),
  )
}

it.instance("a subagent whose prompts all come from OMO takes its profile from them, and a later notice never moves it", () =>
  Effect.gen(function* () {
    yield* useServerConfig(twoModelCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    // A task child: OMO creates it and sends every prompt, each marked as its own (m4max, ses_d6f081250ffe).
    const child = yield* sessions.create({ title: "Task child" })
    expect((yield* sessions.get(child.id)).agent).toBeUndefined()

    yield* prompt.prompt({
      sessionID: child.id,
      agent: "plan",
      model: ref,
      noReply: true,
      parts: [{ type: "text", text: "1. TASK: the work\n<!-- OMO_INTERNAL_INITIATOR -->" }],
    })

    // Without an agent on its row, a plain delivery to the child was refused as a first prompt into a non-empty
    // history (model-unroutable).
    expect(yield* sessions.get(child.id)).toMatchObject({ agent: "plan", model: { id: ref.modelID, providerID: ref.providerID } })

    yield* prompt.prompt({
      sessionID: child.id,
      agent: "build",
      model: other,
      noReply: true,
      parts: [{ type: "text", text: "a stale notice\n<!-- OMO_INTERNAL_INITIATOR -->" }],
    })

    expect(yield* sessions.get(child.id)).toMatchObject({ agent: "plan", model: { id: ref.modelID } })
  }),
)

it.instance("a one-turn delivery runs on its own profile, then a notice's tool chain and a plain delivery run on the session's", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(twoModelCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      title: "Pinned",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", model: ref, noReply: true, parts: [{ type: "text", text: "typed prompt" }] })
    yield* llm.text("typed answer")
    yield* prompt.loop({ sessionID: chat.id })
    const text = "one-turn delivery"
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      model: ref,
      promptOptions: { agent: "plan", model: other },
      noReply: true,
      parts: [{ type: "text", text, metadata: { vibeterm: { schema: 1, provenance: { modelText: text } } } }],
    })
    yield* llm.text("one-turn answer")

    const once = yield* prompt.loop({ sessionID: chat.id })

    expect(once.info.role === "assistant" && [once.info.agent, once.info.modelID]).toEqual(["plan", other.modelID])
    expect(yield* sessions.get(chat.id)).toMatchObject({ agent: "build", model: { id: ref.modelID } })
    // OMO copies the newest stamp it sees, here the one-turn profile.
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "plan",
      model: other,
      noReply: true,
      parts: [{ type: "text", text: "omo notice\n<!-- OMO_INTERNAL_INITIATOR -->" }],
    })
    yield* llm.tool("first", { value: "first" })
    yield* llm.text("notice answered")

    const result = yield* prompt.loop({ sessionID: chat.id })

    expect((yield* llm.hits).map((hit) => (hit.body as { model?: string }).model)).toEqual([
      ref.modelID,
      other.modelID,
      ref.modelID,
      ref.modelID,
    ])
    expect(result.info.role === "assistant" && [result.info.agent, result.info.modelID]).toEqual(["build", ref.modelID])
    expect(yield* sessions.get(chat.id)).toMatchObject({ agent: "build", model: { id: ref.modelID } })

    // The inbox stamps a plain delivery from the session row.
    const plain = "plain delivery"
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      model: ref,
      noReply: true,
      parts: [{ type: "text", text: plain, metadata: { vibeterm: { schema: 1, provenance: { modelText: plain } } } }],
    })
    yield* llm.text("plain answered")

    const delivered = yield* prompt.loop({ sessionID: chat.id })

    expect(delivered.info.role === "assistant" && [delivered.info.agent, delivered.info.modelID]).toEqual(["build", ref.modelID])
    expect((yield* llm.hits).at(-1)?.body).toMatchObject({ model: ref.modelID })
  }),
)

it.instance("a pending automatic compaction runs and continues on the session's chosen profile, not its stamp", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(twoModelCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const compaction = yield* SessionCompaction.Service
    const chat = yield* sessions.create({
      title: "Pinned",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* prompt.prompt({ sessionID: chat.id, agent: "plan", model: ref, noReply: true, parts: [{ type: "text", text: "work" }] })
    yield* llm.text("worked")
    yield* prompt.loop({ sessionID: chat.id })
    yield* compaction.create({ sessionID: chat.id, agent: "plan", model: ref, auto: true })
    yield* sessions.setAgentModel({
      sessionID: chat.id,
      agent: "build",
      model: { id: other.modelID, providerID: other.providerID, variant: "default" },
      time: Date.now(),
    })
    yield* llm.text("summary")
    yield* llm.text("continued")

    const result = yield* prompt.loop({ sessionID: chat.id })

    expect((yield* llm.hits).map((hit) => (hit.body as { model?: string }).model)).toEqual([
      "test-model",
      "other-model",
      "other-model",
    ])
    const stored = yield* sessions.messages({ sessionID: chat.id })
    const summary = stored.find(({ info }) => info.role === "assistant" && info.summary)?.info
    expect(summary?.role === "assistant" && summary.modelID).toBe(other.modelID)
    expect(result.info.role === "assistant" && [result.info.agent, result.info.modelID]).toEqual(["build", "other-model"])
  }),
)

// Only a linked turn's continuation runs on another route than the session row's. An ordinary one still tells a
// machine turn's tool chain which profile it started on once the summary took every typed prompt out of view.
it.instance("after a compaction that kept no prompt, a notice's tool chain stays on its model when a person picks another", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({ ...twoModelCfg(url), compaction: { tail_turns: 0 } }))
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const compaction = yield* SessionCompaction.Service
    const chat = yield* sessions.create({ title: "Pinned", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", model: ref, noReply: true, parts: [{ type: "text", text: "work" }] })
    yield* llm.text("worked")
    yield* prompt.loop({ sessionID: chat.id })
    yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: true })
    yield* llm.text("summary")
    yield* llm.text("continued")
    yield* prompt.loop({ sessionID: chat.id })
    const gate = yield* Deferred.make<void>()
    yield* llm.push(
      reply().tool("first", { value: "a" }).wait(deferredAsPromise(gate)),
      reply().text("notice answered").stop(),
      reply().text("typed answered").stop(),
    )
    yield* prompt.prompt({
      sessionID: chat.id, agent: "build", model: ref, noReply: true,
      parts: [{ type: "text", text: "omo notice\n<!-- OMO_INTERNAL_INITIATOR -->" }],
    })
    const turn = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
    yield* llm.wait(4)
    const typed = MessageID.ascending()
    const answer = yield* prompt.prompt({ ...queuedPrompt(chat.id, typed, "typed on the other model"), model: other })
      .pipe(Effect.forkChild)
    yield* stored(chat.id, typed)
    expect(yield* sessions.get(chat.id)).toMatchObject({ model: { id: other.modelID } })
    yield* Deferred.succeed(gate, void 0)

    const exits = yield* Effect.all([Fiber.await(turn), Fiber.await(answer)])

    expect(exits.every(Exit.isSuccess)).toBe(true)
    expect((yield* llm.hits).map((hit) => (hit.body as { model?: string }).model)).toEqual([
      ref.modelID, ref.modelID, ref.modelID, ref.modelID, ref.modelID, other.modelID,
    ])
    const inputs = (yield* llm.inputs).map((body) => JSON.stringify(body))
    expect(inputs[4]).not.toContain("typed on the other model")
    expect(inputs[5]).toContain("typed on the other model")
  }),
  30_000,
)

it.instance("persists the original HEIC and never sends raw HEIC to the model", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => {
      const config = providerCfg(url)
      const provider = config.provider.test
      return {
        provider: {
          test: {
            ...provider,
            models: {
              "test-model": {
                ...provider.models["test-model"],
                attachment: true,
                modalities: { input: ["text", "image"], output: ["text"] },
              },
            },
          },
        },
      }
    })
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Image attachments" })
    // Synthetic gradient and solid-color JPEG generated with ImageMagick.
    const heic = [
      "AAAAHGZ0eXBoZWl4AAAAAG1pZjFoZWl4bWlhZgAAAWhtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAA",
      "ACJpbG9jAAAAAERAAAEAAQAAAAABjAABAAAAAAAAADIAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAA5waXRt",
      "AAAAAAABAAAA6GlwcnAAAADJaXBjbwAAAHVodmNDAQQIAAAAAAAAAAAAHvAA/P38/AAADwNgAAEAF0ABDAH//wQIAAADAJm4AAAD",
      "AAAeugJAYQABACpCAQEECAAAAwCZuAAAAwAAHqAggQRSlurkprm4CGgwIAAAAwMgAAADACFiAAEABkQBwXPAiQAAABRpc3BlAAAA",
      "AAAAAEAAAABAAAAAKGNsYXAAAAAgAAAAAQAAACAAAAAB////4AAAAAL////gAAAAAgAAABBwaXhpAAAAAAMMDAwAAAAXaXBtYQAA",
      "AAAAAAABAAEEgQIEgwAAADptZGF0AAAALigBrxOA9UVt2t28fJB8F9P/ln1jXPt36EW7FFQvwyO44Uk+8Hm5P+Ax/7jURfw=",
    ].join("")
    const jpeg = [
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8Q",
      "EBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ",
      "EBAQEBAQEBD/wAARCAAQABADAREAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QA",
      "FgEBAQEAAAAAAAAAAAAAAAAAAAYJ/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8Anu1TQ4AAD//Z",
    ].join("")
    const files = [
      { type: "file", mime: "image/heic", filename: "gradient.heic", url: `data:image/heic;base64,${heic}` },
      { type: "file", mime: "image/jpeg", filename: "blue.jpg", url: `data:image/jpeg;base64,${jpeg}` },
    ] as const

    yield* llm.text("ok")
    const result = yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [...files] })

    const messages = yield* sessions.messages({ sessionID: chat.id })
    const stored = messages.find((message) => message.info.role === "user")
    expect(
      stored?.parts.map(
        (part) =>
          part.type === "file" && {
            type: part.type,
            mime: part.mime,
            filename: part.filename,
            url: part.url,
          },
      ),
    ).toEqual([...files])
    expect(result.info).toMatchObject({ role: "assistant", finish: "stop" })
    const hits = yield* llm.hits
    expect(hits).toHaveLength(1)
    const body = JSON.stringify(hits[0]?.body)
    const images = body.match(/data:image\/jpeg;base64,[A-Za-z0-9+/=]+/g) ?? []
    expect(images.at(-1)).toBe(files[1].url)
    expect(body).not.toContain(heic)
    if (images.length === 1) {
      expect(body).toContain(files[0].filename)
    } else {
      expect(images).toHaveLength(2)
      expect(images[0]).toStartWith("data:image/jpeg;base64,/9j/")
      expect(images[0]).not.toBe(files[1].url)
    }
  }),
)

// 2026-11-25: one data:text/markdown upload was sent to Anthropic as a file part, which it rejects, and the part
// replayed from history so every later turn of the session failed.
it.instance("sends a textual attachment as text on its turn and on every replay", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Markdown attachment" })
    const markdown = "# Audit\n\nmarkdown-body-4c1e"
    const file = {
      type: "file",
      mime: "text/markdown",
      filename: "audit.md",
      url: `data:text/markdown;base64,${Buffer.from(markdown).toString("base64")}`,
    } as const

    yield* llm.text("first")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "read this" }, file] })
    yield* llm.text("second")
    const second = yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "again" }] })

    expect(second.info).toMatchObject({ role: "assistant", finish: "stop" })
    const history = yield* sessions.messages({ sessionID: chat.id })
    const stored = history.find((message) => message.info.role === "user")
    expect(stored?.parts.find((part) => part.type === "file")).toMatchObject({ mime: "text/markdown", url: file.url })
    // Anthropic accepts only image/*, application/pdf and text/plain files, so no replayed turn may carry this one.
    const providers = yield* ProviderSvc.Service
    const replayed = yield* MessageV2.toModelMessagesEffect(history, yield* providers.getModel(ProviderV2.ID.make("test"), ModelV2.ID.make("test-model")))
    expect(
      replayed.flatMap((message): unknown[] => (Array.isArray(message.content) ? message.content : [])),
    ).not.toContainEqual(expect.objectContaining({ type: "file", mediaType: "text/markdown" }))
    const hits = yield* llm.hits
    expect(hits).toHaveLength(2)
    for (const hit of hits) {
      const body = JSON.stringify(hit.body)
      expect(body.split("markdown-body-4c1e").length - 1).toBe(1)
      expect(body).not.toContain("text/markdown")
    }
  }),
  15_000,
)

noLLMServer.instance(
  "rejects a corrupt JPEG before storing the user's prompt",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({})

      const error = yield* prompt
        .prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "file", mime: "image/jpeg", filename: "broken.jpg", url: "data:image/jpeg;base64,/9j/" }],
        })
        .pipe(Effect.flip)

      expect(error).toBeInstanceOf(Image.DecodeError)
      expect(yield* sessions.messages({ sessionID: chat.id })).toEqual([])
    }),
  { config: cfg },
)

withMcpInstructions.instance(
  "loop includes MCP instructions in model system context",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.hang
      yield* user(chat.id, "hello")

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* awaitWithTimeout(llm.wait(1), "timed out waiting for MCP instruction request", "10 seconds")

      const hits = yield* llm.hits
      const body = JSON.stringify(hits[0]?.body)
      expect(body).toContain('<server name=\\"guide-server\\">')
      expect(body).toContain("Use lookup before mutate.")
      yield* Fiber.interrupt(fiber)
    }),
  15_000,
)

it.instance("legacy prompt emits message events without session.next events", () =>
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      title: "Pinned",
      agent: "plan",
      model: { providerID: ProviderV2.ID.make("old"), id: ModelV2.ID.make("old-model") },
    })
    const seen: string[] = []
    const off = yield* events.listen((event) => {
      seen.push(event.type)
      return Effect.void
    })

    const first = yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      model: ref,
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })
    const second = yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "again" }],
    })
    yield* off

    expect(first.info.role).toBe("user")
    expect(second.info.role).toBe("user")
    if (first.info.role === "user" && second.info.role === "user") {
      expect(first.info.model).toEqual(ref)
      expect(second.info.model).toEqual(ref)
    }
    expect(yield* sessions.get(chat.id)).toMatchObject({
      agent: "build",
      model: { providerID: ref.providerID, id: ref.modelID },
    })
    expect(seen).toContain(Session.Event.Updated.type)
    expect(seen).toContain(MessageV2.Event.Updated.type)
    expect(seen).toContain(MessageV2.Event.PartUpdated.type)
    expect(seen.filter((type) => type.startsWith("session.next."))).toEqual([])
  }),
)

it.instance("loop surfaces content-filter finishes as session errors", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const events = yield* EventV2Bridge.Service
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    const errors: NonNullable<SessionV1.Assistant["error"]>[] = []
    const expected = {
      name: "ContentFilterError",
      data: { message: "The response was blocked by the provider's content filter" },
    } satisfies NonNullable<SessionV1.Assistant["error"]>
    const off = yield* events.listen((event) => {
      if (event.type !== Session.Event.Error.type) return Effect.void
      const data = event.data as typeof Session.Event.Error.data.Type
      if (data.sessionID === chat.id && data.error) errors.push(data.error)
      return Effect.void
    })

    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })
    yield* llm.push(reply().text("partial response").contentFilter())

    const result = yield* prompt.loop({ sessionID: chat.id })
    const stored = yield* MessageV2.get({ sessionID: chat.id, messageID: result.info.id })
    yield* off

    expect(yield* llm.hits).toHaveLength(1)
    expect(result.info.role).toBe("assistant")
    expect(stored.info.role).toBe("assistant")
    if (result.info.role === "assistant" && stored.info.role === "assistant") {
      expect(result.info.finish).toBe("content-filter")
      expect(result.info.error).toEqual(expected)
      expect(stored.info.error).toEqual(result.info.error)
      expect(errors).toContainEqual(expected)
    }
    expect(result.parts).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "text", text: "partial response" })]),
    )
  }),
)

it.instance("loop stops provider overflow instead of auto-compacting when disabled", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({
      ...providerCfg(url),
      compaction: { auto: false },
    }))
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })

    yield* llm.error(413, { error: { message: "request entity too large" } })
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })

    const result = yield* prompt.loop({ sessionID: chat.id })
    const messages = yield* sessions.messages({ sessionID: chat.id })

    expect(result.info.role).toBe("assistant")
    if (result.info.role === "assistant") {
      expect(result.info.error?.name).toBe("ContextOverflowError")
      expect(result.info.finish).toBe("error")
    }
    expect(messages.some((message) => message.parts.some((part) => part.type === "compaction"))).toBe(false)
  }),
)

noLLMServer.instance.skip(
  "prompt emits v2 prompted and synthetic events (v2 projector disabled)",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [
          { type: "text", text: "hello v2" },
          {
            type: "file",
            mime: "text/plain",
            filename: "note.txt",
            url: "data:text/plain;base64,bm90ZSBjb250ZW50",
          },
        ],
      })

      const messages = yield* SessionV2.Service.use((session) => session.messages({ sessionID: chat.id })).pipe(
        Effect.provide(
          LayerNode.compile(SessionV2.node, [
            [SessionExecution.node, SessionExecution.noopLayer],
            [LocationServiceMap.node, locationServiceMapLayer],
          ]),
        ),
      )
      const { db } = yield* Database.Service
      const row = yield* db
        .select()
        .from(SessionMessageTable)
        .where(eq(SessionMessageTable.session_id, chat.id))
        .get()
        .pipe(Effect.orDie)
      expect(messages.find((message) => message.type === "user")).toMatchObject({ type: "user", text: "hello v2" })
      expect(typeof row?.data.time.created).toBe("number")
      expect(messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "synthetic", text: expect.stringContaining("Called the Read tool") }),
          expect.objectContaining({ type: "synthetic", text: "note content" }),
        ]),
      )
    }),
  { config: cfg },
)

it.instance("static loop returns assistant text through local provider", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({
      title: "Prompt provider",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })

    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })

    yield* llm.text("world")

    const result = yield* prompt.loop({ sessionID: session.id })
    expect(result.info.role).toBe("assistant")
    expect(result.parts.some((part) => part.type === "text" && part.text === "world")).toBe(true)
    expect(yield* llm.hits).toHaveLength(1)
    expect(yield* llm.pending).toBe(0)
  }),
)

it.instance("static loop consumes queued replies across turns", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({
      title: "Prompt provider turns",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })

    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello one" }],
    })

    yield* llm.text("world one")

    const first = yield* prompt.loop({ sessionID: session.id })
    expect(first.info.role).toBe("assistant")
    expect(first.parts.some((part) => part.type === "text" && part.text === "world one")).toBe(true)

    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello two" }],
    })

    yield* llm.text("world two")

    const second = yield* prompt.loop({ sessionID: session.id })
    expect(second.info.role).toBe("assistant")
    expect(second.parts.some((part) => part.type === "text" && part.text === "world two")).toBe(true)

    expect(yield* llm.hits).toHaveLength(2)
    expect(yield* llm.pending).toBe(0)
  }),
)

const userOn = Effect.fn("test.userOn")(function* (sessionID: SessionID, text: string, model: typeof ref) {
  const msg = yield* user(sessionID, text)
  const session = yield* Session.Service
  return yield* session.updateMessage({ ...msg, model })
})

const unservedModel = { providerID: ref.providerID, modelID: ModelV2.ID.make("unserved-model") }

it.instance("a queued prompt on an unresolvable model fails visibly and the queue moves on", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({
      title: "Unresolvable queued prompt",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    const unserved = yield* userOn(session.id, "continue", unservedModel)
    const served = yield* user(session.id, "real work")
    yield* llm.text("done")

    const result = yield* prompt.loop({ sessionID: session.id })

    expect(result.info.role === "assistant" ? result.info.parentID : undefined).toBe(served.id)
    expect(result.parts.some((part) => part.type === "text" && part.text === "done")).toBe(true)
    const failed = (yield* sessions.messages({ sessionID: session.id })).find(
      (msg) => msg.info.role === "assistant" && msg.info.parentID === unserved.id,
    )?.info
    expect(failed?.role === "assistant" ? failed.finish : undefined).toBe("error")
    expect(JSON.stringify(failed?.role === "assistant" ? failed.error : undefined)).toContain(
      "Model not found: test/unserved-model",
    )
    expect(yield* llm.hits).toHaveLength(1)
  }),
)

it.instance("a lone prompt on an unresolvable model ends the turn with its error instead of dying", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({ title: "Unresolvable lone prompt" })
    const unserved = yield* userOn(session.id, "continue", unservedModel)

    const result = yield* prompt.loop({ sessionID: session.id })
    const again = yield* prompt.loop({ sessionID: session.id })

    expect(result.info.role === "assistant" ? result.info.parentID : undefined).toBe(unserved.id)
    expect(result.info.role === "assistant" ? result.info.finish : undefined).toBe("error")
    expect(again.info.id).toBe(result.info.id)
    expect(yield* llm.hits).toHaveLength(0)
  }),
)

it.instance("loop continues when finish is tool-calls", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({
      title: "Pinned",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })
    yield* llm.tool("first", { value: "first" })
    yield* llm.text("second")

    const result = yield* prompt.loop({ sessionID: session.id })
    expect(yield* llm.calls).toBe(2)
    expect(result.info.role).toBe("assistant")
    if (result.info.role === "assistant") {
      expect(result.parts.some((part) => part.type === "text" && part.text === "second")).toBe(true)
      expect(result.info.finish).toBe("stop")
    }
  }),
)

it.instance("loop continues when finish is unknown", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({
      title: "Pinned",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })
    yield* llm.push(reply())
    yield* llm.text("second")

    const result = yield* prompt.loop({ sessionID: session.id })
    expect(yield* llm.calls).toBe(2)
    expect(result.info.role).toBe("assistant")
    if (result.info.role === "assistant") {
      expect(result.parts.some((part) => part.type === "text" && part.text === "second")).toBe(true)
      expect(result.info.finish).toBe("stop")
    }
  }),
)

it.instance("glob tool keeps instance context during prompt runs", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({
      title: "Glob context",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    const file = path.join(dir, "probe.txt")
    yield* writeText(file, "probe")

    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "find text files" }],
    })
    yield* llm.tool("glob", { pattern: "**/*.txt" })
    yield* llm.text("done")

    const result = yield* prompt.loop({ sessionID: session.id })
    expect(result.info.role).toBe("assistant")

    const msgs = yield* MessageV2.filterCompactedEffect(session.id)
    const tool = msgs
      .flatMap((msg) => msg.parts)
      .find(
        (part): part is CompletedToolPart =>
          part.type === "tool" && part.tool === "glob" && part.state.status === "completed",
      )
    if (!tool) return

    expect(tool.state.output).toContain(file)
    expect(tool.state.output).not.toContain("No context found for instance")
    expect(result.parts.some((part) => part.type === "text" && part.text === "done")).toBe(true)
  }),
)

it.instance("loop continues when finish is stop but assistant has tool parts", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({
      title: "Pinned",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })
    yield* llm.push(reply().tool("first", { value: "first" }).stop())
    yield* llm.text("second")

    const result = yield* prompt.loop({ sessionID: session.id })
    expect(yield* llm.calls).toBe(2)
    expect(result.info.role).toBe("assistant")
    if (result.info.role === "assistant") {
      expect(result.parts.some((part) => part.type === "text" && part.text === "second")).toBe(true)
      expect(result.info.finish).toBe("stop")
    }
  }),
)

it.instance("failed subtask preserves metadata on error tool state", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({
      ...providerCfg(url),
      agent: {
        general: {
          model: "test/missing-model",
        },
      },
    }))
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    yield* llm.tool("task", {
      description: "inspect bug",
      prompt: "look into the cache key path",
      subagent_type: "general",
    })
    yield* llm.text("done")
    const msg = yield* user(chat.id, "hello")
    yield* addSubtask(chat.id, msg.id)

    const result = yield* prompt.loop({ sessionID: chat.id })
    expect(result.info.role).toBe("assistant")
    expect(yield* llm.calls).toBe(2)

    const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
    const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
    expect(taskMsg?.info.role).toBe("assistant")
    if (!taskMsg || taskMsg.info.role !== "assistant") return

    const tool = errorTool(taskMsg.parts)
    if (!tool) return

    expect(tool.state.error).toContain("Tool execution failed")
    expect(tool.state.metadata).toBeDefined()
    expect(tool.state.metadata?.sessionId).toBeDefined()
    expect(tool.state.metadata?.model).toEqual({
      providerID: ProviderV2.ID.make("test"),
      modelID: ModelV2.ID.make("missing-model"),
    })
  }),
)

// A command or a /compact stored while a step runs waits until a step answers its own message, and the waiting ones run in
// the order they were stored. The loop used to take only tasks stored after its newest finished step, newest first: a
// /compact that ran first finished a summary newer than a command stored before it, and that command never ran.
const isSummaryHit = (hit: { readonly body: Record<string, unknown> }) => JSON.stringify(hit.body).includes("context summarization agent")
const notSummaryHit = (hit: { readonly body: Record<string, unknown> }) => !isSummaryHit(hit)

/** A turn whose first step is held at `gate` and calls a tool; `stored` runs while it is held. */
const heldTurn = Effect.fn("test.heldTurn")(function* (
  step: ReturnType<typeof reply> = reply().tool("glob", { pattern: "**/*.txt" }),
  config: (url: string) => Partial<ConfigV1.Info> = twoModelCfg,
) {
  const { llm } = yield* useServerConfig(config)
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const compaction = yield* SessionCompaction.Service
  const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
  const gate = yield* Deferred.make<void>()
  yield* Effect.addFinalizer(() => Deferred.succeed(gate, undefined))
  yield* llm.pushMatch(notSummaryHit, step.wait(deferredAsPromise(gate)))
  const turnID = MessageID.ascending()
  const turn = yield* prompt.prompt(queuedPrompt(chat.id, turnID, "work")).pipe(Effect.forkChild)
  yield* llm.wait(1)
  // One with a name also asks for a summary of its output, in a message of its own.
  const command = Effect.fn("test.command")(function* (model = ref, name: string | undefined = "inspect") {
    const messageID = MessageID.ascending()
    const fiber = yield* prompt.prompt({ sessionID: chat.id, messageID, agent: "build", model: ref,
      parts: [{ type: "subtask", agent: "general", description: "inspect", ...(name && { command: name }), prompt: "look into the cache key path", model }],
    }).pipe(Effect.forkChild)
    yield* pollWithTimeout(sessions.messages({ sessionID: chat.id }).pipe(Effect.map((messages) =>
      messages.some(({ info }) => info.id === messageID) ? true : undefined)), "the subtask command was never stored")
    return { messageID, fiber }
  })
  const compact = compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
  const release = Deferred.succeed(gate, undefined)
  const messages = sessions.messages({ sessionID: chat.id })
  return { llm, prompt, sessions, chat, turn, turnID, command, compact, release, messages }
})

/** The steps that ran a stored subtask command: the ones with its `task` tool call. */
const subtaskSteps = (messages: readonly SessionV1.WithParts[]) => messages.flatMap(({ info, parts }) =>
  info.role === "assistant" && parts.some((part) => part.type === "tool" && part.tool === "task") ? [info] : [])

for (const order of [["subtask", "compact"], ["compact", "subtask"]] as const) {
  it.instance(`a subtask command and a /compact stored during a step, ${order.join(" then ")}, both run once`, () =>
    Effect.gen(function* () {
      const { llm, turn, command, compact, release, messages } = yield* heldTurn()
      yield* llm.pushMatch(isSummaryHit, reply().text("the summary"))
      for (const n of [1, 2, 3, 4, 5]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
      let stored: Effect.Success<ReturnType<typeof command>> | undefined
      for (const task of order) {
        if (task === "compact") yield* compact
        else stored = yield* command()
      }
      yield* release
      yield* awaitWithTimeout(Fiber.join(turn), "the running turn never answered", "20 seconds")
      const answer = yield* awaitWithTimeout(Fiber.join(stored!.fiber), "the subtask command's caller got no answer", "20 seconds")
      const all = yield* messages
      const steps = subtaskSteps(all)
      expect(steps.map((step) => step.parentID)).toEqual([stored!.messageID])
      expect(all.filter(({ info }) => info.role === "assistant" && info.summary && info.finish && !info.error)).toHaveLength(1)
      expect(answer.info.role).toBe("assistant")
      expect(MessageV2.isAfter(answer.info, steps[0])).toBe(true)
    }),
    { git: true },
    30_000,
  )
}

it.instance("a subtask command stored before a /compact whose summary fails still runs once, and neither is tried again", () =>
  Effect.gen(function* () {
    const { llm, turn, command, compact, release, messages } = yield* heldTurn()
    for (let i = 0; i < 4; i++) yield* llm.pushMatch(isSummaryHit, httpError(400, { error: { message: "summary refused" } }))
    for (const n of [1, 2, 3, 4, 5]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    const stored = yield* command()
    yield* compact
    yield* release
    yield* awaitWithTimeout(Fiber.join(turn), "the running turn never answered", "20 seconds")
    const answer = yield* awaitWithTimeout(Fiber.join(stored.fiber), "the subtask command's caller got no answer", "20 seconds")
    const all = yield* messages
    expect(subtaskSteps(all).map((step) => step.parentID)).toEqual([stored.messageID])
    // The two tries of one compaction.
    expect((yield* llm.hits).filter(isSummaryHit)).toHaveLength(2)
    expect(all.filter(({ info }) => info.role === "assistant" && info.summary)).toHaveLength(1)
    expect(answer.info.role).toBe("assistant")
    expect(MessageV2.isAfter(answer.info, subtaskSteps(all)[0])).toBe(true)
  }),
  { git: true },
  30_000,
)

it.instance("two subtask commands and a /compact stored during a step each run once, and both callers get the answer after both", () =>
  Effect.gen(function* () {
    const { llm, turn, command, compact, release, messages } = yield* heldTurn()
    yield* llm.pushMatch(isSummaryHit, reply().text("the summary"))
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    const first = yield* command()
    yield* compact
    const second = yield* command()
    yield* release
    yield* awaitWithTimeout(Fiber.join(turn), "the running turn never answered", "20 seconds")
    const answers = [
      yield* awaitWithTimeout(Fiber.join(first.fiber), "the first command's caller got no answer", "20 seconds"),
      yield* awaitWithTimeout(Fiber.join(second.fiber), "the second command's caller got no answer", "20 seconds"),
    ]
    const steps = subtaskSteps(yield* messages)
    expect(steps.map((step) => step.parentID)).toEqual([first.messageID, second.messageID])
    for (const answer of answers) {
      expect(answer.info.role).toBe("assistant")
      for (const step of steps) expect(MessageV2.isAfter(answer.info, step)).toBe(true)
    }
  }),
  { git: true },
  30_000,
)

// A compaction can run with messages stored after its request: a command that waits behind it, or one that ran before an
// automatic one. The history is cut at the request, so those stay anyway, and the kept tail must not start at one of them:
// the reader has passed it before it looks for the cut, and the whole session would come back.
it.instance("a /compact with a command behind it, after a step larger than the kept tail, still cuts the history", () =>
  Effect.gen(function* () {
    const large = "a finding of the large step. "
    const { llm, chat, turn, turnID, command, compact, release, messages } =
      yield* heldTurn(reply().text(large.repeat(3_000)).tool("glob", { pattern: "**/*.txt" }))
    yield* llm.pushMatch(isSummaryHit, reply().text("the summary"))
    for (const n of [1, 2, 3, 4, 5]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    yield* compact
    const stored = yield* command()
    yield* release
    yield* awaitWithTimeout(Fiber.join(turn), "the running turn never answered", "20 seconds")
    yield* awaitWithTimeout(Fiber.join(stored.fiber), "the subtask command's caller got no answer", "20 seconds")
    expect(subtaskSteps(yield* messages).map((step) => step.parentID)).toEqual([stored.messageID])
    const active = yield* MessageV2.filterCompactedEffect(chat.id)
    expect(active.some(({ info }) => info.id === turnID)).toBe(false)
    expect(active.some(({ info }) => info.id === stored.messageID)).toBe(true)
    const hits = yield* llm.hits
    const summary = hits.findIndex(isSummaryHit)
    expect(JSON.stringify(hits[summary]?.body)).toContain(large)
    expect(hits.length).toBeGreaterThan(summary + 1)
    expect(hits.slice(summary + 1).filter((hit) => JSON.stringify(hit.body).includes(large))).toHaveLength(0)
  }),
  { git: true },
  30_000,
)

it.instance("an automatic compaction behind two commands with large answers still cuts the history", () =>
  Effect.gen(function* () {
    const { llm, chat, turn, turnID, command, release, messages } =
      yield* heldTurn(reply().tool("glob", { pattern: "**/*.txt" }).usage({ input: 97_000, output: 10 }))
    yield* llm.pushMatch(isSummaryHit, reply().text("the summary"))
    // Each fits the kept tail alone; the two together do not.
    for (const _ of [1, 2]) yield* llm.textMatch(notSummaryHit, "an answer of a command. ".repeat(1_700))
    for (const n of [1, 2, 3, 4, 5]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    const first = yield* command()
    const second = yield* command()
    yield* release
    yield* awaitWithTimeout(Fiber.join(turn), "the running turn never answered", "20 seconds")
    for (const { fiber } of [first, second]) yield* awaitWithTimeout(Fiber.join(fiber), "a command's caller got no answer", "20 seconds")
    expect(subtaskSteps(yield* messages).map((step) => step.parentID)).toEqual([first.messageID, second.messageID])
    expect((yield* llm.hits).filter(isSummaryHit)).toHaveLength(1)
    expect((yield* MessageV2.filterCompactedEffect(chat.id)).some(({ info }) => info.id === turnID)).toBe(false)
  }),
  { git: true },
  30_000,
)

/** Where each text first stands in what the model reads, a message at a time; -1 when it is not there. */
const readAt = (hit: { readonly body: Record<string, unknown> } | undefined, ...texts: string[]) => {
  const messages = requestMessages(JSON.stringify(hit?.body)).map((message) => JSON.stringify(message))
  return texts.map((text) => messages.findIndex((message) => message.includes(text)))
}
const commandText = "The following tool was executed by the user"
const commandResult = "what the command found"
const largeStep = "a finding of the large step. ".repeat(3_000)

// A command that waited runs before the compaction behind it, so its result is stored between the request and the summary,
// while the command itself can stay in the kept tail. The model has to read the command first and its result right behind
// it: a command that stands behind its own result looks undone, and the model runs it a second time.
for (const [name, options] of [
  ["a /compact that summarizes the command", { manual: true, kept: false }],
  ["a /compact that keeps the command", { manual: true, kept: true }],
  ["an automatic compaction that summarizes the command", { manual: false, kept: false }],
  ["an automatic compaction that keeps the command", { manual: false, kept: true }],
] as const) {
  it.instance(`the model reads a command before its result, and both behind the summary, after ${name}`, () =>
    Effect.gen(function* () {
      const step = reply()
      // Too large for the kept tail, which then starts at the command. A history that fits is summarized whole.
      if (options.kept) step.text(largeStep)
      step.tool("glob", { pattern: "**/*.txt" })
      if (!options.manual) step.usage({ input: 97_000, output: 10 })
      const { llm, prompt, chat, turn, command, compact, release, messages } = yield* heldTurn(step)
      yield* llm.pushMatch(isSummaryHit, reply().text("the summary").stop())
      yield* llm.textMatch(notSummaryHit, commandResult)
      for (const n of [1, 2, 3, 4]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
      const stored = yield* command()
      if (options.manual) yield* compact
      yield* release
      yield* awaitWithTimeout(Fiber.join(turn), "the running turn never answered", "20 seconds")
      yield* awaitWithTimeout(Fiber.join(stored.fiber), "the subtask command's caller got no answer", "20 seconds")
      yield* awaitWithTimeout(prompt.prompt(typedInput(chat.id, "the next prompt")), "the next prompt was never answered", "20 seconds")
      expect(subtaskSteps(yield* messages).map((step) => step.parentID)).toEqual([stored.messageID])
      const hits = yield* llm.hits
      const after = hits.slice(hits.findIndex(isSummaryHit) + 1)
      expect(after.length).toBeGreaterThan(1)
      for (const hit of after) {
        const [summary, asked, result] = readAt(hit, "the summary", commandText, commandResult)
        expect(result).toBeGreaterThan(summary)
        if (!options.kept) expect(asked).toBe(-1)
        else {
          expect(asked).toBeGreaterThan(summary)
          expect(result).toBeGreaterThan(asked)
        }
      }
      expect(readAt(after.at(-1), "the next prompt")).toEqual([requestMessages(JSON.stringify(after.at(-1)?.body)).length - 1])
    }),
    { git: true },
    30_000,
  )
}

// The command runs before the automatic compaction its step asked for. Its step answers the command, not the turn: the
// turn goes on after the summary on its own agent and model, not on the subtask's.
it.instance("a command stored during a step that fills the context runs first, and the turn goes on after the summary on its own profile", () =>
  Effect.gen(function* () {
    const { llm, turn, command, release, messages } = yield* heldTurn(reply().tool("glob", { pattern: "**/*.txt" }).usage({ input: 97_000, output: 10 }))
    yield* llm.pushMatch(isSummaryHit, reply().text("the summary"))
    for (const n of [1, 2, 3, 4, 5]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    const stored = yield* command(other)
    yield* release
    const result = yield* awaitWithTimeout(Fiber.join(turn), "the running turn never answered", "20 seconds")
    yield* awaitWithTimeout(Fiber.join(stored.fiber), "the subtask command's caller got no answer", "20 seconds")
    // The subtask runs on its own model and context; no step of the parent runs between the full step and the summary.
    const order = (yield* llm.hits).map((hit): string => isSummaryHit(hit) ? "summary" : hit.body.model === other.modelID ? "subtask" : "parent")
    expect(order.slice(0, order.indexOf("summary") + 1)).toEqual(["parent", ...order.slice(1, order.indexOf("summary")).map(() => "subtask"), "summary"])
    expect(order.indexOf("summary")).toBeGreaterThan(1)
    const all = yield* messages
    expect(subtaskSteps(all).map((step) => step.parentID)).toEqual([stored.messageID])
    const summary = all.find(({ info }) => info.role === "assistant" && info.summary)?.info
    expect(summary?.role === "assistant" && [summary.finish !== undefined, summary.error]).toEqual([true, undefined])
    const after = all.filter(({ info }) => info.role === "assistant" && !info.summary && summary && MessageV2.isAfter(info, summary))
    expect(after.length).toBeGreaterThan(0)
    for (const { info } of after) expect(info.role === "assistant" && [info.agent, info.modelID]).toEqual(["build", ref.modelID])
    expect(result.info.role === "assistant" && [result.info.agent, result.info.modelID]).toEqual(["build", ref.modelID])
  }),
  { git: true },
  30_000,
)

// A step the provider refuses as too large asks for an overflow compaction. A command stored while that request is in
// flight runs first, so its step is the newest; when the summary then fails, the error still goes to the refused prompt,
// stored once under it. The turn goes on to answer the command's output, and every caller of the run gets its final answer,
// as any caller of a run does: there is no answer per caller.
it.instance("a command stored during a step refused as too large runs once, and the refused prompt gets the error when the summary fails", () =>
  Effect.gen(function* () {
    const { llm, turn, turnID, command, release, messages } = yield* heldTurn()
    const refuse = yield* Deferred.make<void>()
    yield* Effect.addFinalizer(() => Deferred.succeed(refuse, undefined))
    yield* llm.pushMatch(notSummaryHit, httpError(413, tooLarge, deferredAsPromise(refuse)))
    yield* llm.pushMatch(isSummaryHit, httpError(401, loggedOut))
    for (const n of [1, 2, 3, 4, 5]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    yield* release
    yield* llm.wait(2)
    const stored = yield* command()
    yield* Deferred.succeed(refuse, undefined)
    const result = yield* awaitWithTimeout(Fiber.join(turn), "the running turn never answered", "20 seconds")
    yield* awaitWithTimeout(Fiber.join(stored.fiber), "the subtask command's caller got no answer", "20 seconds")
    const all = yield* messages
    const steps = subtaskSteps(all)
    expect(steps.map((step) => step.parentID)).toEqual([stored.messageID])
    expect(steps[0]?.error).toBeUndefined()
    const overflow = all.filter(({ info }) => info.role === "assistant" && !info.summary && info.error?.name === "ContextOverflowError")
    expect(overflow.map(({ info }) => info.role === "assistant" && info.parentID)).toEqual([turnID])
    expect(result.info.role).toBe("assistant")
    expect(MessageV2.isAfter(result.info, steps[0])).toBe(true)
  }),
  { git: true },
  30_000,
)

it.instance("a command stored during a step refused as too large runs once, and the refused prompt waits for the unpause when no summary can be written", () =>
  Effect.gen(function* () {
    const { llm, prompt, chat, turn, turnID, command, release, messages } = yield* heldTurn()
    const refuse = yield* Deferred.make<void>()
    yield* Effect.addFinalizer(() => Deferred.succeed(refuse, undefined))
    yield* llm.pushMatch(notSummaryHit, httpError(413, tooLarge, deferredAsPromise(refuse)))
    for (let i = 0; i < 2; i++) yield* llm.pushMatch(isSummaryHit, httpError(413, tooLarge))
    for (const n of [1, 2, 3, 4, 5]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    yield* release
    yield* llm.wait(2)
    const stored = yield* command()
    yield* Deferred.succeed(refuse, undefined)
    yield* waitForPause(chat.id)
    yield* awaitWithTimeout(Fiber.await(turn), "the paused turn's caller never returned", "20 seconds")
    yield* awaitWithTimeout(Fiber.await(stored.fiber), "the command's caller never returned", "20 seconds")
    expect((yield* llm.hits).filter(isSummaryHit)).toHaveLength(2)
    const before = yield* llm.calls

    yield* llm.pushMatch(isSummaryHit, reply().text("the summary").stop())
    yield* prompt.unpause({ sessionID: chat.id })
    yield* pollWithTimeout(messages.pipe(Effect.map((all) => {
      const summary = all.find(({ info }) => info.role === "assistant" && info.summary && info.finish === "stop")
      return summary && all.some(({ info }) => info.role === "assistant" && !info.summary && info.finish === "stop" && MessageV2.isAfter(info, summary.info)) || undefined
    })), "the turn was never answered after the unpause", "20 seconds")
    const all = yield* messages
    expect(subtaskSteps(all).map((step) => step.parentID)).toEqual([stored.messageID])
    expect(all.some(({ info }) => info.id === turnID)).toBe(true)
    // The summary that failed says why it did. The refused prompt has no error.
    expect(all.flatMap(({ info }) => (info.role === "assistant" && info.error ? [info.summary] : []))).toEqual([true])
    const sent = (yield* llm.hits).slice(before)
    expect(sent.map(isSummaryHit)).toEqual([true, false])
    // The first reply was the command's result, which the turn goes on with.
    expect(JSON.stringify(sent[1]?.body)).toContain("reply 1")
    expect(occurrences(JSON.stringify(sent[1]?.body), goOn)).toBe(1)
  }),
  { git: true },
  30_000,
)

// ESC before a stored command started: the command does what a prompt queued beside it does. Neither runs then, both callers
// get the stopped run's result, and the next run takes both up: the command runs once, and the prompt is read. A wake is such a run too.
for (const [name, next] of [
  ["a person's prompt", "the next prompt"],
  ["a machine wake", "the next prompt <!-- OMO_INTERNAL_INITIATOR -->"],
] as const) {
  it.instance(`a subtask command that had not started when ESC came waits like a queued prompt, and the run ${name} starts runs it once`, () =>
    Effect.gen(function* () {
      const makeRunner = spyOn(Runner, "make")
      const { llm, prompt, chat, turn, command, messages, runner } = yield* heldTurn().pipe(
        Effect.map((held) => {
          const made = makeRunner.mock.results[0]
          if (made?.type !== "return") throw new Error("the held turn did not create a runner")
          return { ...held, runner: made.value }
        }),
        Effect.ensuring(Effect.sync(() => makeRunner.mockRestore())),
      )
      const stored = yield* command()
      const queued = yield* prompt.prompt(queuedPrompt(chat.id, MessageID.ascending(), "the queued prompt")).pipe(Effect.forkChild)
      // A caller that joins only after the ESC would start a run of its own.
      yield* pollWithTimeout(Effect.sync(() => runner.state._tag === "Running" && runner.state.run.again.length === 2 ? true : undefined),
        "the command's and the queued prompt's callers never joined the held turn")
      yield* prompt.cancel(chat.id, { requester: "tui", endsTurn: true })
      yield* awaitWithTimeout(Fiber.await(turn), "the stopped turn never returned", "10 seconds")
      const stopped = [
        yield* awaitWithTimeout(Fiber.await(stored.fiber), "the command's caller never returned", "10 seconds"),
        yield* awaitWithTimeout(Fiber.await(queued), "the queued prompt's caller never returned", "10 seconds"),
      ]
      expect(stopped.map((exit) => Exit.isSuccess(exit))).toEqual([true, true])
      expect(subtaskSteps(yield* messages)).toHaveLength(0)
      expect((yield* llm.hits).some((hit) => JSON.stringify(hit.body).includes("the queued prompt"))).toBe(false)
      for (const n of [1, 2, 3, 4, 5]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
      yield* awaitWithTimeout(prompt.prompt(typedInput(chat.id, next)), "the next prompt was never answered", "20 seconds")
      expect(subtaskSteps(yield* messages).map((step) => step.parentID)).toEqual([stored.messageID])
      expect((yield* llm.hits).some((hit) => JSON.stringify(hit.body).includes("the queued prompt"))).toBe(true)
    }),
    { git: true },
    30_000,
  )
}

/** A turn whose command a person stopped with ESC while its subtask streamed. */
const escDuringCommand = Effect.fn("test.escDuringCommand")(function* (
  step?: ReturnType<typeof reply>, config?: (url: string) => Partial<ConfigV1.Info>,
) {
  const held = yield* heldTurn(step, config)
  yield* held.llm.pushMatch(notSummaryHit, reply().hang())
  const stored = yield* held.command()
  yield* held.release
  yield* held.llm.wait(2)
  yield* held.prompt.cancel(held.chat.id, { requester: "tui", endsTurn: true })
  yield* awaitWithTimeout(Fiber.await(held.turn), "the stopped turn never returned", "10 seconds")
  yield* awaitWithTimeout(Fiber.await(stored.fiber), "the stopped command's caller never returned", "10 seconds")
  const before = yield* held.llm.calls
  return { ...held, stored, hitsSince: held.llm.hits.pipe(Effect.map((hits) => hits.slice(before))) }
})

// ESC while a command runs ends the turn at the command's step, the newest one. Left unmarked, that step reads as one that
// goes on, and the person's next prompt waits behind work they stopped.
for (const [name, model, config] of [
  ["a prompt for another model", other, twoModelCfg],
  ["a prompt with turn_end", ref, (url: string) => ({ ...twoModelCfg(url), queued_prompts: "turn_end" as const })],
] as const) {
  it.instance(`${name} after an ESC while a command ran is answered at once`, () =>
    Effect.gen(function* () {
      const { llm, prompt, chat, stored, messages, hitsSince } = yield* escDuringCommand(undefined, config)
      const steps = subtaskSteps(yield* messages)
      expect(steps.map((step) => [step.parentID, step.finish, step.ended])).toEqual([[stored.messageID, "tool-calls", "cancel"]])
      for (const n of [1, 2, 3]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
      const answer = yield* awaitWithTimeout(prompt.prompt(typedInput(chat.id, "do this instead", { model })), "the prompt was never answered", "20 seconds")
      const sent = yield* hitsSince
      expect(sent.map((hit) => hit.body.model)).toEqual([model.modelID])
      expect(JSON.stringify(sent[0]?.body)).toContain("do this instead")
      expect(answer.parts).toContainEqual(expect.objectContaining({ type: "text", text: "reply 1" }))
    }),
    { git: true },
    30_000,
  )
}

// The stopped work stays stopped when a compaction comes before the next prompt's answer: one the stopped turn had asked for
// that waited behind the command, or one the prompt needs on a smaller model. Its summary goes without a continuation.
const smallerOther = (url: string) => {
  const config = twoModelCfg(url)
  const models = config.provider.test.models
  return { ...config, provider: { test: { ...config.provider.test, models: {
    ...models, "other-model": { ...models["other-model"], limit: { context: 70_000, output: 10_000 } },
  } } } }
}
for (const [name, input, model] of [["that waited behind the command", 97_000, ref], ["the next prompt needs", 80_000, other]] as const) {
  it.instance(`a compaction ${name} after an ESC while a command ran does not bring the stopped turn back`, () =>
    Effect.gen(function* () {
      const { llm, prompt, chat, hitsSince } = yield* escDuringCommand(
        reply().tool("glob", { pattern: "**/*.txt" }).usage({ input, output: 10 }), smallerOther)
      yield* llm.pushMatch(isSummaryHit, reply().text("the summary"))
      for (const n of [1, 2, 3]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
      yield* awaitWithTimeout(prompt.prompt(typedInput(chat.id, "do this instead", { model })), "the prompt was never answered", "20 seconds")
      const sent = yield* hitsSince
      expect(sent.map(isSummaryHit)).toEqual([true, false])
      expect(JSON.stringify(sent[1]?.body)).toContain("do this instead")
      expect(JSON.stringify(sent[1]?.body)).not.toContain(goOn)
      expect(readAt(sent[1], "do this instead")).toEqual([requestMessages(JSON.stringify(sent[1]?.body)).length - 1])
    }),
    { git: true },
    30_000,
  )
}

it.instance("a prompt after an ESC while a command ran, with a /compact waiting behind it, is what the model reads last", () =>
  Effect.gen(function* () {
    const { llm, prompt, chat, turn, command, compact, release, messages } =
      yield* heldTurn(reply().text(largeStep).tool("glob", { pattern: "**/*.txt" }))
    yield* llm.pushMatch(notSummaryHit, reply().hang())
    const stored = yield* command()
    yield* compact
    yield* release
    yield* llm.wait(2)
    yield* prompt.cancel(chat.id, { requester: "tui", endsTurn: true })
    for (const fiber of [turn, stored.fiber]) yield* awaitWithTimeout(Fiber.await(fiber), "a stopped caller never returned", "10 seconds")
    const before = yield* llm.calls
    yield* llm.pushMatch(isSummaryHit, reply().text("the summary").stop())
    for (const n of [1, 2, 3]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    yield* awaitWithTimeout(prompt.prompt(typedInput(chat.id, "do this instead")), "the prompt was never answered", "20 seconds")
    expect(subtaskSteps(yield* messages).map((step) => step.parentID)).toEqual([stored.messageID])
    const sent = (yield* llm.hits).slice(before)
    expect(sent.map(isSummaryHit)).toEqual([true, false])
    const [summary, asked, next] = readAt(sent[1], "the summary", commandText, "do this instead")
    expect(asked).toBeGreaterThan(summary)
    expect(next).toBeGreaterThan(asked)
    expect(next).toBe(requestMessages(JSON.stringify(sent[1]?.body)).length - 1)
  }),
  { git: true },
  30_000,
)

// Nor does a /compact sent at rest after that ESC: the command was answered by its stopped step, so nothing waits.
for (const compacted of ["fails", "cuts the history at the command"] as const) {
  it.instance(`a /compact that ${compacted} after an ESC while a command ran starts no step`, () =>
    Effect.gen(function* () {
      const { llm, prompt, chat, stored, hitsSince } = yield* escDuringCommand()
      const compaction = yield* SessionCompaction.Service
      // A summary without a finish reason would be stored as "unknown", which the loop never takes for an ended turn.
      if (compacted === "fails")
        for (let i = 0; i < 4; i++) yield* llm.pushMatch(isSummaryHit, httpError(400, { error: { message: "summary refused" } }))
      else yield* llm.pushMatch(isSummaryHit, reply().text("the summary").stop())
      for (const n of [1, 2, 3]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
      yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false,
        ...(compacted !== "fails" && { cut: stored.messageID }) })
      yield* awaitWithTimeout(prompt.loop({ sessionID: chat.id }), "the /compact never ended", "20 seconds")
      expect(new Set((yield* hitsSince).map(isSummaryHit))).toEqual(new Set([true]))
    }),
    { git: true },
    30_000,
  )
}

/** Stores rows of a session as an engine left them some minutes ago, a second apart in the order they are added. */
const leftRows = Effect.fn("test.leftRows")(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  const { directory } = yield* TestInstance
  let at = Date.now() - 600_000
  const next = () => (at += 1_000)
  const add = Effect.fn("test.leftRows.add")(function* (info: SessionV1.Info, parts: readonly Record<string, unknown>[]) {
    yield* sessions.createMessage(info)
    for (const part of parts) yield* sessions.updatePart({ id: PartID.ascending(), messageID: info.id, sessionID, ...part } as SessionV1.Part)
    return info.id
  })
  const user = (parts: readonly Record<string, unknown>[]) => Effect.suspend(() => add({
    id: MessageID.ascending(), role: "user", sessionID, agent: "build", model: ref, time: { created: next() },
  }, parts))
  const task = (status: "completed" | "running", prompt: string) => ({ type: "tool", tool: "task", callID: `call_${prompt}`, state: {
    status, input: { prompt, description: "inspect", subagent_type: "general", command: "inspect" }, time: { start: 1, ...(status === "completed" && { end: 2 }) },
    ...(status === "completed" && { output: `result of ${prompt}`, title: "inspect", metadata: {} }),
  } })
  return {
    prompt: (text: string) => user([{ type: "text", text }]),
    command: (prompt: string) => user([{ type: "subtask", agent: "general", description: "inspect", command: "inspect", prompt, model: ref }]),
    compact: (part: Partial<SessionV1.CompactionPart> = {}) => user([{ type: "compaction", auto: false, ...part }]),
    /** A model step that called a tool, unless `parts` say otherwise. */
    step: (parentID: MessageID, extra: Partial<SessionV1.Assistant> = {}, parts: readonly Record<string, unknown>[] = [
      { type: "step-start" },
      { type: "tool", tool: "glob", callID: "call_glob", state: { status: "completed", input: {}, output: "a file", title: "", metadata: {}, time: { start: 1, end: 2 } } },
    ]) => Effect.suspend(() => add({
      id: MessageID.ascending(), role: "assistant", parentID, sessionID, mode: "build", agent: "build", path: { cwd: directory, root: directory },
      cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, modelID: ref.modelID, providerID: ref.providerID,
      time: { created: next(), completed: at }, finish: "tool-calls", ...extra,
    }, parts)),
    task,
  }
})

// A turn a person ended at one of its own steps stays ended when a command they had sent runs before their /compact: the
// command's step is the newest then, and says nothing about that. The model still answers the command from its result.
for (const [how, ended] of [
  ["an ESC between two steps", { ended: "cancel" }],
  ["a rejected tool", { ended: "reject" }],
  ["an ESC during a step", { finish: undefined, ended: "cancel", error: new SessionV1.AbortedError({ message: "Aborted", cause: "cancel" }).toObject() }],
  ["an ESC during a step of an older engine", { finish: undefined, error: new SessionV1.AbortedError({ message: "Aborted", cause: "cancel" }).toObject() }],
] as const) {
  it.instance(`a turn ended by ${how} does not come back when a waiting command runs before a /compact`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(twoModelCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
      const rows = yield* leftRows(chat.id)
      const turnID = yield* rows.prompt("the ended work")
      yield* rows.step(turnID, ended)
      const commandID = yield* rows.command("look into the cache key path")
      yield* rows.compact()
      yield* llm.textMatch(notSummaryHit, "the command's result")
      yield* llm.pushMatch(isSummaryHit, reply().text("the summary"))
      for (const n of [1, 2, 3]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
      yield* awaitWithTimeout(prompt.loop({ sessionID: chat.id }), "the run never ended", "20 seconds")
      expect(subtaskSteps(yield* sessions.messages({ sessionID: chat.id })).map((step) => step.parentID)).toEqual([commandID])
      const hits = yield* llm.hits
      expect(hits.map(isSummaryHit)).toEqual([false, true, false])
      const last = JSON.stringify(hits[2]?.body)
      expect(occurrences(last, goOn)).toBe(0)
      expect(last).toContain("the command's result")
      expect(last).toContain("Summarize the task tool output above")
    }),
    { git: true },
    30_000,
  )
}

for (const [how, ended] of [["a person's Stop", "cancel"], ["an abort nobody asked for", undefined]] as const) {
  it.instance(`an automatic compaction after ${how} in the middle of a step ${ended ? "does not go on with the turn" : "goes on with the turn"}`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(twoModelCfg)
      const prompt = yield* SessionPrompt.Service
      const { id: sessionID } = yield* (yield* Session.Service).create({ title: "Pinned", permission: allowAll })
      const rows = yield* leftRows(sessionID)
      yield* rows.step(yield* rows.prompt("the work"), {
        finish: undefined, ended, error: new SessionV1.AbortedError({ message: "Aborted", cause: "cancel" }).toObject(),
      })
      yield* rows.compact({ auto: true })
      yield* llm.pushMatch(isSummaryHit, reply().text("the summary").stop())
      yield* llm.textMatch(notSummaryHit, "reply")
      yield* awaitWithTimeout(prompt.loop({ sessionID }), "the run never ended", "20 seconds")
      const hits = yield* llm.hits
      expect(hits.map(isSummaryHit)).toEqual(ended ? [true] : [true, false])
      if (!ended) expect(occurrences(JSON.stringify(hits[1]?.body), goOn)).toBe(1)
    }),
    { git: true },
    30_000,
  )
}

// An older engine took the newest waiting task first and dropped what was stored before it. A command it dropped can still
// look like one that waits. It must not suddenly run now: it gets an outcome of its own, and the person is told once.
const lostSession = Effect.fn("test.lostSession")(function* () {
  const { llm } = yield* useServerConfig(twoModelCfg)
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
  const rows = yield* leftRows(chat.id)
  const messages = sessions.messages({ sessionID: chat.id })
  yield* rows.step(yield* rows.prompt("the work"))
  /** What the outcome stored under a command says. */
  const outcome = (commandID: MessageID) => messages.pipe(Effect.map((all) => all.flatMap(({ info, parts }) =>
    info.role === "assistant" && info.parentID === commandID ? parts.flatMap((part) =>
      part.type === "tool" ? [part.state.status === "error" ? part.state.error : part.state.status] : []) : [])))
  const notices = messages.pipe(Effect.map((all) => all.flatMap((msg) => msg.parts.flatMap((part) =>
    part.type === "text" && part.metadata?.lost_tasks !== undefined ? [{ ids: part.metadata.lost_tasks, text: part.text, hidden: MessageV2.isNotice(msg) }] : []))))
  const ask = (text: string) => awaitWithTimeout(prompt.prompt(typedInput(chat.id, text)), "the prompt was never answered", "20 seconds")
  return { llm, prompt, chat, rows, messages, outcome, notices, ask }
})

it.instance("of two commands an older engine left, the one stored before the one it ran is not run now", () =>
  Effect.gen(function* () {
    const { llm, rows, outcome, notices, ask } = yield* lostSession()
    const lost = yield* rows.command("the dropped command")
    const ran = yield* rows.command("the command that ran")
    yield* rows.step(ran, {}, [rows.task("completed", "the command that ran")])
    for (const n of [1, 2, 3]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    yield* ask("go on")
    expect(yield* llm.calls).toBe(1)
    expect(yield* outcome(lost)).toEqual([MessageV2.NEVER_RUN_COMMAND])
    expect(yield* outcome(ran)).toEqual(["completed"])
    const told = yield* notices
    expect(told.map(({ ids, hidden }) => [ids, hidden])).toEqual([[[lost], true]])
    expect(told[0]?.text).toContain("/inspect")
    // The model must not take the dropped command for one that ran, and never sees the notice.
    const body = JSON.stringify((yield* llm.hits)[0]?.body)
    expect(body).toContain("Never run")
    expect(body).not.toContain("An older version of OpenCode dropped work")
    expect(told[0]?.text).toStartWith("An older version of OpenCode dropped work")
  }),
  { git: true },
  30_000,
)

for (const summary of ["finished", "failed for good"] as const) {
  it.instance(`a command stored before a /compact whose summary ${summary} in an older engine is not run now, and one behind it is`, () =>
    Effect.gen(function* () {
      const { llm, prompt, chat, rows, messages, outcome, notices } = yield* lostSession()
      const lost = yield* rows.command("the dropped command")
      const compactID = yield* rows.compact({ tail_start_id: lost })
      const waits = yield* rows.command("the waiting command")
      yield* rows.step(compactID, { summary: true, mode: "compaction", agent: "compaction", finish: summary === "finished" ? "stop" : "error",
        ...(summary !== "finished" && { error: new SessionV1.APIError({ message: "summary refused", isRetryable: false }).toObject() }),
      }, summary === "finished" ? [{ type: "text", text: "the summary" }] : [])
      yield* llm.textMatch(notSummaryHit, "the waiting command's result")
      for (const n of [1, 2, 3]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
      yield* awaitWithTimeout(prompt.loop({ sessionID: chat.id }), "the run never ended", "20 seconds")
      expect(yield* outcome(lost)).toEqual([MessageV2.NEVER_RUN_COMMAND])
      expect(yield* outcome(waits)).toEqual(["completed"])
      expect(subtaskSteps(yield* messages).map((step) => step.parentID)).toEqual([lost, waits])
      expect((yield* notices).map(({ ids }) => ids)).toEqual([[lost]])
      expect((yield* llm.hits).filter(isSummaryHit)).toHaveLength(0)
    }),
    { git: true },
    30_000,
  )
}

it.instance("a command an older engine was killed in, its step stored under a later prompt, may have run and is not run again", () =>
  Effect.gen(function* () {
    const { llm, rows, messages, outcome, notices, ask } = yield* lostSession()
    const command = yield* rows.command("the killed command")
    const later = yield* rows.prompt("a later prompt")
    const step = yield* rows.step(later, { finish: undefined }, [rows.task("running", "the killed command")])
    for (const n of [1, 2, 3]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    yield* ask("go on")
    expect(yield* llm.calls).toBe(1)
    expect(yield* outcome(command)).toEqual([MessageV2.MAYBE_RUN_COMMAND])
    const told = yield* notices
    expect(told.map(({ ids }) => ids)).toEqual([[command]])
    expect(told[0]?.text).toContain("may have run")
    expect(told[0]?.text).not.toContain("never run")
    // The call it left running is settled too, or the session would show it running for good.
    const left = (yield* messages).find(({ info }) => info.id === step)
    expect(left?.info).toMatchObject({ finish: "tool-calls" })
    expect(left?.parts.find((part) => part.type === "tool")).toMatchObject({ state: { status: "error", error: MessageV2.INTERRUPTED_CALL } })
  }),
  { git: true },
  30_000,
)

// Settling the killed command's step makes it the newest finished one, which hides every task stored before it: those have to
// be found first. The engine was killed in the command twice here, each time under the newest prompt.
for (const dropped of ["a command", "a /compact", "a /compact with an automatic one behind it"] as const) {
  it.instance(`what an older engine dropped before the command it was killed in is told with it: ${dropped}`, () =>
    Effect.gen(function* () {
      const { llm, rows, messages, outcome, notices, ask } = yield* lostSession()
      const lost = yield* dropped === "a command" ? rows.command("the dropped command") : rows.compact()
      if (dropped === "a /compact with an automatic one behind it") yield* rows.compact({ auto: true })
      const killed = yield* rows.command("the killed command")
      const steps: MessageID[] = []
      for (const text of ["a later prompt", "a prompt after the first kill"])
        steps.push(yield* rows.step(yield* rows.prompt(text), { finish: undefined }, [rows.task("running", "the killed command")]))
      for (const n of [1, 2, 3]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
      yield* ask("go on")
      const told = yield* notices
      expect(told.map(({ ids }) => (ids as string[]).toSorted())).toEqual([[lost, killed]])
      expect(told[0]?.text).toContain(`${dropped === "a command" ? "/inspect" : "/compact"}, sent`)
      expect(told[0]?.text).toContain("it was never run")
      expect(told[0]?.text).toContain("it may have run")
      if (dropped === "a command") expect(yield* outcome(lost)).toEqual([MessageV2.NEVER_RUN_COMMAND])
      expect(yield* outcome(killed)).toEqual([MessageV2.MAYBE_RUN_COMMAND])
      const left = (yield* messages).filter(({ info }) => steps.includes(info.id))
      expect(left.map(({ info, parts }) => [info.role === "assistant" && info.finish, parts.flatMap((part) =>
        part.type === "tool" && part.state.status === "error" ? [part.state.error] : [])]))
        .toEqual(steps.map(() => ["tool-calls", [MessageV2.INTERRUPTED_CALL]]))
      expect((yield* llm.hits).map(isSummaryHit)).toEqual([false])
    }),
    { git: true },
    30_000,
  )
}

it.instance("a /compact an older engine dropped is not run now, and is mentioned only when no later summary covers it", () =>
  Effect.gen(function* () {
    const { llm, rows, notices, ask } = yield* lostSession()
    const lost = yield* rows.compact()
    const ran = yield* rows.command("the command that ran")
    yield* rows.step(ran, {}, [rows.task("completed", "the command that ran")])
    for (const n of [1, 2, 3]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    yield* ask("go on")
    const hits = yield* llm.hits
    expect(hits.map(isSummaryHit)).toEqual([false])
    expect(askedSoFar(hits[0]!)).toBe(0)
    const told = yield* notices
    expect(told.map(({ ids }) => ids)).toEqual([[lost]])
    expect(told[0]?.text).toContain("/compact")
  }),
  { git: true },
  30_000,
)

// A second start, and a second process that read the history before the first one settled it: both find nothing to do.
it.instance("a dropped command is settled and told once, also for a run that still sees it waiting", () =>
  Effect.gen(function* () {
    const { llm, prompt, chat, rows, outcome, notices, ask } = yield* lostSession()
    const lost = yield* rows.command("the dropped command")
    const ran = yield* rows.command("the command that ran")
    yield* rows.step(ran, {}, [rows.task("completed", "the command that ran")])
    const before = yield* MessageV2.filterCompactedEffect(chat.id)
    for (const n of [1, 2, 3]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    yield* ask("go on")
    yield* prompt.loop({ sessionID: chat.id })
    expect(yield* notices).toHaveLength(1)

    const found = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(MessageV2, "lostTasks")), (spy) => Effect.sync(() => spy.mockRestore()))
    const original = MessageV2.filterCompactedEffect
    let stale = true
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect").mockImplementation((id) => {
        if (!stale) return original(id)
        stale = false
        return Effect.succeed(before)
      })),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* prompt.loop({ sessionID: chat.id })
    // The run saw the dropped command, and read again under the write lock that it is settled.
    expect(found.mock.results.slice(0, 2).map((result) => (result.value as unknown[]).length)).toEqual([1, 0])
    expect(yield* notices).toHaveLength(1)
    expect(yield* outcome(lost)).toEqual([MessageV2.NEVER_RUN_COMMAND])
    expect(yield* llm.calls).toBe(1)
  }),
  { git: true },
  30_000,
)

// A subtask a killed engine left running may already have done its work: it is not run again. The next run settles its
// call as interrupted, the model reads that, and the turn goes on; that run's caller gets its answer.
it.instance("a subtask command a killed engine left running is settled as interrupted, not run again, and the turn goes on", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const command = yield* sessions.createMessage({ id: MessageID.ascending(), sessionID: chat.id, role: "user", time: { created: Date.now() },
      agent: "build", model: ref })
    yield* sessions.updatePart({ id: PartID.ascending(), messageID: command.id, sessionID: chat.id, type: "subtask",
      agent: "general", description: "inspect", command: "inspect", prompt: "look into the cache key path", model: ref })
    const { directory } = yield* TestInstance
    const step = yield* sessions.createMessage({ id: MessageID.ascending(), role: "assistant", parentID: command.id, sessionID: chat.id,
      mode: "general", agent: "general", path: { cwd: directory, root: directory }, cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, modelID: ref.modelID, providerID: ref.providerID,
      time: { created: Date.now() } })
    yield* sessions.updatePart({ id: PartID.ascending(), messageID: step.id, sessionID: chat.id, type: "tool", callID: "call_killed", tool: "task",
      state: { status: "running", input: { prompt: "look into the cache key path", description: "inspect", subagent_type: "general", command: "inspect" },
        time: { start: Date.now() } } })
    yield* llm.text("went on")
    const result = yield* prompt.loop({ sessionID: chat.id })
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "went on" }))
    const all = yield* sessions.messages({ sessionID: chat.id })
    const calls = all.flatMap(({ parts }) => parts.filter((part): part is SessionV1.ToolPart => part.type === "tool" && part.tool === "task"))
    expect(calls).toHaveLength(1)
    expect(calls[0]?.state).toMatchObject({ status: "error", error: MessageV2.INTERRUPTED_CALL, metadata: { interrupted: true } })
    expect(all.find(({ info }) => info.id === step.id)?.info).toMatchObject({ finish: "tool-calls" })
    expect(yield* llm.calls).toBe(1)
    expect(JSON.stringify((yield* llm.inputs)[0])).toContain("check before repeating it")
  }),
  { git: true },
  30_000,
)

// A summary a shutdown cut off has no finish: its /compact is taken up again by the next run, as before, and a command
// stored behind it runs once.
it.instance("a /compact whose summary a shutdown cut off is summarized once by the next run, and a command stored behind it runs once", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const compaction = yield* SessionCompaction.Service
    const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
    yield* llm.textMatch(notSummaryHit, "worked")
    yield* prompt.prompt(typedInput(chat.id, "do the work"))
    yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
    const request = (yield* sessions.messages({ sessionID: chat.id })).findLast(({ parts }) => parts.some((part) => part.type === "compaction"))?.info
    if (!request) throw new Error("the /compact was never stored")
    const { directory } = yield* TestInstance
    const now = Date.now()
    yield* sessions.createMessage({ id: MessageID.ascending(), role: "assistant", parentID: request.id, sessionID: chat.id, summary: true,
      mode: "compaction", agent: "compaction", path: { cwd: directory, root: directory }, cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, modelID: ref.modelID, providerID: ref.providerID,
      time: { created: now, completed: now },
      error: new SessionV1.AbortedError({ message: "Aborted", cause: "dispose" }).toObject() })
    const command = yield* sessions.createMessage({ id: MessageID.ascending(), sessionID: chat.id, role: "user", time: { created: Date.now() },
      agent: "build", model: ref })
    yield* sessions.updatePart({ id: PartID.ascending(), messageID: command.id, sessionID: chat.id, type: "subtask",
      agent: "general", description: "inspect", command: "inspect", prompt: "look into the cache key path", model: ref })
    yield* llm.pushMatch(isSummaryHit, reply().text("the summary"))
    for (const n of [1, 2, 3, 4, 5]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    yield* awaitWithTimeout(prompt.loop({ sessionID: chat.id }), "the next run never ended", "20 seconds")
    const all = yield* sessions.messages({ sessionID: chat.id })
    expect(subtaskSteps(all).map((step) => step.parentID)).toEqual([command.id])
    expect(all.filter(({ info }) => info.role === "assistant" && info.summary && info.parentID === request.id && info.finish && !info.error))
      .toHaveLength(1)
    expect((yield* llm.hits).filter(isSummaryHit)).toHaveLength(1)
  }),
  { git: true },
  30_000,
)

// A person's /compact stored during a step that fills the context waits right behind the automatic one that step asks for.
// One summary serves both: the second would only summarize the first. The turn goes on after it, and a command stored
// beside them runs once.
for (const withCommand of [false, true]) {
  it.instance(`a /compact stored during a step that fills the context${withCommand ? ", with a command beside it," : ""} gives one summary, and the turn goes on`, () =>
    Effect.gen(function* () {
      const { llm, prompt, chat, turn, command, compact, release, messages } =
        yield* heldTurn(reply().tool("glob", { pattern: "**/*.txt" }).usage({ input: 97_000, output: 10 }))
      yield* llm.pushMatch(isSummaryHit, reply().text("the summary"))
      yield* llm.pushMatch(isSummaryHit, reply().text("a second summary"))
      for (const n of [1, 2, 3, 4, 5, 6]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
      const stored = withCommand ? yield* command() : undefined
      yield* compact
      yield* release
      const result = yield* awaitWithTimeout(Fiber.join(turn), "the running turn never answered", "20 seconds")
      if (stored) yield* awaitWithTimeout(Fiber.join(stored.fiber), "the subtask command's caller got no answer", "20 seconds")
      const all = yield* messages
      expect((yield* llm.hits).filter(isSummaryHit)).toHaveLength(1)
      expect(all.filter(({ info }) => info.role === "assistant" && info.summary && info.finish && !info.error)).toHaveLength(1)
      expect(result.info.role === "assistant" && [!!result.info.summary, !!result.info.finish, result.info.error]).toEqual([false, true, undefined])
      expect(result.parts.some((part) => part.type === "text" && part.text.startsWith("reply"))).toBe(true)
      if (stored) expect(subtaskSteps(all).map((step) => step.parentID)).toEqual([stored.messageID])
      // The request that did not run waits no more: a later prompt runs no summary.
      yield* awaitWithTimeout(prompt.prompt(typedInput(chat.id, "one more")), "the later prompt was never answered", "20 seconds")
      expect((yield* llm.hits).filter(isSummaryHit)).toHaveLength(1)
    }),
    { git: true },
    30_000,
  )
}

/** How often a request to the model shows a compaction request ("What did we do so far?"); each answered one is followed by its summary. */
const askedSoFar = (hit: { readonly body: Record<string, unknown> }) => (JSON.stringify(hit.body).match(/What did we do so far\?/g) ?? []).length

// A cancelled request leaves the requests around it alone: a /compact typed after an ESC during a summary runs once, and a
// later prompt is answered as before.
for (const cancelled of ["automatic", "manual"] as const) {
  it.instance(`a /compact typed after an ESC during the summary of a cancelled ${cancelled} compaction runs once`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(twoModelCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const compaction = yield* SessionCompaction.Service
      const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
      const gate = yield* Deferred.make<void>()
      yield* Effect.addFinalizer(() => Deferred.succeed(gate, undefined))
      yield* llm.pushMatch(isSummaryHit, reply().wait(deferredAsPromise(gate)).text("never stored"))
      let first: Fiber.Fiber<unknown, unknown>
      if (cancelled === "automatic") {
        yield* llm.pushMatch(notSummaryHit, reply().tool("glob", { pattern: "**/*.txt" }).usage({ input: 97_000, output: 10 }))
        first = yield* prompt.prompt(typedInput(chat.id, "the work")).pipe(Effect.forkChild)
      } else {
        yield* llm.textMatch(notSummaryHit, "worked")
        yield* prompt.prompt(typedInput(chat.id, "the work"))
        yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
        first = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      }
      yield* pollWithTimeout(llm.hits.pipe(Effect.map((hits) => hits.some(isSummaryHit) ? true : undefined)), "no summary started")
      yield* prompt.cancel(chat.id, { requester: "tui", endsTurn: true })
      yield* awaitWithTimeout(Fiber.await(first), "the cancelled run never returned", "10 seconds")
      yield* llm.pushMatch(isSummaryHit, reply().text("the summary"))
      for (const n of [1, 2, 3, 4]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
      yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
      const typed = (yield* sessions.messages({ sessionID: chat.id })).findLast(({ parts }) => parts.some((part) => part.type === "compaction"))?.info
      if (!typed) throw new Error("the /compact was never stored")
      yield* awaitWithTimeout(prompt.loop({ sessionID: chat.id }), "the /compact's run never ended", "20 seconds")
      const all = yield* sessions.messages({ sessionID: chat.id })
      expect(all.filter(({ info }) => info.role === "assistant" && info.summary && info.parentID === typed.id && info.finish && !info.error))
        .toHaveLength(1)
      expect((yield* llm.hits).filter(isSummaryHit)).toHaveLength(2)
      const later = yield* awaitWithTimeout(prompt.prompt(typedInput(chat.id, "the later question")), "the later prompt was never answered", "20 seconds")
      expect(later.info.role === "assistant" && [!!later.info.summary, later.info.error]).toEqual([false, undefined])
      expect((yield* llm.hits).filter(isSummaryHit)).toHaveLength(2)
    }),
    { git: true },
    30_000,
  )
}

// The automatic compaction a full step asked for waits behind a command, and the person types /compact while the command
// runs. The person's request is newer, so it is not the automatic one's to serve: both run, and neither stays in the
// history as a question no summary answered.
// Behind a step too large for the kept tail, the automatic one keeps the step after it, and the /compact's tail then starts
// at the command, before the older request: that is kept with its summary, and the model is sent neither.
for (const kept of [false, true]) it.instance(`a /compact typed while a command runs, behind a waiting automatic compaction${kept ? " its tail keeps" : ""}, runs too, and no request is left unanswered`, () =>
  Effect.gen(function* () {
    const { llm, prompt, chat, turn, command, compact, release, messages } =
      yield* heldTurn(kept ? reply().text(largeStep).tool("glob", { pattern: "**/*.txt" })
        : reply().tool("glob", { pattern: "**/*.txt" }).usage({ input: 97_000, output: 10 }))
    const full = yield* Deferred.make<void>()
    yield* Effect.addFinalizer(() => Deferred.succeed(full, undefined))
    if (kept) {
      yield* llm.pushMatch(notSummaryHit, reply().tool("glob", { pattern: "**/*.md" }).usage({ input: 97_000, output: 10 }).wait(deferredAsPromise(full)))
      yield* release
      yield* llm.wait(2)
    }
    const running = yield* Deferred.make<void>()
    yield* Effect.addFinalizer(() => Deferred.succeed(running, undefined))
    yield* llm.pushMatch((hit) => notSummaryHit(hit) && hit.body.model === other.modelID, reply().wait(deferredAsPromise(running)).text("the subtask's answer").stop())
    yield* llm.pushMatch(isSummaryHit, reply().text("the summary").stop())
    yield* llm.pushMatch(isSummaryHit, reply().text("the second summary").stop())
    for (const n of [1, 2, 3, 4, 5, 6]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    const stored = yield* command(other)
    yield* release
    yield* Deferred.succeed(full, undefined)
    yield* pollWithTimeout(llm.hits.pipe(Effect.map((hits) => hits.some((hit) => hit.body.model === other.modelID) ? true : undefined)),
      "the command never started")
    yield* compact
    yield* Deferred.succeed(running, undefined)
    const result = yield* awaitWithTimeout(Fiber.join(turn), "the running turn never answered", "20 seconds")
    yield* awaitWithTimeout(Fiber.join(stored.fiber), "the subtask command's caller got no answer", "20 seconds")
    const all = yield* messages
    expect(subtaskSteps(all).map((step) => step.parentID)).toEqual([stored.messageID])
    const requests = all.filter(({ parts }) => parts.some((part) => part.type === "compaction")).map(({ info }) => info.id)
    expect(requests).toHaveLength(2)
    for (const request of requests)
      expect(all.filter(({ info }) => info.role === "assistant" && info.summary && info.parentID === request && info.finish && !info.error)).toHaveLength(1)
    expect(result.info.role === "assistant" && [!!result.info.summary, result.info.error]).toEqual([false, undefined])
    yield* awaitWithTimeout(prompt.prompt(typedInput(chat.id, "one more")), "the later prompt was never answered", "20 seconds")
    // A small history stays whole as each summary's tail, so each request shows, followed by its summary: never more requests than summaries.
    for (const hit of (yield* llm.hits).filter(notSummaryHit))
      expect(askedSoFar(hit)).toBeLessThanOrEqual((JSON.stringify(hit.body).match(/the (second )?summary/g) ?? []).length)
    expect((yield* llm.hits).filter(isSummaryHit)).toHaveLength(2)
    // The first summary was written without the command's result. Read at all, it would have the command run again.
    const hits = yield* llm.hits
    const after = hits.slice(hits.findLastIndex(isSummaryHit) + 1)
    expect(after.length).toBeGreaterThan(1)
    // The automatic one's continuation is newer than the /compact and stays behind its summary: it is not written again.
    expect(occurrences(JSON.stringify(after[0]?.body), goOn)).toBe(1)
    for (const hit of after) {
      const [first, second, asked, result] = readAt(hit, "the summary", "the second summary", commandText, "the subtask's answer")
      expect(first).toBe(-1)
      expect(askedSoFar(hit)).toBe(1)
      expect(second).toBeGreaterThan(-1)
      expect(asked > second).toBe(kept)
      if (kept) expect(result).toBeGreaterThan(asked)
    }
    expect((yield* MessageV2.filterCompactedEffect(chat.id)).filter(({ parts }) => parts.some((part) => part.type === "compaction")))
      .toHaveLength(kept ? 2 : 1)
  }),
  { git: true },
  30_000,
)

// After a restart: the automatic compaction's summary is finished, and the person's /compact it served is still stored inside
// the summary's tail. It does not run, and the model does not read it as a question.
it.instance("a /compact an automatic compaction's summary served is neither run nor read by the model after a restart", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const { directory } = yield* TestInstance
    const assistant = (parentID: MessageID, extra: Partial<SessionV1.Assistant>) => sessions.createMessage({ id: MessageID.ascending(),
      role: "assistant", parentID, sessionID: chat.id, mode: "build", agent: "build", path: { cwd: directory, root: directory }, cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, modelID: ref.modelID, providerID: ref.providerID,
      time: { created: Date.now(), completed: Date.now() }, ...extra })
    const stored = (auto?: boolean, tail?: MessageID) => Effect.gen(function* () {
      const info = yield* sessions.createMessage({ id: MessageID.ascending(), sessionID: chat.id, role: "user", time: { created: Date.now() },
        agent: "build", model: ref })
      yield* sessions.updatePart(auto === undefined
        ? { id: PartID.ascending(), messageID: info.id, sessionID: chat.id, type: "text", text: "the work" }
        : { id: PartID.ascending(), messageID: info.id, sessionID: chat.id, type: "compaction", auto, ...(tail && { tail_start_id: tail }) })
      return info
    })
    const work = yield* stored()
    const step = yield* assistant(work.id, { finish: "stop" })
    yield* sessions.updatePart({ id: PartID.ascending(), messageID: step.id, sessionID: chat.id, type: "text", text: "worked" })
    const typed = yield* stored(false)
    const automatic = yield* stored(true, work.id)
    const summary = yield* assistant(automatic.id, { summary: true, mode: "compaction", agent: "compaction", finish: "stop" })
    yield* sessions.updatePart({ id: PartID.ascending(), messageID: summary.id, sessionID: chat.id, type: "text", text: "the summary" })
    yield* llm.textMatch(notSummaryHit, "the answer")
    const question = MessageID.ascending()
    const result = yield* awaitWithTimeout(prompt.prompt({ ...typedInput(chat.id, "the next question"), messageID: question }),
      "the next prompt was never answered", "20 seconds")
    expect(result.info).toMatchObject({ role: "assistant", parentID: question })
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "the answer" }))
    const hits = yield* llm.hits
    expect(hits.filter(isSummaryHit)).toHaveLength(0)
    expect(hits.map(askedSoFar)).toEqual([1])
    expect((yield* sessions.messages({ sessionID: chat.id })).some(({ info }) => info.role === "assistant" && info.parentID === typed.id)).toBe(false)
  }),
  { git: true },
  30_000,
)

it.instance("subtask child inherits parent session external_directory allow", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      title: "Parent",
      permission: [{ permission: "external_directory", pattern: "/tmp/allowed/*", action: "allow" }],
    })
    yield* llm.text("done")
    const msg = yield* user(chat.id, "hello")
    yield* addSubtask(chat.id, msg.id)

    yield* prompt.loop({ sessionID: chat.id })

    const kids = yield* sessions.children(chat.id)
    expect(kids).toHaveLength(1)
    const child = kids[0]!
    const rules = child.permission ?? []
    expect(rules).toEqual(
      expect.arrayContaining([{ permission: "external_directory", pattern: "/tmp/allowed/*", action: "allow" }]),
    )
    expect(Permission.evaluate("external_directory", "/tmp/allowed/file", rules).action).toBe("allow")
    expect(Permission.evaluate("task", "anything", rules).action).toBe("deny")
  }),
)

noLLMServer.instance("prompt tools replace previous prompt tool rules", () =>
  Effect.gen(function* () {
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({ title: "Prompt tools" })

    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      tools: { bash: false },
      parts: [{ type: "text", text: "first" }],
    })
    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      tools: { read: true },
      parts: [{ type: "text", text: "second" }],
    })

    const reloaded = yield* sessions.get(session.id)
    expect(reloaded.permission).toEqual([{ permission: "read", pattern: "*", action: "allow" }])
    expect(Permission.evaluate("bash", "anything", reloaded.permission ?? []).action).toBe("ask")
  }),
)

it.instance(
  "running subtask preserves metadata after tool-call transition",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* llm.hang
      const msg = yield* user(chat.id, "hello")
      yield* addSubtask(chat.id, msg.id)

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)

      const tool = yield* pollWithTimeout(
        Effect.gen(function* () {
          const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
          const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
          const tool = taskMsg?.parts.find((part): part is SessionV1.ToolPart => part.type === "tool")
          if (tool?.state.status === "running" && tool.state.metadata?.sessionId) return tool
        }),
        "timed out waiting for running subtask metadata",
      )

      if (tool.state.status !== "running") return
      expect(typeof tool.state.metadata?.sessionId).toBe("string")
      expect(tool.state.title).toBeDefined()
      expect(tool.state.metadata?.model).toBeDefined()

      yield* prompt.cancel(chat.id)
      yield* Fiber.await(fiber)
    }),
  5_000,
)

it.instance(
  "running task tool preserves metadata after tool-call transition",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.tool("task", {
        description: "inspect bug",
        prompt: "look into the cache key path",
        subagent_type: "general",
      })
      yield* llm.hang
      yield* user(chat.id, "hello")

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)

      const tool = yield* pollWithTimeout(
        Effect.gen(function* () {
          const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
          const assistant = msgs.findLast((item) => item.info.role === "assistant" && item.info.agent === "build")
          const tool = assistant?.parts.find(
            (part): part is SessionV1.ToolPart => part.type === "tool" && part.tool === "task",
          )
          if (tool?.state.status === "running" && tool.state.metadata?.sessionId) return tool
        }),
        "timed out waiting for running task metadata",
      )

      if (tool.state.status !== "running") return
      expect(typeof tool.state.metadata?.sessionId).toBe("string")
      expect(tool.state.title).toBe("inspect bug")
      expect(tool.state.metadata?.model).toBeDefined()

      yield* prompt.cancel(chat.id)
      yield* Fiber.await(fiber)
    }),
  10_000,
)

it.instance(
  "loop sets status to busy then idle",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const status = yield* SessionStatus.Service

      yield* llm.hang

      const chat = yield* sessions.create({})
      yield* user(chat.id, "hi")

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* waitForBusy(chat.id)
      expect((yield* status.get(chat.id)).type).toBe("busy")
      yield* prompt.cancel(chat.id)
      yield* Fiber.await(fiber)
      expect((yield* status.get(chat.id)).type).toBe("idle")
    }),
  30_000,
)

// Cancel semantics

it.instance("cancel interrupts loop and resolves with an assistant message", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    yield* seed(chat.id)

    yield* llm.hang

    yield* user(chat.id, "more")

    const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* waitForBusy(chat.id)
    yield* prompt.cancel(chat.id)
    const exit = yield* Fiber.await(fiber)
    expect(Exit.isSuccess(exit)).toBe(true)
    if (Exit.isSuccess(exit)) {
      expect(exit.value.info.role).toBe("assistant")
    }
  }),
)

for (const requester of [undefined, "tui", "api"] as const) {
  it.instance(`cancel records MessageAbortedError with ${requester ?? "unspecified"} requester`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* llm.hang
      yield* user(chat.id, "hello")

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* waitForBusy(chat.id)
      yield* prompt.cancel(chat.id, requester ? { requester } : undefined)
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)
      if (Exit.isSuccess(exit)) {
        const info = exit.value.info
        if (info.role === "assistant") {
          expect(info.error).toEqual({
            name: "MessageAbortedError",
            data: { message: "Aborted", cause: "cancel", ...(requester ? { requester } : {}) },
          })
        }
      }
    }),
  )
}

for (const [name, options, ended] of [
  ["a person's Stop in the TUI", { requester: "tui", endsTurn: true }, "cancel"],
  ["a person's Stop in Portal", { requester: "api", endsTurn: true }, "cancel"],
  ["an abort that does not say a person asked", { requester: "api" }, undefined],
] as const) {
  it.instance(`${name} in the middle of a step ${ended ? "marks that step" : "leaves the step unmarked"}, and the next prompt is answered alone`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
      yield* llm.hang
      const turn = yield* prompt.prompt(typedInput(sessionID, "canceled work")).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* prompt.cancel(sessionID, options)
      yield* Fiber.await(turn)
      for (const words of ["the answer", "unexpected"]) yield* llm.text(words)
      const answer = yield* prompt.prompt(typedInput(sessionID, "do this instead"))
      const steps = (yield* sessions.messages({ sessionID })).flatMap(({ info }) => (info.role === "assistant" ? [info] : []))
      expect(steps.map((step) => [step.error?.name, step.ended])).toEqual([["MessageAbortedError", ended], [undefined, undefined]])
      expect(steps[0]?.error?.data).toEqual({ message: "Aborted", cause: "cancel", ...options })
      expect(answer.info.id).toBe(steps[1]!.id)
      expect(yield* llm.calls).toBe(2)
    }),
    30_000,
  )
}

raceNoLLMServer.instance(
  "finalizes assistant when cancelled before processor creation completes",
  () =>
    Effect.gen(function* () {
      processorCreateStarted.length = 0
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          processorCreateStarted.length = 0
        }),
      )

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Processor creation race" })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "first" }],
      })

      const firstCreate = defer<void>()
      processorCreateStarted.push(firstCreate.resolve)
      const first = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* Effect.promise(() => firstCreate.promise)

      yield* prompt.cancel(chat.id, { requester: "tui-revert", endsTurn: true })
      const firstExit = yield* Fiber.await(first)
      expect(Exit.isSuccess(firstExit)).toBe(true)

      let messages = yield* sessions.messages({ sessionID: chat.id })
      const firstInterrupted = messages.at(-1)
      expect(firstInterrupted?.info.role).toBe("assistant")
      expect(firstInterrupted?.parts).toHaveLength(0)
      if (firstInterrupted?.info.role === "assistant") {
        expect(firstInterrupted.info.finish).toBeUndefined()
        expect(firstInterrupted.info.time.completed).toBeNumber()
        expect(firstInterrupted.info.error).toEqual({
          name: "MessageAbortedError",
          data: { message: "Aborted", cause: "cancel", requester: "tui-revert", endsTurn: true },
        })
        expect(firstInterrupted.info.ended).toBe("cancel")
      }

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "second" }],
      })

      const secondCreate = defer<void>()
      processorCreateStarted.push(secondCreate.resolve)
      const second = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* Effect.promise(() => secondCreate.promise)

      yield* prompt.cancel(chat.id)
      const secondExit = yield* Fiber.await(second)
      expect(Exit.isSuccess(secondExit)).toBe(true)

      messages = yield* sessions.messages({ sessionID: chat.id })
      const poisonMessages = messages.filter(
        (message) =>
          message.info.role === "assistant" &&
          message.parts.length === 0 &&
          !message.info.finish &&
          !message.info.time.completed &&
          !message.info.error,
      )
      expect(poisonMessages).toHaveLength(0)

      const interruptedMessages = messages.filter(
        (message) =>
          message.info.role === "assistant" &&
          message.parts.length === 0 &&
          message.info.time.completed &&
          message.info.error?.name === "MessageAbortedError",
      )
      expect(interruptedMessages).toHaveLength(2)

      const lastUser = messages.at(-2)
      const lastAssistant = messages.at(-1)
      expect(lastUser?.info.role).toBe("user")
      expect(lastAssistant?.info.role).toBe("assistant")
      if (lastUser?.info.role === "user" && lastAssistant?.info.role === "assistant") {
        expect(lastAssistant.info.parentID).toBe(lastUser?.info.id)
        expect(lastAssistant.info.error).toEqual({
          name: "MessageAbortedError",
          data: { message: "Aborted", cause: "cancel" },
        })
      }
    }),
  { config: cfg },
  30_000,
)

for (const reason of [undefined, "exit", "reload", "config", "api"] as const) {
  it.instance(`instance disposal records ${reason ?? "unspecified"} abort provenance`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const store = yield* InstanceStore.Service
      const { directory } = yield* TestInstance
      const chat = yield* sessions.create({ title: "Dispose provenance" })
      yield* llm.hang
      yield* user(chat.id, "hello")
      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      if (reason === "reload") yield* store.reload({ directory })
      else yield* store.disposeDirectory(directory, reason)
      yield* Fiber.await(fiber)
      const messages = yield* sessions.messages({ sessionID: chat.id })
      const info = messages.at(-1)?.info
      expect(info?.role).toBe("assistant")
      if (info?.role !== "assistant") throw new Error("missing interrupted assistant")
      expect(info.time.completed).toBeNumber()
      expect(info.error).toEqual({
        name: "MessageAbortedError",
        data: { message: "Aborted", cause: "dispose", ...(reason ? { dispose: reason } : {}) },
      })
    }),
  )
}

noLLMServer.instance(
  "cancel finalizes subtask tool state",
  () =>
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>()
      const aborted = yield* Deferred.make<void>()
      const registry = yield* ToolRegistry.Service
      const { task } = yield* registry.named()
      const original = task.execute
      task.execute = (_args, ctx) =>
        Effect.callback<never>((_resume) => {
          ctx.abort.addEventListener("abort", () => succeedVoid(aborted), { once: true })
          if (ctx.abort.aborted) succeedVoid(aborted)
          succeedVoid(ready)
          return Effect.sync(() => succeedVoid(aborted))
        })
      yield* Effect.addFinalizer(() => Effect.sync(() => void (task.execute = original)))

      const { prompt, chat } = yield* boot()
      const msg = yield* user(chat.id, "hello")
      yield* addSubtask(chat.id, msg.id)

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(ready), "timed out waiting for task tool to start", "10 seconds")
      yield* prompt.cancel(chat.id)

      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)
      yield* awaitWithTimeout(Deferred.await(aborted), "timed out waiting for task tool abort", "10 seconds")

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
      expect(taskMsg?.info.role).toBe("assistant")
      if (!taskMsg || taskMsg.info.role !== "assistant") return

      const tool = toolPart(taskMsg.parts)
      expect(tool?.type).toBe("tool")
      if (!tool) return

      expect(tool.state.status).not.toBe("running")
      expect(taskMsg.info.time.completed).toBeDefined()
      expect(taskMsg.info.finish).toBeDefined()
    }),
  { config: cfg },
  30_000,
)

it.instance(
  "cancel propagates from slash command subtask to child session",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const status = yield* SessionStatus.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* llm.hang
      const msg = yield* user(chat.id, "hello")
      yield* addSubtask(chat.id, msg.id)

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
      const tool = taskMsg ? toolPart(taskMsg.parts) : undefined
      const sessionID = tool?.state.status === "running" ? tool.state.metadata?.sessionId : undefined
      expect(typeof sessionID).toBe("string")
      if (typeof sessionID !== "string") throw new Error("missing child session id")
      const childID = SessionID.make(sessionID)
      expect((yield* status.get(childID)).type).toBe("busy")

      yield* prompt.cancel(chat.id)
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)

      expect((yield* status.get(chat.id)).type).toBe("idle")
      expect((yield* status.get(childID)).type).toBe("idle")
    }),
  10_000,
)

it.instance(
  "cancel with queued callers resolves all cleanly",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const { prompt, sessions, chat } = yield* boot()
      yield* llm.push(reply().text("started").hang())
      yield* user(chat.id, "hello")

      const makeRunner = spyOn(Runner, "make")
      const first = yield* Effect.gen(function* () {
        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* pollWithTimeout(
          sessions.messages({ sessionID: chat.id }).pipe(
            Effect.map((messages) =>
              messages.some((item) => item.info.role === "assistant" && item.parts.some((part) => part.type === "text"))
                ? true
                : undefined,
            ),
          ),
          "the first caller never processed the held response",
        )
        const result = makeRunner.mock.results[0]
        if (result?.type !== "return") throw new Error("the first caller did not create a runner")
        const state = result.value.state
        if (state._tag !== "Running") throw new Error("the first caller is not running")
        return { fiber, runner: result.value, run: state.run }
      }).pipe(Effect.ensuring(Effect.sync(() => makeRunner.mockRestore())))
      const a = first.fiber
      const b = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* pollWithTimeout(
        Effect.sync(() => {
          const state = first.runner.state
          if (state._tag === "Running" && state.run.id === first.run.id && state.run.again.length === first.run.again.length + 1)
            return true
        }),
        "the second caller never joined the first caller's run",
      )

      yield* prompt.cancel(chat.id)
      const [exitA, exitB] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])
      expect(Exit.isSuccess(exitA)).toBe(true)
      expect(Exit.isSuccess(exitB)).toBe(true)
      if (Exit.isSuccess(exitA) && Exit.isSuccess(exitB)) {
        expect(exitA.value.info.id).toBe(exitB.value.info.id)
      }
    }),
  10_000,
)

// Queue semantics

noLLMServer.instance("concurrent loop callers get same result", () =>
  Effect.gen(function* () {
    const { prompt, run, chat } = yield* boot()
    yield* seed(chat.id, { finish: "stop" })

    const [a, b] = yield* Effect.all([prompt.loop({ sessionID: chat.id }), prompt.loop({ sessionID: chat.id })], {
      concurrency: "unbounded",
    })

    expect(a.info.id).toBe(b.info.id)
    expect(a.info.role).toBe("assistant")
    yield* run.assertNotBusy(chat.id)
  }),
)

it.instance("concurrent loop callers all receive same error result", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })

    yield* llm.fail("boom")
    yield* user(chat.id, "hello")

    const [a, b] = yield* Effect.all([prompt.loop({ sessionID: chat.id }), prompt.loop({ sessionID: chat.id })], {
      concurrency: "unbounded",
    })
    expect(a.info.id).toBe(b.info.id)
    expect(a.info.role).toBe("assistant")
  }),
)

it.instance("prompt submitted during an active run is included in the next LLM input", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const gate = yield* Deferred.make<void>()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })

    yield* llm.hold("first", deferredAsPromise(gate))
    yield* llm.text("second")

    const a = yield* prompt
      .prompt({
        sessionID: chat.id,
        agent: "build",
        model: ref,
        parts: [{ type: "text", text: "first" }],
      })
      .pipe(Effect.forkChild)

    yield* llm.wait(1)
    yield* waitForBusy(chat.id)

    const id = MessageID.ascending()
    const b = yield* prompt
      .prompt({
        sessionID: chat.id,
        messageID: id,
        agent: "build",
        model: ref,
        parts: [{ type: "text", text: "second" }],
      })
      .pipe(Effect.forkChild)

    yield* pollWithTimeout(
      sessions
        .messages({ sessionID: chat.id })
        .pipe(
          Effect.map((msgs) => (msgs.some((msg) => msg.info.role === "user" && msg.info.id === id) ? true : undefined)),
        ),
      "timed out waiting for second prompt to save",
    )

    yield* Deferred.succeed(gate, void 0)

    const [ea, eb] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])
    expect(Exit.isSuccess(ea)).toBe(true)
    expect(Exit.isSuccess(eb)).toBe(true)
    expect(yield* llm.calls).toBe(2)

    const msgs = yield* sessions.messages({ sessionID: chat.id })
    const assistants = msgs.filter((msg) => msg.info.role === "assistant")
    expect(assistants).toHaveLength(2)
    const last = assistants.at(-1)
    if (!last || last.info.role !== "assistant") throw new Error("expected second assistant")
    expect(last.info.parentID).toBe(id)
    expect(last.parts.some((part) => part.type === "text" && part.text === "second")).toBe(true)

    const inputs = yield* llm.inputs
    expect(inputs).toHaveLength(2)
    const messages = inputs.at(-1)?.messages
    if (!Array.isArray(messages)) throw new Error("expected LLM messages")
    expect(messages.at(-1)).toEqual({ role: "user", content: "second" })
  }),
)

const compactDuringTurn = Effect.fn("test.compactDuringTurn")(function* (input: {
  queued?: string
  config?: Partial<ConfigV1.Info>
}) {
  const { llm } = yield* useServerConfig((url) => ({ ...twoModelCfg(url), ...input.config }))
  const gate = yield* Deferred.make<void>()
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const compaction = yield* SessionCompaction.Service
  const chat = yield* sessions.create({
    title: "Pinned",
    permission: [{ permission: "*", pattern: "*", action: "allow" }],
  })

  yield* llm.push(reply().tool("first", { value: "first" }).wait(deferredAsPromise(gate)))
  yield* llm.text("summary of the work")
  yield* llm.text("after compaction")

  const turn = yield* prompt
    .prompt({ sessionID: chat.id, agent: "build", model: ref, parts: [{ type: "text", text: "do the work" }] })
    .pipe(Effect.forkChild)
  yield* llm.wait(1)
  yield* waitForBusy(chat.id)

  const queued = input.queued
    ? yield* prompt
        .prompt({ sessionID: chat.id, agent: "build", model: ref, parts: [{ type: "text", text: input.queued }] })
        .pipe(Effect.forkChild)
    : undefined
  if (input.queued) {
    yield* pollWithTimeout(
      sessions
        .messages({ sessionID: chat.id })
        .pipe(Effect.map((msgs) => (msgs.filter((msg) => msg.info.role === "user").length === 2 ? true : undefined))),
      "timed out waiting for the queued prompt to save",
    )
  }
  yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
  const compact = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)

  yield* Deferred.succeed(gate, void 0)
  const exits = yield* Effect.all([Fiber.await(turn), Fiber.await(compact), ...(queued ? [Fiber.await(queued)] : [])])
  expect(exits.every(Exit.isSuccess)).toBe(true)

  return { sessionID: chat.id, hits: yield* llm.hits, messages: yield* sessions.messages({ sessionID: chat.id }) }
})

it.instance("compaction diagnostics use the runtime log directory", () =>
  Effect.gen(function* () {
    const legacy = Bun.file(path.join(Global.Path.home, ".local/share/opencode/log/compaction-debug.log"))
    const before = yield* Effect.promise(() => legacy.exists())
    const compact = yield* compactDuringTurn({})
    const text = yield* Effect.promise(() => Bun.file(path.join(Global.Path.log, "compaction-debug.log")).text())
    const decode = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          ts: Schema.String,
          event: Schema.String,
          sessionID: SessionID,
          step: Schema.Number,
          auto: Schema.optional(Schema.Boolean),
          inflight: Schema.optional(Schema.Boolean),
          resume: Schema.optional(Schema.Boolean),
          result: Schema.optional(Schema.String),
        }),
      ),
    )
    const events = text.trim().split("\n").map((line) => decode(line)).filter((event) => event.sessionID === compact.sessionID)
    expect(events.filter((event) => event.event.startsWith("compaction_task_"))).toEqual([
      expect.objectContaining({ event: "compaction_task_start", auto: false, inflight: true, resume: true }),
      expect.objectContaining({ event: "compaction_task_end", result: "continue" }),
    ])
    expect(yield* Effect.promise(() => legacy.exists())).toBe(before)
    expect(compact.hits).toHaveLength(3)
    expect(compact.messages.at(-1)?.parts.some((part) => part.type === "text" && part.text === "after compaction")).toBe(true)
  }),
  30_000,
)

it.instance("/compact during a turn answers a prompt queued before it after the summary", () =>
  Effect.gen(function* () {
    const { hits, messages } = yield* compactDuringTurn({ queued: "queued question" })

    expect(hits).toHaveLength(3)
    expect(JSON.stringify(hits[1]?.body)).toContain("do the work")
    expect(JSON.stringify(hits[1]?.body)).not.toContain("queued question")
    const wire = JSON.stringify(hits[2]?.body)
    expect(wire).toContain("Continue if you have next steps")
    expect(wire.indexOf("Continue if you have next steps")).toBeLessThan(wire.indexOf("queued question"))
    const summary = messages.find((msg) => msg.info.role === "assistant" && msg.info.summary)
    const last = messages.at(-1)
    expect(last?.info.role).toBe("assistant")
    expect(last?.parts.some((part) => part.type === "text" && part.text === "after compaction")).toBe(true)
    const answered = messages.find((msg) => msg.info.id === (last?.info.role === "assistant" && last.info.parentID))
    expect(answered?.parts.some((part) => part.type === "text" && part.text === "queued question")).toBe(true)
    expect(answered!.info.id > summary!.info.id).toBe(true)
  }),
  30_000,
)

it.instance("with queued_prompts turn_end, /compact during a turn still answers a held prompt after the summary", () =>
  Effect.gen(function* () {
    const { hits, messages } = yield* compactDuringTurn({
      queued: "queued question",
      config: { queued_prompts: "turn_end" },
    })

    expect(hits).toHaveLength(3)
    expect(JSON.stringify(hits[1]?.body)).not.toContain("queued question")
    const wire = JSON.stringify(hits[2]?.body)
    expect(wire).toContain("Continue if you have next steps")
    expect(wire.indexOf("Continue if you have next steps")).toBeLessThan(wire.indexOf("queued question"))
    const summary = messages.find((msg) => msg.info.role === "assistant" && msg.info.summary)
    const last = messages.at(-1)
    const answered = messages.find((msg) => msg.info.id === (last?.info.role === "assistant" && last.info.parentID))
    expect(answered?.parts.some((part) => part.type === "text" && part.text === "queued question")).toBe(true)
    expect(answered!.info.id > summary!.info.id).toBe(true)
  }),
  30_000,
)

const takeover = { providerID: ProviderV2.ID.make("takeover"), modelID: ModelV2.ID.make("gpt-5.1") }
const takeoverOrigin = { client: "oh-my-openagent", version: "5.0.0+takeover", purpose: "helper" } as const
const takeoverConfig = (url: string, queued_prompts: ConfigV1.Info["queued_prompts"]) => {
  const base = providerCfg(url)
  return {
    ...base,
    queued_prompts,
    provider: {
      ...base.provider,
      takeover: {
        npm: "@ai-sdk/openai",
        options: { apiKey: "test-key", baseURL: url },
        models: {
          [takeover.modelID]: {
            ...base.provider.test.models["test-model"],
            id: takeover.modelID,
            reasoning: true,
            variants: { high: { reasoningEffort: "high" } },
          },
        },
      },
    },
    agent: { plan: { prompt: "Selected agent instructions" } },
  } satisfies Partial<ConfigV1.Info>
}

for (const timing of ["before summary", "before summary with turn_end", "during summary while paused"] as const) {
  it.instance(`a profile chosen ${timing} receives the continuation and its prompt in the first post-summary request`, () =>
    Effect.gen(function* () {
      const paused = timing === "during summary while paused"
      const { llm } = yield* useServerConfig((url) => ({
        ...takeoverConfig(url, timing === "before summary" ? "next_step" : "turn_end"),
        // Matching by model, the later prompt would take the selected one back to the turn's own model.
        ...(timing === "before summary" && { queued_prompts_match: "profile" as const }),
      }))
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const compaction = yield* SessionCompaction.Service
      const chat = yield* sessions.create({ title: "Pinned", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
      const sessionID = chat.id
      const step = yield* Deferred.make<void>()
      const summary = yield* Deferred.make<void>()
      yield* llm.push(reply().tool("first", { value: "first" }).wait(deferredAsPromise(step)))
      yield* llm.hold("summary of the work", deferredAsPromise(summary))
      yield* llm.text("answer to the chosen prompt")
      yield* llm.text("answer to the later cohort")

      const turn = yield* prompt.prompt({
        sessionID, agent: "build", model: ref, promptOrigin: takeoverOrigin,
        parts: [{ type: "text", text: "original work" }],
      }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      if (paused) {
        yield* Deferred.succeed(step, undefined)
        yield* llm.wait(2)
        yield* prompt.pause({ sessionID })
        yield* prompt.prompt({
          sessionID, agent: "build", model: ref, noReply: true,
          parts: [{ type: "text", text: "stale OMO route <!-- OMO_INTERNAL_INITIATOR -->" }],
        })
      }
      const selected = yield* prompt.prompt({
        sessionID, agent: "plan", model: takeover, variant: "high", noReply: !paused,
        system: "Selected prompt instructions", promptOrigin: { ...takeoverOrigin, purpose: "review" },
        parts: [{ type: "text", text: "selected queued prompt", metadata: { testAnnotation: "preserved" } }],
      })
      const laterID = MessageID.ascending()
      // A prompt, not a note: a note left at the turn's end waits for the next turn.
      const later = yield* prompt.prompt({
        sessionID, messageID: laterID, agent: "build", model: ref, noReply: paused,
        parts: [{ type: "text", text: "later profile cohort" }],
      }).pipe(Effect.forkChild)
      yield* stored(sessionID, laterID)
      if (!paused) yield* Deferred.succeed(step, undefined)
      yield* llm.wait(2)
      yield* Deferred.succeed(summary, undefined)
      yield* Fiber.join(turn)
      yield* Fiber.join(later)
      if (paused) {
        expect(yield* llm.calls).toBe(2)
        yield* prompt.unpause({ sessionID })
        yield* prompt.loop({ sessionID })
      }

      const hits = yield* llm.hits
      expect(hits.map((hit) => hit.body.model)).toEqual([ref.modelID, ref.modelID, takeover.modelID, ref.modelID])
      expect(JSON.stringify(hits[1]?.body)).not.toContain("selected queued prompt")
      const messages = yield* sessions.messages({ sessionID })
      const continuation = messages.find((msg) => msg.parts.some((part) => part.type === "text" && part.metadata?.compaction_continue))
      const part = continuation?.parts[0]
      if (!continuation || part?.type !== "text") throw new Error("Expected the persisted synthetic continuation")
      expect(continuation.info).toMatchObject({ role: "user", agent: "plan", model: { ...takeover, variant: "high" }, promptOrigin: takeoverOrigin })
      expect(part.synthetic).toBe(true)
      const copied = messages.find((msg) => msg.parts.some((part) => part.type === "text" && part.text === "selected queued prompt"))
      if (!copied) throw new Error("Expected the queued prompt after the continuation")
      expect(copied.info).toMatchObject({ system: "Selected prompt instructions", promptOrigin: { ...takeoverOrigin, purpose: "review" } })
      expect(copied.parts[0]).toMatchObject({ metadata: { testAnnotation: "preserved" } })
      expect(messages.map((msg) => msg.info.id)).not.toContain(selected.info.id)
      expect(messages[messages.indexOf(continuation) + 1]?.info.id).toBe(copied.info.id)
      const first = hits[2]?.body
      expect(first?.reasoning).toMatchObject({ effort: "high" })
      const wire = JSON.stringify(first)
      expect(wire).toContain("Selected agent instructions")
      expect(wire).toContain("Selected prompt instructions")
      if (paused) expect(wire).toContain("stale OMO route")
      expect(wire).toContain(part.text)
      expect(wire.indexOf(part.text)).toBeLessThan(wire.indexOf("selected queued prompt"))
      expect(wire).not.toContain("later profile cohort")
      expect(JSON.stringify(hits[3]?.body)).toContain("later profile cohort")
    }),
    30_000,
  )
}

it.instance("a prompt on another profile takes over a pending automatic compaction, summary included", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
    const original = yield* prompt.prompt({
      sessionID, agent: "build", model: ref, noReply: true, parts: [{ type: "text", text: "work on the old route" }],
    })
    yield* llm.text("worked")
    yield* prompt.loop({ sessionID })
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true, continuationMessageID: original.info.id })
    yield* llm.text("the summary")
    yield* llm.text("answer on the chosen route")
    yield* llm.text("unexpected extra response")

    const result = yield* prompt.prompt({
      sessionID, agent: "plan", model: takeover, variant: "high", parts: [{ type: "text", text: "go on with this instead" }],
    })

    const hits = yield* llm.hits
    expect(hits.map((hit) => hit.body.model)).toEqual([ref.modelID, takeover.modelID, takeover.modelID])
    const wire = JSON.stringify(hits[2]?.body)
    const continued = "Continue if you have next steps"
    expect(wire).toContain(continued)
    expect(wire.indexOf(continued)).toBeLessThan(wire.indexOf("go on with this instead"))
    expect(JSON.stringify(hits[1]?.body)).not.toContain("go on with this instead")
    expect(result.info).toMatchObject({ role: "assistant", agent: "plan", modelID: takeover.modelID })
  }),
  30_000,
)

for (const promptOrigin of [undefined, takeoverOrigin]) {
  it.instance(`a prompt sent after the summary of a paused turn takes over its continuation${promptOrigin ? ", which keeps its origin" : ""}`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "turn_end"))
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const compaction = yield* SessionCompaction.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      const step = yield* Deferred.make<void>()
      const summary = yield* Deferred.make<void>()
      yield* llm.push(reply().tool("first", { value: "first" }).wait(deferredAsPromise(step)))
      yield* llm.hold("summary of the work", deferredAsPromise(summary))
      yield* llm.text("answer to the chosen prompt")
      yield* llm.text("answer to the later prompt")
      const turn = yield* prompt.prompt({
        sessionID, agent: "build", model: ref, promptOrigin, parts: [{ type: "text", text: "original work" }],
      }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      yield* Deferred.succeed(step, undefined)
      yield* llm.wait(2)
      yield* prompt.pause({ sessionID })
      yield* Deferred.succeed(summary, undefined)
      yield* Fiber.join(turn)
      yield* prompt.prompt({
        sessionID, agent: "plan", model: takeover, variant: "high", noReply: true,
        parts: [{ type: "text", text: "go on with this instead" }],
      })
      yield* prompt.prompt({ sessionID, agent: "build", model: ref, noReply: true, parts: [{ type: "text", text: "and then this" }] })
      yield* prompt.unpause({ sessionID })
      yield* prompt.loop({ sessionID })

      const hits = yield* llm.hits
      expect(hits.map((hit) => hit.body.model)).toEqual([ref.modelID, ref.modelID, takeover.modelID, ref.modelID])
      const wire = JSON.stringify(hits[2]?.body)
      expect(wire.indexOf(goOn)).toBeGreaterThan(0)
      expect(wire.indexOf(goOn)).toBeLessThan(wire.indexOf("go on with this instead"))
      expect(wire).not.toContain("and then this")
      const continuation = (yield* sessions.messages({ sessionID })).find((msg) =>
        msg.parts.some((part) => part.type === "text" && part.metadata?.compaction_continue))
      expect(continuation?.info).toMatchObject({ role: "user", agent: "plan", model: { ...takeover, variant: "high" } })
      expect(continuation?.info.role === "user" && continuation.info.promptOrigin).toEqual(promptOrigin)
    }),
    30_000,
  )
}

for (const phase of ["pending", "streaming"] as const) {
  it.instance(`after the user cancels a ${phase} compaction, machine input is answered and their next prompt continues the work`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const compaction = yield* SessionCompaction.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
      const gate = yield* Deferred.make<void>()
      const summary = yield* Deferred.make<void>()
      const original = MessageID.ascending()
      yield* llm.hold("interrupted work", deferredAsPromise(gate))
      const turn = yield* prompt.prompt({
        sessionID, messageID: original, agent: "build", model: ref, promptOrigin: takeoverOrigin,
        parts: [{ type: "text", text: "work before cancellation" }],
      }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true, continuationMessageID: original })
      if (phase === "streaming") {
        yield* llm.hold("interrupted summary", deferredAsPromise(summary))
        yield* Deferred.succeed(gate, undefined)
        yield* llm.wait(2)
      }
      yield* prompt.cancel(sessionID, { requester: "tui" })
      yield* Fiber.join(turn)
      yield* Deferred.succeed(gate, undefined)
      yield* Deferred.succeed(summary, undefined)
      const before = phase === "streaming" ? 2 : 1
      expect(yield* llm.calls).toBe(before)

      // One reply more than the turns expected, so an unintended turn shows as a call instead of a timeout.
      yield* llm.text("first wake answered")
      yield* llm.text("second wake answered")
      yield* llm.text("served work")
      yield* llm.text("unexpected extra response")
      // The debt outlives the turn a wake gets, so the second one runs like the first.
      for (const wake of ["first machine wake", "second machine wake"]) {
        yield* prompt.prompt({
          sessionID, agent: "build", model: ref,
          parts: [{ type: "text", text: `${wake} <!-- OMO_INTERNAL_INITIATOR -->` }],
        })
        const body = JSON.stringify((yield* llm.hits).at(-1)?.body)
        expect(body).toContain(wake)
        expect(body).not.toContain("Continue if you have next steps")
      }
      expect(yield* llm.calls).toBe(before + 2)
      yield* prompt.loop({ sessionID })
      expect(yield* llm.calls).toBe(before + 2)

      yield* prompt.prompt({
        sessionID, agent: "plan", model: takeover, variant: "high",
        parts: [{ type: "text", text: "explicit work after cancellation" }],
      })
      const hits = yield* llm.hits
      expect(hits.slice(before).map((hit) => hit.body.model)).toEqual([ref.modelID, ref.modelID, takeover.modelID])
      const messages = yield* sessions.messages({ sessionID })
      const continuations = messages.flatMap((msg) => msg.parts.filter((part) => part.type === "text" && part.metadata?.compaction_continue))
      expect(continuations).toHaveLength(1)
      const part = continuations[0]
      if (part?.type !== "text") throw new Error("Expected the persisted synthetic continuation")
      const wire = JSON.stringify(hits.at(-1)?.body)
      expect(wire).toContain(part.text)
      expect(wire.indexOf(part.text)).toBeLessThan(wire.indexOf("explicit work after cancellation"))
      expect(wire).not.toContain("interrupted summary")
    }),
    30_000,
  )
}

/*
 * A turn at rest since the user canceled its automatic compaction while it summarized: two model requests so far. With
 * `usage` over the limit the compaction is the engine's own and the next step needs another; without, it is made by
 * hand and the conversation stays small.
 */
/** A person ends the turn, with Stop or by the name of its run. */
const stopRun = Effect.fnUntraced(function* (prompt: SessionPrompt.Interface, sessionID: SessionID, byName: boolean) {
  const how = { requester: "tui", endsTurn: true } as const
  if (!byName) return yield* prompt.cancel(sessionID, how)
  const run = yield* (yield* SessionRunState.Service).current(sessionID)
  if (!run) return yield* Effect.die(new Error("no run to stop"))
  expect(yield* prompt.cancelRun(sessionID, run, how)).toBe(true)
})

const canceledCompaction = Effect.fn("test.canceledCompaction")(function* (input: {
  queued_prompts?: ConfigV1.Info["queued_prompts"]
  usage?: number
  /** A wake that arrives during the interrupted step, before the compaction is requested. */
  wakeBefore?: string
  /** The compaction failed once before the attempt the user cancels. */
  failedOnce?: boolean
  /** Prompts answered before the canceled work, each with its answer. */
  history?: readonly (readonly [string, string])[]
  /** A person cancels it to end the turn. */
  endsTurn?: boolean
  /** They stop the run by its name instead. */
  byName?: boolean
}) {
  const { llm } = yield* useServerConfig((url) => takeoverConfig(url, input.queued_prompts ?? "next_step"))
  const sessions = yield* Session.Service
  const prompt = yield* SessionPrompt.Service
  const compaction = yield* SessionCompaction.Service
  const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
  const ask = (text: string, override: Partial<SessionPrompt.PromptInput> = {}) =>
    prompt.prompt({ sessionID, agent: "build", model: ref, parts: [{ type: "text", text }], ...override })
  const wake = (text: string) => ask(`${text} <!-- OMO_INTERNAL_INITIATOR -->`)
  for (const [question, answer] of input.history ?? []) {
    const { info } = yield* ask(question, { noReply: true })
    const { id: messageID } = yield* sessions.createMessage({
      id: MessageID.ascending(), sessionID, role: "assistant", parentID: info.id, finish: "stop",
      mode: "build", agent: "build", modelID: ref.modelID, providerID: ref.providerID, cost: 0,
      path: { cwd: "/", root: "/" }, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: Date.now(), completed: Date.now() },
    })
    yield* sessions.updatePart({ id: PartID.ascending(), messageID, sessionID, type: "text", text: answer })
  }
  // Cancels the compaction that follows the step `turn` is in.
  const cancelCompaction = Effect.fnUntraced(function* (turn: Fiber.Fiber<unknown, unknown>, gate: Deferred.Deferred<void>) {
    const calls = yield* llm.calls
    yield* llm.push(reply().hang())
    if (!input.usage) yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
    if (input.failedOnce) {
      const request = (yield* sessions.messages({ sessionID })).findLast((msg) => msg.info.role === "user")
      if (!request) throw new Error("no compaction request")
      yield* sessions.createMessage({
        id: MessageID.ascending(), sessionID, role: "assistant", parentID: request.info.id, summary: true,
        mode: "compaction", agent: "compaction", modelID: ref.modelID, providerID: ref.providerID, cost: 0,
        path: { cwd: "/", root: "/" }, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: Date.now(), completed: Date.now() },
        error: new SessionV1.ContextOverflowError({ message: "too large" }).toObject(),
      })
    }
    yield* Deferred.succeed(gate, undefined)
    yield* llm.wait(calls + 1)
    if (input.byName) yield* stopRun(prompt, sessionID, true)
    else yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: input.endsTurn })
    yield* Fiber.await(turn)
  })
  const step = (gate: Deferred.Deferred<void>) =>
    reply().tool("first", { value: "first" }).usage({ input: input.usage ?? 100, output: 10 }).wait(deferredAsPromise(gate))
  const gate = yield* Deferred.make<void>()
  yield* llm.push(step(gate))
  const turn = yield* ask("canceled work", { promptOrigin: takeoverOrigin }).pipe(Effect.forkChild)
  yield* llm.wait(1)
  if (input.wakeBefore) {
    const messageID = MessageID.ascending()
    yield* ask(`${input.wakeBefore} <!-- OMO_INTERNAL_INITIATOR -->`, { messageID }).pipe(Effect.forkChild)
    yield* stored(sessionID, messageID)
  }
  yield* cancelCompaction(turn, gate)
  expect(yield* llm.calls).toBe(2)
  const requests = llm.hits.pipe(Effect.map((hits) => hits.slice(2).map((hit) => JSON.stringify(hit.body))))
  const continuations = sessions.messages({ sessionID }).pipe(Effect.map((msgs) =>
    msgs.flatMap((msg) => msg.parts.filter((part) => part.type === "text" && part.metadata?.compaction_continue))))
  return { llm, sessions, prompt, compaction, sessionID, ask, wake, step, cancelCompaction, requests, continuations }
})

const goOn = "Continue if you have next steps"
const otherProfile = { agent: "plan", model: takeover, variant: "high" }

for (const [queued_prompts, name, override] of [
  ["next_step", "another", otherProfile],
  ["next_step", "the same", {}],
  ["next_step", "another agent's", { agent: "plan" }],
  ["turn_end", "the same", {}],
] as const) {
  it.instance(
    `with ${queued_prompts}, a prompt on ${name} profile sent during a machine turn's tools continues the canceled work`,
    () =>
      Effect.gen(function* () {
        const { llm, sessionID, ask, wake, step, requests, continuations } = yield* canceledCompaction({ queued_prompts })
        const gate = yield* Deferred.make<void>()
        yield* llm.push(step(gate))
        yield* llm.text("one answer")
        yield* llm.text("another answer")
        const machine = yield* wake("machine wake").pipe(Effect.forkChild)
        yield* llm.wait(3)
        const messageID = MessageID.ascending()
        const person = yield* ask("the person's prompt", { ...override, messageID }).pipe(Effect.forkChild)
        yield* stored(sessionID, messageID)
        yield* Deferred.succeed(gate, undefined)
        yield* Fiber.join(machine)
        yield* Fiber.join(person)

        const sent = yield* requests
        expect(sent[0]).toContain("machine wake")
        const answered = sent.filter((body) => body.includes("the person's prompt"))
        expect(answered).toHaveLength(1)
        expect(occurrences(answered[0]!, goOn)).toBe(1)
        expect(answered[0]!.indexOf(goOn)).toBeLessThan(answered[0]!.indexOf("the person's prompt"))
        expect(yield* continuations).toHaveLength(1)
      }),
    30_000,
  )
}

const profileOf = Effect.fnUntraced(function* (sessionID: SessionID, text: string) {
  const messages = yield* (yield* Session.Service).messages({ sessionID })
  const asked = messages.find(({ info, parts }) =>
    info.role === "user" && parts.some((part) => part.type === "text" && part.text === text))
  return asked?.info.role === "user" ? [asked.info.agent, asked.info.model.modelID] : undefined
})

it.instance("canceled work is still taken up when a failed step left a selection for the prompt behind it", () =>
  Effect.gen(function* () {
    const { llm, sessionID, prompt, ask, wake, requests, continuations } = yield* canceledCompaction({})
    const gate = yield* Deferred.make<void>()
    yield* llm.push(httpError(400, { error: { message: "refused" } }, deferredAsPromise(gate)))
    yield* llm.text("one answer")
    yield* llm.text("another answer")
    const machine = yield* wake("machine wake").pipe(Effect.forkChild)
    yield* llm.wait(3)
    yield* prompt.pause({ sessionID })
    yield* ask("the person's prompt")
    yield* prompt.unpause({ sessionID, selection: { agent: "plan", model: ref } })
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.await(machine)
    yield* llm.wait(4)
    yield* pollWithTimeout(continuations.pipe(Effect.map((parts) => parts.length > 0 || undefined)), "the canceled work was not taken up")

    const answered = (yield* requests).filter((body) => body.includes("the person's prompt"))
    expect(occurrences(answered[0]!, goOn)).toBe(1)
    expect(answered[0]!.indexOf(goOn)).toBeLessThan(answered[0]!.indexOf("the person's prompt"))
    expect(yield* continuations).toHaveLength(1)
    // Taking the canceled work up stores the prompt under a new ID.
    expect(yield* profileOf(sessionID, "the person's prompt")).toEqual(["plan", ref.modelID])
  }),
  30_000,
)

for (const queued_prompts of ["next_step", "turn_end"] as const) {
  it.instance(`with ${queued_prompts}, a prompt for another model after a canceled compaction is read with the work it continues`, () =>
    Effect.gen(function* () {
      const { llm, ask, step, requests } = yield* canceledCompaction({ queued_prompts })
      const gate = yield* Deferred.make<void>()
      yield* Deferred.succeed(gate, undefined)
      yield* llm.push(step(gate))
      yield* llm.text("done instead")
      yield* llm.text("unexpected extra response")
      yield* ask("do this instead", otherProfile)

      const sent = yield* requests
      expect(sent).toHaveLength(2)
      expect((yield* llm.hits).slice(-2).map((hit) => hit.body.model)).toEqual([takeover.modelID, takeover.modelID])
      for (const body of sent) {
        expect(body.indexOf(goOn)).toBeGreaterThan(0)
        expect(body.indexOf(goOn)).toBeLessThan(body.indexOf("do this instead"))
      }
    }),
    30_000,
  )
}

it.instance("a person who goes back to the canceled work's own model has it and both prompts read there", () =>
  Effect.gen(function* () {
    const { llm, ask, requests } = yield* canceledCompaction({})
    yield* llm.text("one answer")
    yield* llm.text("unexpected extra response")
    yield* ask("for the other model", { ...otherProfile, noReply: true })
    yield* ask("back on the first model")

    const sent = yield* requests
    expect(sent).toHaveLength(1)
    expect((yield* llm.hits).at(-1)?.body.model).toBe(ref.modelID)
    const at = [goOn, "for the other model", "back on the first model"].map((text) => sent[0]!.indexOf(text))
    expect(at[0]).toBeGreaterThan(0)
    expect(at).toEqual(at.toSorted((left, right) => left - right))
  }),
  30_000,
)

it.instance("a person who goes back to a machine turn's model has the canceled work and both prompts read there", () =>
  Effect.gen(function* () {
    const { llm, sessionID, ask, wake, step, requests, continuations } = yield* canceledCompaction({})
    const gate = yield* Deferred.make<void>()
    yield* llm.push(step(gate))
    yield* llm.text("one answer")
    yield* llm.text("unexpected extra response")
    const machine = yield* wake("machine wake").pipe(Effect.forkChild)
    yield* llm.wait(3)
    const people = yield* queueInputs([
      typedInput(sessionID, "for the other model", otherProfile), typedInput(sessionID, "back on the first model"),
    ])
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.join(machine)
    for (const person of people) yield* Fiber.join(person)

    const sent = yield* requests
    expect(sent).toHaveLength(2)
    expect((yield* llm.hits).at(-1)?.body.model).toBe(ref.modelID)
    const at = [goOn, "for the other model", "back on the first model"].map((text) => sent[1]!.indexOf(text))
    expect(at[0]).toBeGreaterThan(0)
    expect(at).toEqual(at.toSorted((left, right) => left - right))
    expect(occurrences(sent[1]!, goOn)).toBe(1)
    expect(yield* continuations).toHaveLength(1)
  }),
  30_000,
)

it.instance("a delivery for another model after a canceled compaction is answered on it, not held behind the canceled turn", () =>
  Effect.gen(function* () {
    const { llm, ask, requests } = yield* canceledCompaction({})
    const text = "delivered prompt"
    yield* llm.text("delivery answered")
    yield* llm.text("unexpected extra response")

    yield* ask(text, {
      ...otherProfile, parts: [{ type: "text", text, metadata: { vibeterm: { schema: 1, provenance: { modelText: text } } } }],
    })

    expect(yield* requests).toHaveLength(1)
    expect((yield* llm.hits).at(-1)?.body.model).toBe(takeover.modelID)
    expect((yield* requests)[0]).toContain(text)
    expect((yield* requests)[0]).not.toContain(goOn)
  }),
  30_000,
)

for (const [name, route] of [["the canceled turn's", { agent: "build", model: ref }], ["another", otherProfile]] as const) {
  it.instance(`OMO's continuation of a background task on ${name} route runs there and does not bring canceled work back`, () =>
    Effect.gen(function* () {
      const { llm, ask, requests, continuations } = yield* canceledCompaction({})
      yield* llm.text("task continued")
      yield* llm.text("the answer")
      const text = "go on with the task"
      yield* ask(text, {
        promptOptions: route, promptOrigin: { ...takeoverOrigin, purpose: "subagent" },
        parts: [{ type: "text", text, metadata: { omoInternal: true } }],
      })

      expect(yield* requests).toHaveLength(1)
      expect((yield* llm.hits).at(-1)?.body.model).toBe(route.model.modelID)
      expect((yield* requests)[0]).toContain(text)
      expect((yield* requests)[0]).not.toContain(goOn)
      expect(yield* continuations).toHaveLength(0)

      yield* ask("the person's prompt")
      expect(occurrences((yield* requests)[1]!, goOn)).toBe(1)
    }),
    30_000,
  )
}

it.instance("a command runs while canceled work is owed, and the work still waits for the next prompt", () =>
  Effect.gen(function* () {
    const { llm, sessions, prompt, compaction, sessionID, ask, requests, continuations } = yield* canceledCompaction({})
    const command = yield* sessions.createMessage({
      id: MessageID.ascending(), sessionID, role: "user", agent: "build", model: ref, time: { created: Date.now() },
    })
    yield* addSubtask(sessionID, command.id)
    yield* llm.text("subagent answer")
    yield* llm.text("answer about the subagent")
    yield* prompt.loop({ sessionID })
    expect((yield* requests)[0]).toContain("look into the cache key path")

    const before = yield* llm.calls
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
    yield* llm.text("summary of everything")
    yield* prompt.loop({ sessionID })
    expect(yield* llm.calls).toBe(before + 1)

    yield* llm.text("the answer")
    yield* ask("the person's prompt")
    const sent = (yield* requests).at(-1)!
    expect(sent).toContain("summary of everything")
    expect(occurrences(sent, goOn)).toBe(1)
    expect(sent.indexOf(goOn)).toBeLessThan(sent.indexOf("the person's prompt"))
    expect(yield* continuations).toHaveLength(1)
  }),
  30_000,
)

it.instance("two compactions canceled in a row are settled by one continuation", () =>
  Effect.gen(function* () {
    const { llm, ask, wake, step, cancelCompaction, requests, continuations } = yield* canceledCompaction({})
    const gate = yield* Deferred.make<void>()
    yield* llm.push(step(gate))
    const machine = yield* wake("machine wake").pipe(Effect.forkChild)
    yield* llm.wait(3)
    yield* cancelCompaction(machine, gate)
    yield* llm.text("first answer")
    yield* llm.text("second answer")

    yield* ask("the person's prompt")
    yield* ask("the prompt after it")

    expect(yield* llm.calls).toBe(6)
    for (const body of (yield* requests).slice(2)) expect(occurrences(body, goOn)).toBe(1)
    expect(yield* continuations).toHaveLength(1)
  }),
  30_000,
)

it.instance("two compactions a full conversation needed, canceled in a row, are settled by one continuation", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, ask, wake, requests } = yield* canceledCompaction({ usage: 95_000 })
    yield* llm.push(reply().hang())
    const machine = yield* wake("machine wake").pipe(Effect.forkChild)
    yield* llm.wait(3)
    yield* prompt.cancel(sessionID, { requester: "tui" })
    yield* Fiber.await(machine)
    yield* llm.text("summary of everything")
    yield* llm.text("first answer")
    yield* llm.text("second answer")

    yield* ask("the person's prompt")
    yield* ask("the prompt after it")

    const sent = yield* requests
    expect(sent).toHaveLength(4)
    expect(sent[2]).toContain("the person's prompt")
    for (const body of sent.slice(2)) expect(occurrences(body, goOn)).toBe(1)
  }),
  30_000,
)

for (const failed of [false, true]) it.instance(`canceled work whose step is too long to be kept is asked for once ${failed ? "when the summary fails" : "behind the summary"}`, () =>
  Effect.gen(function* () {
    const { llm, sessions, sessionID, ask, requests, continuations } = yield* canceledCompaction({ usage: 95_000 })
    const step = (yield* sessions.messages({ sessionID })).findLast(({ info }) => info.role === "assistant" && !info.summary)
    if (!step) return yield* Effect.die(new Error("no step was stored"))
    yield* sessions.updatePart({
      id: PartID.ascending(), messageID: step.info.id, sessionID, type: "text", text: "a long answer ".repeat(8_000),
    })
    if (failed) yield* llm.error(400, { error: { message: "no summary now" } })
    if (!failed) yield* llm.text("summary of everything")
    yield* llm.text("the answer")

    yield* ask("the person's prompt")

    const last = (yield* requests).at(-1)!
    expect(last.includes("summary of everything")).toBe(!failed)
    expect(last).toContain("the person's prompt")
    expect(occurrences(last, goOn)).toBe(1)
    const [stored, ...others] = yield* continuations
    expect(others).toEqual([])
    // What the canceled compaction left stays settled, whichever request to go on is there now.
    expect(stored?.type === "text" && stored.metadata?.compaction_recovered).toHaveLength(1)
  }),
  30_000,
)

it.instance("a /compact before any step has read that a person ended the work tells the summary so", () =>
  Effect.gen(function* () {
    const { llm, sessions, prompt, compaction, sessionID, requests } = yield* canceledCompaction({ usage: 95_000, endsTurn: true })
    // It cannot move behind the summary, so the turn goes on for it, and is told what a person ended.
    yield* receipt(sessionID)
    for (const text of ["the summary", "the outcome's answer"]) yield* llm.text(text)
    yield* prompt.loop({ sessionID })
    expect((yield* requests).at(-1)).toContain("Do not take that work up again")
    // As after a restart that came before the first step behind the summary.
    const steps = (yield* sessions.messages({ sessionID })).filter(({ info }) => info.role === "assistant" && !info.summary)
    yield* sessions.removeMessage({ sessionID, messageID: steps.at(-1)!.info.id })

    for (const text of ["the second summary", "the answer"]) yield* llm.text(text)
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
    yield* prompt.loop({ sessionID })

    const [summarized, last] = (yield* requests).slice(-2)
    expect(summarized).toContain("Do not take that work up again")
    expect(last).toContain("the second summary")
  }),
  30_000,
)

/*
 * A person's ESC, in contrast to a cancel that only stops the turn, ends the work: their next prompt is answered without
 * a request to go on with it, whether the conversation needs the compaction again or not.
 */
for (const usage of [undefined, 95_000]) for (const [who, override] of [["the same model", {}], ["another model", otherProfile]] as const) {
  it.instance(`after a person's ESC in an automatic compaction ${usage ? "a full conversation needed" : "requested by hand"}, their prompt on ${who} is answered without the ended work`, () =>
    Effect.gen(function* () {
      const { llm, ask, requests, continuations } = yield* canceledCompaction({ usage, endsTurn: true })
      if (usage) yield* llm.text("the summary")
      yield* llm.text("the answer")
      yield* llm.text("unexpected extra response")
      yield* ask("the person's question", override)

      const sent = yield* requests
      expect(sent).toHaveLength(usage ? 2 : 1)
      expect(sent.at(-1)).toContain("the person's question")
      if (usage) expect(sent.at(-1)).toContain("the summary")
      for (const body of sent) expect(body).not.toContain(goOn)
      expect(yield* continuations).toEqual([])

      yield* llm.text("the later answer")
      yield* ask("a later question", override)
      expect((yield* requests).at(-1)).not.toContain(goOn)
    }),
    30_000,
  )
}

for (const byName of [false, true]) for (const asked of [false, true]) {
  it.instance(`a note that comes after a person ${byName ? "stopped an automatic compaction by name" : "pressed ESC in an automatic compaction"} ${asked ? "is answered when they ask for it" : "waits for their next prompt"}, without the ended work`, () =>
    Effect.gen(function* () {
      const { llm, prompt, sessionID, ask, requests, continuations } = yield* canceledCompaction({ endsTurn: true, byName })
      for (const text of ["the answer", "unexpected extra response"]) yield* llm.text(text)
      // As the end of a call is told that the stop left running.
      const messageID = MessageID.ascending()
      yield* ask("the background result", { messageID, noReply: true })
      expect(yield* requests).toEqual([])

      if (asked) {
        expect(yield* prompt.sendNow(sessionID, messageID)).toEqual([messageID])
        yield* awaitWithTimeout(llm.wait(3), "the note was never answered", "10 seconds")
        const status = yield* SessionStatus.Service
        yield* pollWithTimeout(
          Effect.map(status.get(sessionID), ({ type }) => type === "idle" || undefined), "the session never became idle", "10 seconds")
      } else yield* ask("the person's question")

      const sent = yield* requests
      expect(sent).toHaveLength(1)
      expect(occurrences(sent[0]!, "the background result")).toBe(1)
      expect(sent[0]).not.toContain(goOn)
      expect(yield* continuations).toEqual([])
    }),
    30_000,
  )
}

for (const usage of [undefined, 95_000]) {
  it.instance(`a background result that waits when a person's ESC ends ${usage ? "a needed" : "an"} automatic compaction is answered, and does not bring the ended work back`, () =>
    Effect.gen(function* () {
      const { llm, ask, wake, requests, continuations } = yield* canceledCompaction({ usage, endsTurn: true, wakeBefore: "background result" })
      for (const text of [...(usage ? ["the summary"] : []), "the wake's answer", "the answer", "unexpected extra response"]) yield* llm.text(text)
      yield* wake("another result")
      const woken = yield* requests
      expect(woken).toHaveLength(usage ? 2 : 1)
      for (const text of ["background result", "another result"]) expect(woken.at(-1)).toContain(text)
      yield* ask("the person's question")

      const sent = yield* requests
      expect(sent).toHaveLength(usage ? 3 : 2)
      expect(sent.at(-1)).toContain("the person's question")
      for (const body of sent) expect(body).not.toContain(goOn)
      expect(yield* continuations).toEqual([])
    }),
    30_000,
  )
}

it.instance("a person's ESC in the compaction behind a finished answer leaves their next prompt without a request to go on", () =>
  Effect.gen(function* () {
    const { llm, ask, chat } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    yield* llm.text("first answer", { usage: { input: 95_000, output: 10 } })
    yield* llm.push(reply().hang())
    const first = yield* ask("first question").pipe(Effect.forkChild)
    yield* llm.wait(2)
    yield* prompt.cancel(chat.id, { requester: "tui", endsTurn: true })
    yield* Fiber.await(first)
    for (const text of ["the summary", "the answer", "unexpected extra response"]) yield* llm.text(text)
    yield* ask("second question")

    const sent = (yield* llm.hits).slice(2).map((hit) => JSON.stringify(hit.body))
    expect(sent).toHaveLength(2)
    expect(sent[0]).not.toContain("second question")
    for (const text of ["the summary", "second question"]) expect(sent[1]).toContain(text)
    expect(sent[1]).not.toContain(goOn)
  }),
  30_000,
)

it.instance("a prompt whose compaction a person ended before its first step is read with their next one, without a request to go on", () =>
  Effect.gen(function* () {
    const { llm, chat, ask } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", model: ref, noReply: true, parts: [{ type: "text", text: "first question" }] })
    yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: true })
    yield* llm.push(reply().hang())
    const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* prompt.cancel(chat.id, { requester: "tui", endsTurn: true })
    yield* Fiber.await(run)
    for (const text of ["the answer", "unexpected extra response"]) yield* llm.text(text)
    yield* ask("second question")

    const sent = (yield* llm.hits).slice(1).map((hit) => JSON.stringify(hit.body))
    expect(sent).toHaveLength(1)
    for (const text of ["first question", "second question"]) expect(sent[0]).toContain(text)
    expect(sent[0]).not.toContain(goOn)
  }),
  30_000,
)

it.instance("a person's ESC in the compaction behind a wake's answer also ends work that an earlier cancel only stopped", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, ask, wake, requests } = yield* canceledCompaction({})
    yield* llm.text("the wake's answer", { usage: { input: 95_000, output: 10 } })
    yield* llm.push(reply().hang())
    const woken = yield* wake("machine wake").pipe(Effect.forkChild)
    yield* llm.wait(4)
    yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* Fiber.await(woken)
    for (const text of ["the summary", "the answer", "unexpected extra response"]) yield* llm.text(text)
    yield* ask("the person's prompt")

    const sent = (yield* requests).slice(2)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toContain("the person's prompt")
    expect(sent[1]).not.toContain(goOn)
  }),
  30_000,
)

/** What a run finds that begins before a person's end of a compaction has reached the step in front of it, or after a crash there. */
const loseStepMark = Effect.fn("test.loseStepMark")(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  const step = (yield* sessions.messages({ sessionID })).find(({ info }) => info.role === "assistant" && !info.summary)?.info
  if (step?.role !== "assistant" || step.ended !== "cancel") throw new Error("expected a step the person had ended")
  const { ended: _, ...unmarked } = step
  yield* sessions.updateMessage(unmarked)
})

for (const [name, queued_prompts, text, override] of [
  ["a prompt on another model", "next_step", "the next input", otherProfile],
  ["a prompt on another model, with turn_end,", "turn_end", "the next input", otherProfile],
  ["a prompt on the same model, with turn_end,", "turn_end", "the next input", {}],
  ["a wake, with turn_end,", "turn_end", "the next input <!-- OMO_INTERNAL_INITIATOR -->", {}],
] as const) {
  it.instance(`${name} is answered at once when only the compaction a person ended says so`, () =>
    Effect.gen(function* () {
      const { llm, sessionID, ask, requests } = yield* canceledCompaction({ queued_prompts, endsTurn: true })
      yield* loseStepMark(sessionID)
      for (const text of ["the answer", "unexpected extra response"]) yield* llm.text(text)
      yield* ask(text, override)

      const sent = yield* requests
      expect(sent).toHaveLength(1)
      expect(sent[0]).toContain("the next input")
      expect(sent[0]).not.toContain(goOn)
      expect((yield* llm.hits).at(-1)?.body.model).toBe(override === otherProfile ? takeover.modelID : ref.modelID)
    }),
    30_000,
  )
}

// The command was stored before the compaction, so it ran first, and its step is behind the compaction's request.
it.instance("a prompt on another model is answered at once when a command ran before the compaction a person ended, and only that says so", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessions, chat, turn, command, release, messages } = yield* heldTurn(undefined, (url) => takeoverConfig(url, "next_step"))
    const compaction = yield* SessionCompaction.Service
    yield* llm.pushMatch(isSummaryHit, reply().hang())
    for (const n of [1, 2, 3]) yield* llm.textMatch(notSummaryHit, `reply ${n}`)
    const stored = yield* command(ref, "")
    yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: true })
    yield* release
    yield* pollWithTimeout(llm.hits.pipe(Effect.map((hits) => hits.some(isSummaryHit) || undefined)), "the summary was never asked for", "20 seconds")
    yield* prompt.cancel(chat.id, { requester: "tui", endsTurn: true })
    yield* Effect.all([Fiber.await(turn), Fiber.await(stored.fiber)])
    const [step] = subtaskSteps(yield* messages)
    if (step?.ended !== "cancel") throw new Error("expected the command's step to say that the person ended the turn")
    const { ended: _, ...unmarked } = step
    yield* sessions.updateMessage(unmarked)

    const before = yield* llm.calls
    yield* prompt.prompt(typedInput(chat.id, "the person's question", otherProfile))
    const sent = (yield* llm.hits).slice(before)
    expect(sent.map((hit) => hit.body.model)).toEqual([takeover.modelID])
    expect(JSON.stringify(sent[0]?.body)).toContain("the person's question")
    expect(JSON.stringify(sent[0]?.body)).not.toContain(goOn)
  }),
  { git: true },
  30_000,
)

it.instance("a loop without new input does not go on with work when only the compaction a person ended says so", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, requests } = yield* canceledCompaction({ endsTurn: true })
    yield* loseStepMark(sessionID)
    yield* llm.text("unexpected extra response")
    yield* prompt.loop({ sessionID })
    expect(yield* requests).toEqual([])
  }),
  30_000,
)

for (const first of [true, false]) {
  it.instance(`a person's end of a compaction counts though a run left another mark ${first ? "before" : "behind"} it`, () =>
    Effect.gen(function* () {
      const { llm, sessions, sessionID, ask, requests } = yield* canceledCompaction({ endsTurn: true })
      yield* loseStepMark(sessionID)
      const request = (yield* sessions.messages({ sessionID })).find((msg) => msg.parts.some((part) => part.type === "compaction"))
      const end = request?.parts.find((part) => part.type === "text" && part.metadata?.compaction_canceled === "end")
      if (end?.type !== "text") throw new Error("expected the compaction a person had ended")
      yield* sessions.updatePart({ ...end, metadata: { compaction_canceled: first ? "resume" : "end" } })
      yield* sessions.updatePart({ ...end, id: PartID.ascending(), metadata: { compaction_canceled: first ? "end" : "resume" } })
      for (const text of ["the answer", "unexpected extra response"]) yield* llm.text(text)
      yield* ask("the person's question")

      const sent = yield* requests
      expect(sent).toHaveLength(1)
      expect(sent[0]).toContain("the person's question")
      expect(sent[0]).not.toContain(goOn)
    }),
    30_000,
  )
}

for (const lost of [false, true]) it.instance(`a cancel that only stops a later compaction does not bring back the work a person had ended${lost ? ", though its step does not say so" : ""}`, () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, ask, requests } = yield* canceledCompaction({ usage: 95_000, endsTurn: true })
    if (lost) yield* loseStepMark(sessionID)
    yield* llm.push(reply().hang())
    const second = yield* ask("the second prompt").pipe(Effect.forkChild)
    yield* llm.wait(3)
    yield* prompt.cancel(sessionID, { requester: "api" })
    yield* Fiber.await(second)
    for (const text of ["the summary", "the answer", "unexpected extra response"]) yield* llm.text(text)
    yield* ask("the third prompt")

    const sent = (yield* requests).slice(1)
    expect(sent).toHaveLength(2)
    for (const text of ["the second prompt", "the third prompt"]) expect(sent[1]).toContain(text)
    expect(sent[1]).not.toContain(goOn)
  }),
  30_000,
)

for (const ends of [true, false]) for (const auto of [true, false]) {
  it.instance(`${ends ? "a person's ESC" : "a cancel"} in a step behind which ${auto ? "an automatic compaction" : "/compact"} waits ${ends ? "ends the work" : "leaves the work to their next prompt"}`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
      const compaction = yield* SessionCompaction.Service
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      yield* llm.push(reply().hang())
      const turn = yield* prompt.prompt(typedInput(sessionID, "the work")).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto })
      yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: ends })
      yield* Fiber.await(turn)
      for (const text of ["the answer", "unexpected extra response"]) yield* llm.text(text)
      yield* prompt.prompt(typedInput(sessionID, "the person's question"))

      const sent = (yield* llm.hits).slice(1).map((hit) => JSON.stringify(hit.body))
      expect(sent).toHaveLength(1)
      expect(sent[0]).toContain("the person's question")
      expect(occurrences(sent[0]!, goOn)).toBe(ends ? 0 : 1)
    }),
    30_000,
  )
}

it.instance("a person's ESC also ends work that an earlier cancel only stopped", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, ask, wake, requests } = yield* canceledCompaction({ usage: 95_000 })
    yield* llm.push(reply().hang())
    const second = yield* wake("machine wake").pipe(Effect.forkChild)
    yield* llm.wait(3)
    yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* Fiber.await(second)
    for (const text of ["the summary", "the answer", "unexpected extra response"]) yield* llm.text(text)
    yield* ask("the person's prompt")

    const sent = yield* requests
    expect(sent).toHaveLength(3)
    expect(sent[2]).toContain("the person's prompt")
    expect(sent[2]).not.toContain(goOn)
  }),
  30_000,
)

for (const ends of [true, false]) for (const usage of [undefined, 95_000]) {
  it.instance(`${ends ? "a person's ESC" : "a cancel"} in a wake's step ${ends ? "also ends" : "keeps"} the work that an earlier cancel left waiting${usage ? " and a summary since then carried over" : ""}`, () =>
    Effect.gen(function* () {
      const { llm, prompt, sessionID, ask, wake, requests } = yield* canceledCompaction({ usage })
      if (usage) yield* llm.text("the summary")
      yield* llm.push(reply().hang())
      const woken = yield* wake("machine wake").pipe(Effect.forkChild)
      const before = usage ? 2 : 1
      yield* llm.wait(2 + before)
      yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: ends })
      yield* Fiber.await(woken)
      for (const text of ["the answer", "unexpected extra response"]) yield* llm.text(text)
      yield* ask("the person's prompt")

      const sent = (yield* requests).slice(before)
      expect(sent).toHaveLength(1)
      expect(sent[0]).toContain("the person's prompt")
      expect(occurrences(sent[0]!, goOn)).toBe(ends ? 0 : 1)
    }),
    30_000,
  )
}

/** A subagent is stopped through its parent, and the parent's next task call goes to the same subagent. */
for (const ends of [true, false]) for (const which of ["a subagent", "a subagent's own subagent", "a background subagent"] as const) {
  it.instance(`${ends ? "a person's ESC in" : "a plain abort of"} the parent ${ends ? "ends" : "only stops"} the work of ${which} that is being compacted`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({
        ...providerCfg(url), subagent_depth: 2, agent: { general: { permission: { task: "allow" as const } } },
      }))
      const jobs = yield* BackgroundJob.Service
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      const nested = which === "a subagent's own subagent"
      const task = { description: "look", prompt: "the first task", subagent_type: "general" }
      yield* llm.tool("task", task)
      if (nested) yield* llm.tool("task", task)
      yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
      yield* llm.push(reply().hang())
      const turn = yield* prompt.prompt(typedInput(sessionID, "the work")).pipe(Effect.forkChild)
      yield* llm.wait(nested ? 4 : 3)
      const child = (yield* sessions.children(sessionID))[0]!
      const stopped = nested ? (yield* sessions.children(child.id))[0]! : child
      if (which === "a background subagent") {
        yield* llm.text("the parent's answer")
        yield* jobs.promote(stopped.id)
        yield* Fiber.join(turn)
      }
      yield* prompt.cancel(sessionID, { requester: ends ? "tui" : "api", endsTurn: ends })
      yield* Fiber.await(turn)
      const calls = yield* llm.calls

      yield* llm.tool("task", { ...task, prompt: "the next task", task_id: stopped.id })
      for (const text of ["the summary", "the subagent's answer", "done", "unexpected extra response"]) yield* llm.text(text)
      yield* prompt.prompt(typedInput(sessionID, "go on"))

      const sent = (yield* llm.hits).slice(calls).map((hit) => JSON.stringify(hit.body))
      expect(sent).toHaveLength(4)
      expect(sent[2]).toContain("the summary")
      expect(sent[2]).toContain("the next task")
      expect(occurrences(sent[2]!, goOn)).toBe(ends ? 0 : 1)
    }),
    30_000,
  )
}

for (const ends of [true, false]) for (const auto of [true, false]) {
  it.instance(`${ends ? "a person's ESC" : "a cancel"} between two steps, with ${auto ? "an automatic compaction" : "/compact"} pending, ${ends ? "ends the work" : "leaves the work to a person's next prompt"}`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
      const compaction = yield* SessionCompaction.Service
      const events = yield* EventV2Bridge.Service
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      const requested = yield* Deferred.make<void>()
      const between = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      // The loop says so as a step begins, before it reads the history.
      const off = yield* events.listen((event) => {
        if (event.type !== SessionStatus.Event.Status.type) return Effect.void
        const { status } = event.data as { status: SessionStatus.Info }
        if (status.type !== "busy" || status.stage?.path.at(-1)?.detail !== "2") return Effect.void
        return Deferred.succeed(between, undefined).pipe(Effect.andThen(Deferred.await(release)))
      })
      yield* Effect.addFinalizer(() => off)
      yield* llm.push(reply().tool("first", { value: "a" }).wait(deferredAsPromise(requested)))
      const turn = yield* prompt.prompt(typedInput(sessionID, "canceled work")).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto })
      yield* Deferred.succeed(requested, undefined)
      yield* awaitWithTimeout(Deferred.await(between), "the second step never began", "20 seconds")
      yield* cancelHeld(sessionID, release, { requester: "tui", endsTurn: ends })
      yield* Fiber.await(turn)
      const stopped = (yield* sessions.messages({ sessionID })).filter((msg) => msg.info.role === "assistant")
      expect(stopped.map(({ info }) => info.role === "assistant" && [info.finish, info.error])).toEqual([["tool-calls", undefined]])
      expect(yield* llm.calls).toBe(1)

      yield* llm.text("wake answered")
      yield* llm.text("the answer")
      yield* llm.text("unexpected extra response")
      yield* prompt.prompt(typedInput(sessionID, "machine wake <!-- OMO_INTERNAL_INITIATOR -->"))
      const woken = (yield* llm.inputs).slice(1).map((body) => JSON.stringify(body))
      expect(woken).toHaveLength(1)
      expect(woken[0]).toContain("machine wake")
      expect(woken[0]).not.toContain(goOn)

      yield* prompt.prompt(typedInput(sessionID, "the person's prompt"))
      const last = JSON.stringify((yield* llm.inputs).at(-1))
      expect(yield* llm.calls).toBe(3)
      expect(occurrences(last, goOn)).toBe(ends ? 0 : 1)
      if (ends) expect(last).toContain("the person's prompt")
      if (!ends) expect(last.indexOf(goOn)).toBeLessThan(last.indexOf("the person's prompt"))
    }),
    30_000,
  )
}

for (const [name, override, cut, away] of [
  ["the same profile that needs a compaction of its own keeps its place when a pause comes before", {}, "pause", false],
  ["another profile that needs a compaction of its own keeps its place when a pause comes before", otherProfile, "pause", false],
  ["the same profile that needs a compaction of its own keeps its place when a restart comes before", {}, "before", false],
  ["another profile that needs a compaction of its own keeps its place when a restart comes before", otherProfile, "before", false],
  ["the same profile that needs a compaction of its own keeps its place when a restart cuts off", {}, "during", false],
  ["another profile that needs a compaction of its own keeps its place when a restart cuts off", otherProfile, "during", false],
  ["the work's own model, after one for the model that summarizes, keeps the work there when a restart cuts off", {}, "during", true],
] as const) {
  it.instance(`a prompt on ${name} the summary`, () =>
    Effect.gen(function* () {
      const { llm, sessions, prompt, sessionID, ask, requests } = yield* canceledCompaction({ usage: 95_000 })
      const events = yield* EventV2Bridge.Service
      const pauses = yield* SessionPause.Service
      const pausing = yield* Deferred.make<void>()
      // The takeover's own compaction request is stored, and its summary has not begun.
      const off = yield* events.listen((event) => {
        if (event.type !== SessionV1.Event.PartUpdated.type) return Effect.void
        const { part } = event.data as typeof SessionV1.Event.PartUpdated.data.Type
        if (part.type !== "compaction") return Effect.void
        return prompt.pause({ sessionID }).pipe(Effect.ignore, Effect.andThen(Deferred.succeed(pausing, undefined)))
      })
      yield* Effect.addFinalizer(() => off)
      yield* llm.text("the summary")
      yield* llm.text("the answer")
      yield* llm.text("unexpected extra response")
      if (away) yield* ask("for the other model", { ...otherProfile, noReply: true })
      yield* ask("do this instead", override)
      yield* awaitWithTimeout(Deferred.await(pausing), "no compaction was requested", "20 seconds")
      yield* off
      expect(yield* llm.calls).toBe(2)
      // What a killed engine leaves is the same history without a pause to clear.
      if (cut === "pause") yield* prompt.unpause({ sessionID })
      else yield* pauses.mutate({ sessionID }, () => pauses.write(sessionID, undefined))
      if (cut === "during") {
        const request = (yield* sessions.messages({ sessionID })).findLast((msg) => msg.parts.some((part) => part.type === "compaction"))
        yield* sessions.createMessage({
          id: MessageID.ascending(), sessionID, role: "assistant", parentID: request!.info.id, summary: true,
          mode: "compaction", agent: "compaction", modelID: takeover.modelID, providerID: takeover.providerID, cost: 0,
          path: { cwd: "/", root: "/" }, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now() },
        })
      }
      yield* prompt.loop({ sessionID })

      const sent = yield* requests
      expect(sent).toHaveLength(2)
      expect((yield* llm.hits).at(-1)?.body.model).toBe(override === otherProfile ? takeover.modelID : ref.modelID)
      expect(occurrences(sent[1]!, goOn)).toBe(1)
      const texts = [goOn, ...(away ? ["for the other model"] : []), "do this instead"]
      for (const text of texts.slice(1)) expect(sent[0]).not.toContain(text)
      const at = texts.map((text) => sent[1]!.indexOf(text))
      expect(at[0]).toBeGreaterThan(0)
      expect(at).toEqual(at.toSorted((left, right) => left - right))
    }),
    30_000,
  )
}

it.instance("canceling again before the recovered continuation's first step keeps one continuation", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, ask, requests, continuations } = yield* canceledCompaction({})
    const events = yield* EventV2Bridge.Service
    const written = yield* Deferred.make<void>()
    const publication = yield* Deferred.make<void>()
    const off = yield* events.listen((event) => {
      if (event.type !== SessionV1.Event.PartUpdated.type) return Effect.void
      const { part } = event.data as typeof SessionV1.Event.PartUpdated.data.Type
      if (part.type !== "text" || part.metadata?.compaction_recovered === undefined) return Effect.void
      return Deferred.succeed(written, undefined).pipe(Effect.andThen(Deferred.await(publication)))
    })
    yield* Effect.addFinalizer(() => off)
    const turn = yield* ask("the person's prompt").pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(written), "the continuation was not written", "20 seconds")
    const cancel = yield* prompt.cancel(sessionID, { requester: "tui" }).pipe(Effect.forkChild)
    yield* Deferred.succeed(publication, undefined)
    yield* Fiber.join(cancel)
    yield* Fiber.await(turn)
    expect(yield* llm.calls).toBe(2)
    yield* llm.text("the answer")
    yield* llm.text("unexpected extra response")

    yield* ask("the prompt after it")

    const sent = yield* requests
    expect(sent).toHaveLength(1)
    expect(occurrences(sent[0]!, goOn)).toBe(1)
    expect(sent[0]).toContain("the person's prompt")
    expect(yield* continuations).toHaveLength(1)
  }),
  30_000,
)

it.instance("a machine turn that needs the canceled compaction gets it and its own answer, not the canceled work", () =>
  Effect.gen(function* () {
    const { llm, ask, wake, requests, continuations } = yield* canceledCompaction({ usage: 95_000 })
    yield* llm.text("summary of everything")
    yield* llm.text("wake answered")
    yield* llm.text("the answer")
    yield* llm.text("unexpected extra response")

    yield* wake("machine wake")

    const woken = yield* requests
    expect(woken).toHaveLength(2)
    expect(woken[0]).not.toContain("machine wake")
    expect(woken[1]).toContain("summary of everything")
    expect(woken[1]).toContain("machine wake")
    expect(woken[1]).not.toContain(goOn)

    yield* ask("the person's prompt")

    const sent = yield* requests
    expect(sent).toHaveLength(3)
    expect(occurrences(sent[2]!, goOn)).toBe(1)
    expect(sent[2]!.indexOf(goOn)).toBeLessThan(sent[2]!.indexOf("the person's prompt"))
    expect(yield* continuations).toHaveLength(1)
  }),
  30_000,
)

it.instance("a machine turn compacted between its tools goes on with its own request, not the canceled work", () =>
  Effect.gen(function* () {
    const { llm, compaction, sessionID, wake, step, requests, continuations } = yield* canceledCompaction({})
    const gate = yield* Deferred.make<void>()
    yield* llm.push(step(gate))
    yield* llm.text("summary of everything")
    yield* llm.text("wake answered")
    yield* llm.text("unexpected extra response")
    const machine = yield* wake("machine wake").pipe(Effect.forkChild)
    yield* llm.wait(3)
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.join(machine)

    const sent = yield* requests
    expect(sent).toHaveLength(3)
    expect(sent[2]).toContain("machine wake")
    expect(sent[2]).not.toContain(goOn)
    expect(yield* continuations).toHaveLength(1)
  }),
  30_000,
)

const receipt = Effect.fn("test.receipt")(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  const { id: messageID } = yield* sessions.createMessage({
    id: MessageID.ascending(), sessionID, role: "user", agent: "build", model: ref, time: { created: Date.now() },
  })
  yield* sessions.updatePart({
    id: PartID.ascending(), messageID, sessionID, type: "text", text: "approved action outcome",
    metadata: { vibetermApprovedAction: { version: 1, sessionID, actionID: "act_1", messageID } },
  })
})

const command = Effect.fn("test.command")(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  const { id } = yield* sessions.createMessage({
    id: MessageID.ascending(), sessionID, role: "user", agent: "build", model: ref, time: { created: Date.now() },
  })
  yield* addSubtask(sessionID, id)
})

for (const [name, store] of [["an approved action's outcome", receipt], ["a command", command]] as const) {
  it.instance(`${name} whose turn is compacted while canceled work is owed is still answered`, () =>
    Effect.gen(function* () {
      const { llm, prompt, compaction, sessionID, step, requests, continuations } = yield* canceledCompaction({})
      const gate = yield* Deferred.make<void>()
      yield* store(sessionID)
      if (store === command) yield* llm.text("subagent answer")
      yield* llm.push(step(gate))
      yield* llm.text("summary of everything")
      yield* llm.text("the answer")
      const calls = store === command ? 4 : 3
      const turn = yield* prompt.loop({ sessionID }).pipe(Effect.forkChild)
      yield* llm.wait(calls)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
      yield* Deferred.succeed(gate, undefined)
      const result = yield* Fiber.join(turn)

      // It cannot move behind the summary, so the turn goes on at once instead of waiting for a person.
      expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
      const last = (yield* requests).at(-1)!
      expect(last).toContain("summary of everything")
      expect(occurrences(last, goOn)).toBe(1)
      expect(yield* continuations).toHaveLength(1)
    }),
    30_000,
  )
}

it.instance("an approved action's outcome that arrives when the conversation is full is answered after the summary", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, requests } = yield* canceledCompaction({ usage: 95_000 })
    yield* receipt(sessionID)
    yield* llm.text("summary of everything")
    yield* llm.text("the answer")

    const result = yield* prompt.loop({ sessionID })

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    expect(yield* requests).toHaveLength(2)
  }),
  30_000,
)

for (const ended of [false, true]) it.instance(`an approved action's outcome ${ended ? "does not bring canceled work back once a person ended the turn" : "brings canceled work that is still owed back"}`, () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, requests } = yield* canceledCompaction({ usage: 95_000 })
    const sessions = yield* Session.Service
    const step = (yield* sessions.messages({ sessionID })).findLast(({ info }) => info.role === "assistant" && !info.summary)?.info
    if (step?.role !== "assistant") return yield* Effect.die(new Error("no step was stored"))
    if (ended) yield* sessions.updateMessage({ ...step, ended: "cancel" })
    yield* receipt(sessionID)
    yield* llm.text("summary of everything")
    yield* llm.text("the answer")

    const result = yield* prompt.loop({ sessionID })

    // The outcome itself stays, reaches the model and is answered.
    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    expect((yield* requests).some((request) => request.includes("approved action outcome"))).toBe(true)
    const stored = (yield* sessions.messages({ sessionID })).filter(({ parts }) =>
      parts.some((part) => part.type === "text" && part.text === "approved action outcome" && !part.ignored && !part.synthetic))
    expect(stored).toHaveLength(1)
    const last = (yield* requests).at(-1)!
    expect(last).toContain("summary of everything")
    expect(occurrences(last, goOn)).toBe(ended ? 0 : 1)
    expect(occurrences(last, "Do not take that work up again")).toBe(ended ? 1 : 0)
  }),
  30_000,
)

it.instance("a turn that read two wakes and is compacted answers both after the summary", () =>
  Effect.gen(function* () {
    const { llm, ask, compaction, sessionID, wake, step, requests } = yield* canceledCompaction({})
    const first = yield* Deferred.make<void>()
    const second = yield* Deferred.make<void>()
    yield* llm.push(step(first), step(second))
    yield* llm.text("summary of everything")
    yield* llm.text("both answered")
    const one = yield* wake("the first wake").pipe(Effect.forkChild)
    yield* llm.wait(3)
    const messageID = MessageID.ascending()
    const two = yield* ask("the second wake <!-- OMO_INTERNAL_INITIATOR -->", { messageID }).pipe(Effect.forkChild)
    yield* stored(sessionID, messageID)
    yield* Deferred.succeed(first, undefined)
    yield* llm.wait(4)
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
    yield* Deferred.succeed(second, undefined)
    yield* Fiber.join(one)
    yield* Fiber.join(two)

    const last = (yield* requests).at(-1)!
    expect(last).toContain("summary of everything")
    expect(last).toContain("the first wake")
    expect(last).toContain("the second wake")
    expect(last).not.toContain(goOn)
  }),
  30_000,
)

for (const wakes of [["the first wake"], ["the first wake", "the second wake"]]) {
  it.instance(`a turn that read ${wakes.length === 1 ? "one wake" : "two wakes"} and is compacted twice is still answered`, () =>
    Effect.gen(function* () {
      const { llm, ask, compaction, sessionID, step, requests } = yield* canceledCompaction({})
      const compactAfter = Effect.fnUntraced(function* (gate: Deferred.Deferred<void>, calls: number) {
        yield* llm.wait(calls)
        yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
        yield* Deferred.succeed(gate, undefined)
      })
      const gates = yield* Effect.forEach([...wakes, "after the first summary"], () => Deferred.make<void>())
      yield* llm.push(...gates.slice(0, -1).map(step))
      yield* llm.text("first summary")
      yield* llm.push(step(gates.at(-1)!))
      yield* llm.text("second summary")
      yield* llm.text("wakes answered")
      const turns: Fiber.Fiber<unknown, unknown>[] = []
      for (const [index, text] of wakes.entries()) {
        const messageID = MessageID.ascending()
        turns.push(yield* ask(`${text} <!-- OMO_INTERNAL_INITIATOR -->`, { messageID }).pipe(Effect.forkChild))
        yield* stored(sessionID, messageID)
        if (index > 0) yield* Deferred.succeed(gates[index - 1]!, undefined)
        yield* llm.wait(3 + index)
      }
      yield* compactAfter(gates[wakes.length - 1]!, 2 + wakes.length)
      yield* compactAfter(gates.at(-1)!, 4 + wakes.length)
      for (const turn of turns) yield* Fiber.join(turn)

      const sent = yield* requests
      expect(sent).toHaveLength(4 + wakes.length)
      for (const text of ["second summary", ...wakes]) expect(sent.at(-1)).toContain(text)
      expect(sent.at(-1)).not.toContain(goOn)
    }),
    30_000,
  )
}

it.instance("a wake compacted twice leaves prompts answered before it in their place, and the canceled work waiting", () =>
  Effect.gen(function* () {
    // The old turn is larger than what a summary keeps word for word, so what follows it stays: the small prompt, the
    // canceled one and the wake's first step, which still names the message the summary moved.
    const large = Array.from({ length: 20_000 }, (_, index) => index).join(" ")
    const { llm, sessions, compaction, sessionID, wake, step, requests } = yield* canceledCompaction({
      history: [["large old question", large], ["small old question", "small old answer"]],
    })
    const small = (yield* sessions.messages({ sessionID })).find((msg) =>
      msg.parts.some((part) => part.type === "text" && part.text === "small old question"))
    const gates = yield* Effect.forEach([0, 1], () => Deferred.make<void>())
    yield* llm.push(step(gates[0]!))
    yield* llm.text("first summary")
    yield* llm.push(step(gates[1]!))
    yield* llm.text("second summary")
    yield* llm.text("wake answered")
    yield* llm.text("unexpected extra response")
    const turn = yield* wake("machine wake").pipe(Effect.forkChild)
    for (const [index, gate] of gates.entries()) {
      yield* llm.wait(3 + index * 2)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
      yield* Deferred.succeed(gate, undefined)
    }
    yield* Fiber.join(turn)

    const sent = yield* requests
    expect(sent).toHaveLength(5)
    expect(sent[4]).toContain("machine wake")
    expect(sent[4]).not.toContain(goOn)
    const stored = (yield* sessions.messages({ sessionID })).filter((msg) =>
      msg.parts.some((part) => part.type === "text" && ["small old question", "canceled work"].includes(part.text)))
    expect(stored).toHaveLength(2)
    expect(stored[0]?.info.id).toBe(small!.info.id)
  }),
  30_000,
)

it.instance("a wake whose first step failed is answered when its next one is compacted", () =>
  Effect.gen(function* () {
    const { llm, sessions, prompt, compaction, sessionID, ask, step, requests } = yield* canceledCompaction({})
    const { info } = yield* ask("machine wake <!-- OMO_INTERNAL_INITIATOR -->", { noReply: true })
    const row = {
      sessionID, role: "assistant" as const, parentID: info.id,
      mode: "build", agent: "build", modelID: ref.modelID, providerID: ref.providerID, cost: 0,
      path: { cwd: "/", root: "/" }, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }
    yield* sessions.createMessage({
      ...row, id: MessageID.ascending(), time: { created: Date.now(), completed: Date.now() },
      error: new SessionV1.ContextOverflowError({ message: "refused" }).toObject(),
    })
    const { id: messageID } = yield* sessions.createMessage({
      ...row, id: MessageID.ascending(), finish: "tool-calls", time: { created: Date.now(), completed: Date.now() },
    })
    yield* sessions.updatePart({
      id: PartID.ascending(), messageID, sessionID, type: "tool", tool: "first", callID: "call-1",
      state: { status: "completed", input: { value: "a" }, output: "a", title: "first", metadata: {}, time: { start: 1, end: 2 } },
    })
    const gate = yield* Deferred.make<void>()
    yield* llm.push(step(gate))
    yield* llm.text("summary of everything")
    yield* llm.text("wake answered")
    const turn = yield* prompt.loop({ sessionID }).pipe(Effect.forkChild)
    yield* llm.wait(3)
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.join(turn)

    const sent = yield* requests
    expect(sent).toHaveLength(3)
    expect(sent[2]).toContain("summary of everything")
    expect(sent[2]).toContain("machine wake")
    expect(sent[2]).not.toContain(goOn)
  }),
  30_000,
)

it.instance("a wake older than the canceled compaction is answered when its own turn is compacted", () =>
  Effect.gen(function* () {
    const { llm, prompt, compaction, sessionID, step, requests } = yield* canceledCompaction({ wakeBefore: "early wake" })
    const gate = yield* Deferred.make<void>()
    yield* llm.push(step(gate))
    yield* llm.text("summary of everything")
    yield* llm.text("wake answered")
    const turn = yield* prompt.loop({ sessionID }).pipe(Effect.forkChild)
    yield* llm.wait(3)
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.join(turn)

    const sent = yield* requests
    expect(sent).toHaveLength(3)
    expect(sent[2]).toContain("summary of everything")
    expect(sent[2]).toContain("early wake")
    expect(sent[2]).not.toContain(goOn)
  }),
  30_000,
)

it.instance("a compaction canceled on its second attempt still owes the work once a wake was answered", () =>
  Effect.gen(function* () {
    const { llm, ask, wake, requests } = yield* canceledCompaction({ failedOnce: true })
    yield* llm.text("wake answered")
    yield* llm.text("the answer")
    yield* wake("machine wake")
    yield* ask("the person's prompt")

    const sent = yield* requests
    expect(sent).toHaveLength(2)
    expect(sent[0]).not.toContain(goOn)
    expect(occurrences(sent[1]!, goOn)).toBe(1)
  }),
  30_000,
)

it.instance("a prompt behind a compaction that ended aborted, though nobody canceled it, is answered", () =>
  Effect.gen(function* () {
    const { llm, sessions, chat } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    yield* prompt.prompt({
      sessionID: chat.id, agent: "build", model: ref, noReply: true, parts: [{ type: "text", text: "please answer" }],
    })
    yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
    const request = (yield* sessions.messages({ sessionID: chat.id })).findLast((msg) => msg.info.role === "user")
    if (!request) throw new Error("no compaction request")
    yield* sessions.createMessage({
      id: MessageID.ascending(), sessionID: chat.id, role: "assistant", parentID: request.info.id, summary: true, finish: "error",
      mode: "compaction", agent: "compaction", modelID: ref.modelID, providerID: ref.providerID, cost: 0,
      path: { cwd: chat.directory, root: chat.directory },
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: Date.now(), completed: Date.now() },
      error: new SessionV1.AbortedError({ message: "The operation was aborted" }).toObject(),
    })
    yield* llm.text("the answer")

    const result = yield* prompt.loop({ sessionID: chat.id })

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
  }),
  30_000,
)

for (const compacted of ["cannot be compacted", "is compacted at the second try", "is compacted while a plugin declines to go on after summaries"] as const) it.instance(`a prompt queued behind a refused machine step that ${compacted} still gets its answer and the canceled work`, () =>
  Effect.gen(function* () {
    const { llm, sessionID, ask, wake, requests } = yield* canceledCompaction({})
    const gate = yield* Deferred.make<void>()
    const refused = { error: { message: JSON.stringify({ type: "error", error: { code: "context_length_exceeded" } }) } }
    yield* llm.push(raw({ wait: deferredAsPromise(gate), tail: [refused] }))
    const plugin = yield* Plugin.Service
    const trigger = plugin.trigger
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(plugin, "trigger").mockImplementation((name, input, output) =>
        trigger(name, input, output).pipe(Effect.tap(() => Effect.sync(() => {
          if (compacted.includes("declines") && name === "experimental.compaction.autocontinue") Object.assign(output as object, { enabled: false })
        }))))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    if (compacted === "cannot be compacted") yield* llm.error(401, loggedOut)
    else {
      yield* llm.error(413, tooLarge)
      yield* llm.text("the summary")
    }
    yield* llm.text("the answer")
    const machine = yield* wake("machine wake").pipe(Effect.forkChild)
    yield* llm.wait(3)
    const messageID = MessageID.ascending()
    const person = yield* ask("the person's prompt", { ...otherProfile, messageID }).pipe(Effect.forkChild)
    yield* stored(sessionID, messageID)
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.join(machine)
    yield* Fiber.join(person)

    const sent = (yield* requests).at(-1)!
    expect(sent).toContain("the person's prompt")
    expect(occurrences(sent, goOn)).toBe(1)
  }),
  30_000,
)

it.instance("a machine-only queue does not change an ordinary compaction continuation's route", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "turn_end"))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
    const step = yield* Deferred.make<void>()
    yield* llm.push(reply().tool("first", { value: "first" }).wait(deferredAsPromise(step)))
    yield* llm.text("summary")
    yield* llm.text("continued")
    const turn = yield* prompt.prompt({
      sessionID, agent: "build", model: ref, parts: [{ type: "text", text: "work" }],
    }).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
    yield* prompt.prompt({
      sessionID, agent: "plan", model: takeover, variant: "high", noReply: true,
      parts: [{ type: "text", text: "background completion", metadata: { vibeterm: { provenance: { call: "notify_on_finish" } } } }],
    })
    yield* Deferred.succeed(step, undefined)
    yield* Fiber.join(turn)
    const hits = yield* llm.hits
    expect(hits.map((hit) => hit.body.model)).toEqual([ref.modelID, ref.modelID, ref.modelID])
    expect(JSON.stringify(hits[2]?.body)).toContain("background completion")
    const messages = yield* sessions.messages({ sessionID })
    const continued = messages.find((msg) => msg.parts.some((part) => part.type === "text" && part.metadata?.compaction_continue))
    expect(continued?.info).toMatchObject({ role: "user", agent: "build", model: ref })
  }),
  30_000,
)

for (const oneTurn of [false, true]) {
  it.instance(`machine input queued after a ${oneTurn ? "one-turn " : ""}prompt that takes a compaction over is read once, in the same turn`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const compaction = yield* SessionCompaction.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
      const summary = yield* Deferred.make<void>()
      const step = yield* Deferred.make<void>()
      yield* llm.push(reply().tool("first", { value: "first" }).wait(deferredAsPromise(step)))
      yield* llm.hold("summary of the work", deferredAsPromise(summary))
      yield* llm.text("answer to both")
      yield* llm.text("unexpected extra response")
      const turn = yield* prompt.prompt({
        sessionID, agent: "build", model: ref, parts: [{ type: "text", text: "original work" }],
      }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      yield* Deferred.succeed(step, undefined)
      yield* llm.wait(2)
      const promptOptions = oneTurn ? { agent: "plan", model: takeover, variant: "high" } : undefined
      yield* prompt.prompt({
        sessionID, agent: "plan", model: takeover, variant: "high", noReply: true, promptOptions,
        parts: [{ type: "text", text: "the person's prompt" }],
      })
      yield* prompt.prompt({
        sessionID, agent: "build", model: ref, noReply: true,
        parts: [{ type: "text", text: "a session finished", metadata: { vibeterm: { provenance: { call: "notify_on_finish" } } } }],
      })
      yield* Deferred.succeed(summary, undefined)
      yield* Fiber.join(turn)

      const hits = yield* llm.hits
      expect(hits.map((hit) => hit.body.model)).toEqual([ref.modelID, ref.modelID, takeover.modelID])
      const wire = JSON.stringify(hits[2]?.body)
      expect(wire).toContain("the person's prompt")
      expect(wire.split("a session finished")).toHaveLength(2)
      const continued = (yield* sessions.messages({ sessionID })).find((msg) =>
        msg.parts.some((part) => part.type === "text" && part.metadata?.compaction_continue))
      expect(continued?.info).toMatchObject({ agent: "plan", model: takeover })
      expect(continued?.info.role === "user" && MessageV2.isOneTurn(continued.info)).toBe(oneTurn)
    }),
    30_000,
  )
}

it.instance("a person's ESC between a summary and the step after it ends the work", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const events = yield* EventV2Bridge.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const ready = yield* Deferred.make<void>()
    const publication = yield* Deferred.make<void>()
    const off = yield* events.listen((evt) => evt.type === SessionCompaction.Event.Compacted.type
      ? Deferred.succeed(ready, undefined).pipe(Effect.andThen(Deferred.await(publication)))
      : Effect.void)
    yield* Effect.addFinalizer(() => off)
    const gate = yield* Deferred.make<void>()
    yield* llm.push(reply().tool("first", { value: "a" }).wait(deferredAsPromise(gate)))
    yield* llm.text("completed summary")
    const turn = yield* prompt.prompt(typedInput(sessionID, "the work")).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
    yield* Deferred.succeed(gate, undefined)
    yield* awaitWithTimeout(Deferred.await(ready), "compaction did not publish its summary", "20 seconds")
    yield* cancelHeld(sessionID, publication)
    yield* Fiber.await(turn)

    for (const text of ["wake answered", "the answer", "unexpected extra response"]) yield* llm.text(text)
    yield* prompt.prompt(typedInput(sessionID, "machine wake <!-- OMO_INTERNAL_INITIATOR -->"))
    yield* prompt.prompt(typedInput(sessionID, "the person's question"))
    const sent = (yield* llm.hits).slice(2).map((hit) => JSON.stringify(hit.body))
    expect(sent).toHaveLength(2)
    expect(sent[1]).toContain("completed summary")
    expect(sent[1]).toContain("the person's question")
    for (const body of sent) expect(body).not.toContain(goOn)
  }),
  30_000,
)

it.instance("a later summary that keeps a request to go on from ended work in its tail does not bring it back", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const events = yield* EventV2Bridge.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const [ready, publication, gate] = yield* Effect.all(Array.from({ length: 3 }, () => Deferred.make<void>()))
    let first = true
    const off = yield* events.listen((evt) => {
      if (evt.type !== SessionCompaction.Event.Compacted.type || !first) return Effect.void
      first = false
      return Deferred.succeed(ready, undefined).pipe(Effect.andThen(Deferred.await(publication)))
    })
    yield* Effect.addFinalizer(() => off)
    yield* llm.push(reply().tool("first", { value: "a" }).wait(deferredAsPromise(gate)))
    for (const text of ["first summary", "the answer", "second summary", "the later answer"]) yield* llm.text(text)
    const turn = yield* prompt.prompt(typedInput(sessionID, "the work")).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
    yield* Deferred.succeed(gate, undefined)
    yield* awaitWithTimeout(Deferred.await(ready), "compaction did not publish its summary", "20 seconds")
    yield* cancelHeld(sessionID, publication)
    yield* Fiber.await(turn)
    yield* prompt.prompt(typedInput(sessionID, "the person's question"))

    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
    yield* prompt.loop({ sessionID })
    const parts = (yield* sessions.messages({ sessionID })).flatMap((msg) => msg.parts)
    const ended = parts.find((part) => part.type === "text" && part.metadata?.compaction_ended === true)
    const request = parts.findLast((part) => part.type === "compaction")
    if (!ended || request?.type !== "compaction") throw new Error("expected the ended request to go on and a second compaction")
    yield* sessions.updatePart({ ...request, tail_start_id: ended.messageID })
    yield* prompt.prompt(typedInput(sessionID, "a later question"))

    const sent = JSON.stringify((yield* llm.hits).at(-1)?.body)
    for (const text of ["second summary", "the person's question", "a later question"]) expect(sent).toContain(text)
    expect(sent).not.toContain(goOn)
  }),
  30_000,
)

it.instance("a prompt sent while a person's ESC behind a summary stores its marks does not read the request to go on", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const events = yield* EventV2Bridge.Service
    const { db } = yield* Database.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const [ready, publication, reading, read, gate] = yield* Effect.all(Array.from({ length: 5 }, () => Deferred.make<void>()))
    const off = yield* events.listen((evt) => evt.type === SessionCompaction.Event.Compacted.type
      ? Deferred.succeed(ready, undefined).pipe(Effect.andThen(Deferred.await(publication)))
      : Effect.void)
    yield* Effect.addFinalizer(() => off)
    yield* llm.push(reply().tool("first", { value: "a" }).wait(deferredAsPromise(gate)))
    yield* llm.text("completed summary")
    const turn = yield* prompt.prompt(typedInput(sessionID, "the work")).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
    yield* Deferred.succeed(gate, undefined)
    yield* awaitWithTimeout(Deferred.await(ready), "compaction did not publish its summary", "20 seconds")
    const continuation = (yield* sessions.messages({ sessionID })).flatMap(({ parts }) => parts)
      .find((part) => part.type === "text" && part.metadata?.compaction_continue)
    if (!continuation) throw new Error("expected the summary's request to go on")

    // The canceled run's next read is the one for its marks.
    const original = MessageV2.filterCompactedEffect
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect").mockImplementationOnce((id) =>
        Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(read)), Effect.andThen(original(id))))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    // A mark stored apart from the others comes only after the next model call here, as it can when the disk is slow.
    const getPart = sessions.getPart
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(sessions, "getPart").mockImplementation((input) => Effect.gen(function* () {
        if (input.partID === continuation.id && Option.isNone(yield* Effect.serviceOption(db.$client.transactionService)))
          yield* llm.wait(3)
        return yield* getPart(input)
      }))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const marked = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(SessionAbort, "markCanceled")),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const cancel = yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.forkChild)
    yield* pollWithTimeout(Effect.sync(() => marked.mock.calls.length > 0 || undefined), "the cancel never reached the run")
    yield* Deferred.succeed(publication, undefined)
    yield* awaitWithTimeout(Deferred.await(reading), "the canceled run never read its history", "10 seconds")
    yield* llm.text("the answer")
    yield* llm.text("unexpected extra response")
    const next = yield* prompt.prompt(typedInput(sessionID, "the person's question")).pipe(Effect.forkChild)
    yield* pollWithTimeout(
      Effect.sync(() => Busy.stage(sessionID)?.path.some((node) => node.name === "cancel.wait") || undefined),
      "the next run never waited for the marks", "10 seconds")
    yield* Deferred.succeed(read, undefined)
    yield* awaitWithTimeout(Effect.all([Fiber.join(next), Fiber.join(cancel), Fiber.await(turn)]), "the prompt was never answered", "20 seconds")
    const sent = (yield* llm.hits).slice(2).map((hit) => JSON.stringify(hit.body))
    expect(sent).toHaveLength(1)
    for (const text of ["completed summary", "the person's question"]) expect(sent[0]).toContain(text)
    expect(sent[0]).not.toContain(goOn)
  }),
  30_000,
)

it.instance("canceling at summary publication keeps one continuation for the next human prompt and still answers machine input", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const events = yield* EventV2Bridge.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
    const ready = yield* Deferred.make<void>()
    const publication = yield* Deferred.make<void>()
    const off = yield* events.listen((evt) => evt.type === SessionCompaction.Event.Compacted.type
      ? Deferred.succeed(ready, undefined).pipe(Effect.andThen(Deferred.await(publication)))
      : Effect.void)
    yield* Effect.addFinalizer(() => off)
    yield* prompt.prompt({ sessionID, agent: "build", model: ref, noReply: true, parts: [{ type: "text", text: "original work" }] })
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
    yield* llm.text("completed summary")
    const turn = yield* prompt.loop({ sessionID }).pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(ready), "compaction did not publish its summary", "20 seconds")
    const cancel = yield* prompt.cancel(sessionID, { requester: "tui" }).pipe(Effect.forkChild)
    yield* Fiber.join(cancel)
    yield* Deferred.succeed(publication, undefined)
    yield* Fiber.join(turn)
    const saved = (yield* sessions.messages({ sessionID })).find((msg) =>
      msg.parts.some((part) => part.type === "text" && part.metadata?.compaction_continue))
    if (!saved) throw new Error("Expected the completed compaction's continuation")

    yield* llm.text("wake answered")
    yield* llm.text("served human follow-up")
    yield* llm.text("unexpected extra response")
    yield* prompt.prompt({ sessionID, agent: "build", model: ref, parts: [{
      type: "text", text: "wake <!-- OMO_INTERNAL_INITIATOR -->",
    }] })
    expect(yield* llm.calls).toBe(2)
    expect(JSON.stringify((yield* llm.hits)[1]?.body)).not.toContain("Continue if you have next steps")
    yield* prompt.prompt({ sessionID, agent: "plan", model: takeover, variant: "high", parts: [{
      type: "text", text: "follow-up after completed summary",
    }] })
    const hits = yield* llm.hits
    expect(hits.map((hit) => hit.body.model)).toEqual([ref.modelID, ref.modelID, takeover.modelID])
    expect(JSON.stringify(hits[2]?.body)).toContain("completed summary")
    const messages = yield* sessions.messages({ sessionID })
    const continued = messages.filter((msg) =>
      msg.parts.some((part) => part.type === "text" && part.metadata?.compaction_continue))
    expect(continued).toHaveLength(1)
    expect(messages[messages.indexOf(continued[0]!) + 1]?.parts[0]).toMatchObject({ text: "follow-up after completed summary" })
    expect(continued[0]?.info).toMatchObject({ model: { ...takeover, variant: "high" } })
  }),
  30_000,
)

it.instance("/compact during a turn continues that turn after the summary", () =>
  Effect.gen(function* () {
    const { hits, messages } = yield* compactDuringTurn({})

    expect(hits).toHaveLength(3)
    const last = messages.at(-1)
    expect(last?.parts.some((part) => part.type === "text" && part.text === "after compaction")).toBe(true)
    const resumed = messages.find((msg) => msg.info.id === (last?.info.role === "assistant" && last.info.parentID))
    expect(resumed?.parts[0]).toMatchObject({ type: "text", synthetic: true, metadata: { compaction_continue: true } })
  }),
  30_000,
)

// The test model's limit is 100k with 10k of output, so a step over 90k asks for a compaction.
const tooLarge = { error: { message: "request entity too large" } }
const loggedOut = { error: { message: "invalid api key" } }
/** Refuses that many tries at a summary. A short turn has two: without an earlier prompt there is nowhere to cut it. */
const failTries = Effect.fnUntraced(function* (llm: TestLLMServer["Service"], tries: number) {
  for (let i = 0; i < tries; i++) yield* llm.error(413, tooLarge)
})

const startLargeTurn = Effect.fn("test.startLargeTurn")(function* () {
  const { llm } = yield* useServerConfig(providerCfg)
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const chat = yield* sessions.create({ title: "Pinned", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
  const ask = (text: string) =>
    prompt.prompt({ sessionID: chat.id, agent: "build", model: ref, parts: [{ type: "text", text }] })
  return { llm, sessions, chat, ask, messages: sessions.messages({ sessionID: chat.id }) }
})

it.instance("a turn goes on when its automatic compaction fails", () =>
  Effect.gen(function* () {
    const { llm, ask, messages } = yield* startLargeTurn()
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    yield* failTries(llm, 2)
    yield* llm.push(reply().tool("second", { value: "second" }).usage({ input: 96_000, output: 10 }))
    yield* llm.text("the answer", { usage: { input: 97_000, output: 10 } })

    const result = yield* ask("do the work")

    const stored = yield* messages
    const question = stored.find((msg) => msg.info.role === "user")
    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    expect(result.info).toMatchObject({ role: "assistant", finish: "stop", parentID: question?.info.id })
    // One compaction only: the conversation did not grow halfway to the limit before the turn ended.
    expect(stored.filter((msg) => msg.info.role === "assistant" && msg.info.summary)).toHaveLength(1)
    expect(yield* llm.hits).toHaveLength(5)
  }),
  30_000,
)

// 90,000 tokens at three bytes each is the most a request for a summary takes here.
const summaryLimit = 270_000
const longText = (bytes: number) => "work ".repeat(bytes / 5)

it.instance("a conversation is compacted once its summary would need too large a request, however few tokens a step counts", () =>
  Effect.gen(function* () {
    const { llm, ask, messages } = yield* startLargeTurn()
    yield* llm.push(reply().text(longText(summaryLimit + 20_000)).tool("first", { value: "first" }).usage({ input: 5_000, output: 10 }))
    // The conversation is one part of text that has to be split: two requests, one summary.
    yield* llm.text("summary of part one")
    yield* llm.text("summary of the work")
    yield* llm.push(reply().tool("second", { value: "second" }).usage({ input: 5_000, output: 10 }))
    yield* llm.text("the answer", { usage: { input: 5_000, output: 10 } })

    const result = yield* ask("do the work")

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    const summaries = (yield* messages).filter((msg) => msg.info.role === "assistant" && msg.info.summary)
    expect(summaries.map((msg) => msg.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])))).toEqual([["summary of the work"]])
    expect(yield* llm.hits).toHaveLength(5)
  }),
  30_000,
)

const omitted = { messages: 2_460, of: 2_770, tokens: 1_890_000 }
const markOmitted = Effect.fn("test.markOmitted")(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  const step = (yield* sessions.messages({ sessionID })).findLast((msg) => msg.info.role === "assistant" && !msg.info.summary)!
  if (step.info.role !== "assistant") throw new Error("expected a step")
  yield* sessions.updateMessage({ ...step.info, historyOmitted: omitted })
})
const finishedSummaries = (messages: SessionV1.WithParts[]) =>
  messages.filter((msg) => msg.info.role === "assistant" && msg.info.summary && !msg.info.error).length

it.instance("a step that did not get the whole history is followed by a compaction, once", () =>
  Effect.gen(function* () {
    const { llm, chat, ask, messages } = yield* startLargeTurn()
    yield* llm.text("first answer", { usage: { input: 5_000, output: 10 } })
    yield* ask("first")
    yield* markOmitted(chat.id)
    yield* llm.text("summary of the work", { usage: { input: 5_000, output: 10 } })
    yield* llm.text("the answer", { usage: { input: 5_000, output: 10 } })
    yield* ask("second")
    expect(finishedSummaries(yield* messages)).toBe(1)

    // The first step behind the summary lost history again: compacting does not help, so it is not repeated.
    yield* markOmitted(chat.id)
    yield* llm.text("third answer", { usage: { input: 5_000, output: 10 } })
    yield* ask("third")
    expect(finishedSummaries(yield* messages)).toBe(1)

    // That one was sent whole. What a later step loses is new.
    yield* llm.text("fourth answer", { usage: { input: 5_000, output: 10 } })
    yield* ask("fourth")
    yield* markOmitted(chat.id)
    yield* llm.text("second summary", { usage: { input: 5_000, output: 10 } })
    yield* llm.text("fifth answer", { usage: { input: 5_000, output: 10 } })
    yield* ask("fifth")
    expect(finishedSummaries(yield* messages)).toBe(2)

    // The first summary is kept behind the second one here, and so read after it. The second is still the newest.
    const sessions = yield* Session.Service
    const requests = (yield* messages).flatMap((msg) => msg.parts.filter((part) => part.type === "compaction"))
      .sort((left, right) => (left.id < right.id ? -1 : 1))
    yield* sessions.updatePart({ ...requests[1]!, tail_start_id: requests[0]!.messageID })
    yield* markOmitted(chat.id)
    yield* llm.text("sixth answer", { usage: { input: 5_000, output: 10 } })
    yield* ask("sixth")
    expect(finishedSummaries(yield* messages)).toBe(2)
  }),
  30_000,
)

it.instance("history left out for another provider does not compact the session for this one", () =>
  Effect.gen(function* () {
    const { llm, chat, ask, messages } = yield* startLargeTurn()
    const sessions = yield* Session.Service
    yield* llm.text("first answer", { usage: { input: 5_000, output: 10 } })
    yield* ask("first")
    yield* markOmitted(chat.id)
    const step = (yield* messages).findLast((msg) => msg.info.role === "assistant")!.info
    if (step.role !== "assistant") throw new Error("expected a step")
    yield* sessions.updateMessage({ ...step, providerID: ProviderV2.ID.make("another") })
    yield* llm.text("second answer", { usage: { input: 5_000, output: 10 } })
    yield* ask("second")
    expect((yield* messages).filter((msg) => msg.info.role === "assistant" && msg.info.summary)).toEqual([])
  }),
  30_000,
)

it.instance("a failed compaction is not tried again for the same step that did not get the whole history", () =>
  Effect.gen(function* () {
    const { llm, chat, ask, messages } = yield* startLargeTurn()
    yield* llm.text("first answer", { usage: { input: 5_000, output: 10 } })
    yield* ask("first")
    yield* markOmitted(chat.id)
    yield* llm.error(400, { error: { message: "invalid request" } })
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 5_000, output: 10 }))
    yield* llm.text("the answer", { usage: { input: 5_000, output: 10 } })

    const result = yield* ask("second")

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    expect((yield* messages).filter((msg) => msg.info.role === "assistant" && msg.info.summary)).toHaveLength(1)
  }),
  30_000,
)

it.instance("a summary that is itself large does not start the next compaction", () =>
  Effect.gen(function* () {
    const { llm, ask, messages } = yield* startLargeTurn()
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    yield* llm.text(longText(summaryLimit + 20_000))
    yield* llm.push(reply().tool("second", { value: "second" }).usage({ input: 5_000, output: 10 }))
    yield* llm.text("the answer", { usage: { input: 5_000, output: 10 } })

    const result = yield* ask("do the work")

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    expect((yield* messages).filter((msg) => msg.info.role === "assistant" && msg.info.summary)).toHaveLength(1)
  }),
  30_000,
)

it.instance("a conversation too large for its summary goes on when that compaction fails, without trying at every step", () =>
  Effect.gen(function* () {
    const { llm, ask, messages } = yield* startLargeTurn()
    yield* llm.push(reply().text(longText(summaryLimit + 20_000)).tool("first", { value: "first" }).usage({ input: 5_000, output: 10 }))
    for (let i = 0; i < 2; i++) yield* llm.error(400, { error: { message: "invalid request" } })
    yield* llm.push(reply().tool("second", { value: "second" }).usage({ input: 5_000, output: 10 }))
    yield* llm.text("the answer", { usage: { input: 5_000, output: 10 } })

    const result = yield* ask("do the work")

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    expect((yield* messages).filter((msg) => msg.info.role === "assistant" && msg.info.summary)).toHaveLength(1)
  }),
  30_000,
)

it.instance("the next prompt does not try a compaction again that failed before it, until the conversation has grown", () =>
  Effect.gen(function* () {
    const { llm, ask, messages } = yield* startLargeTurn()
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    yield* failTries(llm, 2)
    yield* llm.text("the first answer", { usage: { input: 95_500, output: 10 } })
    yield* ask("do the work")
    yield* llm.text("the second answer", { usage: { input: 96_000, output: 10 } })
    yield* ask("and this")

    const attempts = messages.pipe(Effect.map((all) =>
      all.flatMap(({ info }) => (info.role === "assistant" && info.summary ? [!!info.error] : []))))
    expect(yield* attempts).toEqual([true])
    expect(yield* llm.hits).toHaveLength(5)

    yield* llm.push(reply().tool("second", { value: "second" }).usage({ input: 98_000, output: 10 }))
    yield* llm.text("summary of the work")
    yield* llm.text("the third answer")
    yield* ask("and that")
    expect(yield* attempts).toEqual([true, false])
  }),
  30_000,
)

it.instance("a compaction that failed counts for the model it ran on, not for the one it was requested on", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(twoModelCfg)
    const compaction = yield* SessionCompaction.Service
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const ask = (text: string, model: typeof ref) => prompt.prompt(typedInput(sessionID, text, { model }))
    const attempts = sessions.messages({ sessionID }).pipe(Effect.map((all) =>
      all.flatMap(({ info }) => (info.role === "assistant" && info.summary ? [[info.modelID, !!info.error]] : []))))
    // 90,000 is the limit. From 89,000 on, a failed one is tried again at 94,500.
    yield* llm.text("the first answer", { usage: { input: 89_000, output: 10 } })
    yield* ask("the work", ref)
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
    yield* failTries(llm, 2)
    yield* llm.text("the second answer", { usage: { input: 91_000, output: 10 } })
    yield* ask("on another model", other)
    expect(yield* attempts).toEqual([[other.modelID, true]])

    yield* llm.text("the third answer", { usage: { input: 91_500, output: 10 } })
    yield* ask("there again", other)
    expect(yield* attempts).toEqual([[other.modelID, true]])

    yield* llm.text("the summary")
    yield* llm.text("the fourth answer")
    yield* ask("back on the first one", ref)
    expect(yield* attempts).toEqual([[other.modelID, true], [ref.modelID, false]])
  }),
  30_000,
)

it.instance("the next prompt tries a compaction again that an account kept from being written", () =>
  Effect.gen(function* () {
    const { llm, ask, messages } = yield* startLargeTurn()
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    yield* llm.error(401, loggedOut)
    yield* llm.text("the first answer", { usage: { input: 95_500, output: 10 } })
    yield* ask("do the work")
    yield* llm.text("summary of the work")
    yield* llm.text("the second answer")
    yield* ask("and this")

    const attempts = (yield* messages).flatMap(({ info }) => (info.role === "assistant" && info.summary ? [!!info.error] : []))
    expect(attempts).toEqual([true, false])
  }),
  30_000,
)

it.instance("a failed automatic compaction is tried again once the conversation has grown", () =>
  Effect.gen(function* () {
    const { llm, ask, messages } = yield* startLargeTurn()
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    yield* failTries(llm, 2)
    yield* llm.push(reply().tool("second", { value: "second" }).usage({ input: 98_000, output: 10 }))
    yield* llm.text("summary of the work")
    yield* llm.text("the answer")

    const result = yield* ask("do the work")

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    const summaries = (yield* messages).flatMap(({ info }) => (info.role === "assistant" && info.summary ? [!!info.error] : []))
    expect(summaries).toEqual([true, false])
  }),
  30_000,
)

it.instance("a queued prompt on a smaller model compacts on that model's own limit after a failure on the larger one", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => {
      const config = twoModelCfg(url)
      const models = config.provider.test.models
      return { ...config, provider: { test: { ...config.provider.test, models: {
        ...models, "other-model": { ...models["other-model"], limit: { context: 97_000, output: 10_000 } },
      } } } }
    })
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const gate = yield* Deferred.make<void>()
    const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    yield* failTries(llm, 2)
    // Under the 97,500 at which the larger model would compact again, and over what the smaller one can take.
    yield* llm.push(reply().text("first answer").usage({ input: 96_000, output: 10 }).stop().wait(deferredAsPromise(gate)))
    yield* llm.text("summary of the work")
    yield* llm.text("second answer")

    const first = yield* prompt.prompt(queuedPrompt(chat.id, MessageID.ascending(), "do the work")).pipe(Effect.forkChild)
    yield* llm.wait(4)
    const queuedID = MessageID.ascending()
    const second = yield* prompt
      .prompt({ ...queuedPrompt(chat.id, queuedID, "and this"), model: other })
      .pipe(Effect.forkChild)
    yield* stored(chat.id, queuedID)
    yield* Deferred.succeed(gate, void 0)
    yield* Fiber.join(first)
    yield* Fiber.join(second)

    const steps = (yield* sessions.messages({ sessionID: chat.id })).flatMap(({ info }) =>
      info.role === "assistant" ? [[info.modelID, !!info.summary, !!info.error]] : [])
    expect(steps).toEqual([
      [ref.modelID, false, false],
      [ref.modelID, true, true],
      [ref.modelID, false, false],
      [other.modelID, true, false],
      [other.modelID, false, false],
    ])
  }),
  30_000,
)

it.instance("a failed compaction of a conversation past the model's limit is not repeated", () =>
  Effect.gen(function* () {
    const { llm, ask, messages } = yield* startLargeTurn()
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 105_000, output: 10 }))
    yield* failTries(llm, 2)
    yield* llm.text("the answer", { usage: { input: 106_000, output: 10 } })
    yield* llm.error(413, tooLarge)

    const result = yield* ask("do the work")

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    expect((yield* messages).filter((msg) => msg.info.role === "assistant" && msg.info.summary)).toHaveLength(1)
    expect(yield* llm.hits).toHaveLength(4)
  }),
  30_000,
)

it.instance("a prompt sent after a manual compaction failed is answered when compacting fails again", () =>
  Effect.gen(function* () {
    const { llm, chat, ask } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    yield* llm.text("worked")
    yield* ask("do the work")
    yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
    yield* llm.error(401, loggedOut)
    yield* prompt.loop({ sessionID: chat.id })
    // Nothing waits behind it, so the failed request ends there.
    expect(yield* llm.calls).toBe(2)
    yield* llm.error(401, loggedOut)
    yield* llm.text("the answer")

    const result = yield* ask("please answer")

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
  }),
  30_000,
)

for (const [side, count] of [["after", 1], ["before", 0]] as const) {
  it.instance(`compacting before a message counts a failed compaction that came ${side} it`, () =>
    Effect.gen(function* () {
      const { llm, chat, ask, messages } = yield* startLargeTurn()
      const prompt = yield* SessionPrompt.Service
      const compaction = yield* SessionCompaction.Service
      yield* llm.text("ready")
      yield* ask("get ready")
      yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
      yield* failTries(llm, 3)
      yield* llm.text("the answer", { usage: { input: 50_000, output: 10 } })
      yield* ask("do the work")
      yield* llm.text("the last answer", { usage: { input: 50_000, output: 10 } })
      yield* ask("and this")
      const text = side === "after" ? "do the work" : "and this"
      const cut = (yield* messages).find((msg) => msg.parts.some((part) => part.type === "text" && part.text === text))
      if (!cut) throw new Error("no message to cut before")
      yield* compaction.cut({ sessionID: chat.id, messageID: cut.info.id, side: "before", agent: "build", model: ref })
      yield* llm.text("the summary")

      yield* prompt.loop({ sessionID: chat.id })

      const note = (yield* messages).flatMap((msg) => msg.parts).find(MessageV2.isCompactionNote)
      const counted = note?.type === "text" ? /^failed_compactions_left_out: (\d+)$/m.exec(note.text)?.[1] : "no note"
      expect(Number(counted ?? 0)).toBe(count)
    }),
    30_000,
  )
}

for (const placement of ["before", "after"] as const) it.instance(`compacting before an unread prompt keeps the cut with a note ${placement} the marker`, () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), compaction: { tail_turns: 0 } }))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
    yield* llm.text("the earlier answer")
    yield* prompt.prompt(typedInput(sessionID, "earlier work"))
    const unread = yield* user(sessionID, "Find the brass key", true)
    const note = prompt.prompt(typedInput(sessionID, "", {
      noReply: true,
      parts: [{ type: "text", text: "The cabinet is unlocked", synthetic: true }],
    }))
    const cut = compaction.cut({ sessionID, messageID: unread.id, side: "before", agent: "build", model: ref })
    const tail = placement === "before"
      ? yield* note.pipe(Effect.tap(() => cut))
      : yield* cut.pipe(Effect.flatMap(() => note))
    yield* llm.text("the summary")
    yield* llm.text("the key is in the drawer")
    yield* llm.text("unexpected extra response")
    yield* prompt.loop({ sessionID })
    yield* prompt.loop({ sessionID })

    const sent = (yield* llm.inputs).slice(1).map((body) => JSON.stringify(body))
    expect(sent.map((body) => [occurrences(body, "Find the brass key"), occurrences(body, "The cabinet is unlocked")]))
      .toEqual([[0, 0], [1, 1]])
    const messages = yield* sessions.messages({ sessionID })
    const marker = messages.flatMap((msg) => msg.parts).find((part) => part.type === "compaction")
    expect(marker).toMatchObject({ type: "compaction" })
    expect(marker?.tail_start_id).toBe(placement === "before" ? tail.info.id : undefined)
    expect(sent[1]).not.toContain("earlier work")
    expect(messages.filter(({ info, parts }) => info.role === "assistant" && !info.error &&
      parts.some((part) => part.type === "text" && part.text === "the key is in the drawer"))).toHaveLength(1)
  }),
  30_000,
)

it.instance("a late retry after compaction returns the stored answer until the next turn finishes", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), compaction: { tail_turns: 0 } }))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
    yield* llm.text("the earlier answer")
    yield* prompt.prompt(typedInput(sessionID, "earlier work"))
    const original = yield* user(sessionID, "Find the brass key", true)
    yield* compaction.cut({ sessionID, messageID: original.id, side: "before", agent: "build", model: ref })
    yield* llm.text("the summary")
    yield* llm.text("the key is in the drawer")
    yield* llm.text("the next answer")
    yield* prompt.loop({ sessionID })

    const messages = yield* sessions.messages({ sessionID })
    const storedAnswer = messages.find(({ info, parts }) => info.role === "assistant" &&
      parts.some((part) => part.type === "text" && part.text === "the key is in the drawer"))
    if (!storedAnswer || storedAnswer.info.role !== "assistant") throw new Error("compaction did not answer the prompt")
    expect(storedAnswer.info.parentID).not.toBe(original.id)
    expect(messages.some(({ info }) => info.id === original.id)).toBe(false)

    const retried = yield* prompt.prompt(queuedPrompt(sessionID, original.id, "Find the brass key"))
    expect(retried.info.id).toBe(storedAnswer.info.id)
    expect(yield* llm.calls).toBe(3)
    yield* prompt.prompt(typedInput(sessionID, "Look for the silver key"))
    expect((yield* sessions.get(sessionID)).metadata?.movedPromptAliases).toBeUndefined()
    expect(yield* llm.calls).toBe(4)
  }),
  30_000,
)

it.instance("both previous IDs of a twice-moved prompt resolve through its answer", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), compaction: { tail_turns: 0 } }))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
    yield* llm.text("the earlier answer")
    yield* prompt.prompt(typedInput(sessionID, "earlier work"))
    const text = "Find the brass key"
    const original = yield* user(sessionID, text, true)
    const move = Effect.fnUntraced(function* (messageID: MessageID) {
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      const messages = yield* sessions.messages({ sessionID })
      const marker = messages.at(-1)?.parts.find((part) => part.type === "compaction")
      if (!marker) throw new Error("missing compaction marker")
      yield* llm.text("the summary")
      yield* compaction.process({ sessionID, messages, part: marker, profileDeferred: new Set([messageID]) })
      const history = yield* sessions.messages({ sessionID })
      const moved = history.find(({ parts }) => parts.some((part) => part.type === "text" && part.text === text))
      if (!moved) throw new Error("compaction lost the prompt")
      expect(moved.info.id).not.toBe(messageID)
      return moved.info.id
    })
    const intermediate = yield* move(original.id)
    const current = yield* move(intermediate)
    expect((yield* sessions.get(sessionID)).metadata?.movedPromptAliases).toEqual({
      [original.id]: current,
      [intermediate]: current,
    })
    yield* sessions.setMetadata({ sessionID, metadata: { label: "updated" } })
    expect((yield* sessions.get(sessionID)).metadata).toMatchObject({
      label: "updated", movedPromptAliases: { [original.id]: current },
    })
    yield* sessions.setMetadata({ sessionID, metadata: { label: "updated", movedPromptAliases: { [original.id]: intermediate } } })
    yield* llm.text("the key is in the drawer")

    const answer = yield* prompt.prompt(queuedPrompt(sessionID, original.id, text))

    expect(answer.info).toMatchObject({ role: "assistant", parentID: current })
    const retried = yield* prompt.prompt(queuedPrompt(sessionID, intermediate, text))
    expect(retried.info.id).toBe(answer.info.id)
    expect(yield* llm.calls).toBe(4)
  }),
  30_000,
)

it.instance("retrying a reverted moved prompt unpauses and sends only the newly admitted prompt", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), compaction: { tail_turns: 0 } }))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const pauses = yield* SessionPause.Service
    const revert = yield* SessionRevert.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
    yield* llm.text("the earlier answer")
    yield* prompt.prompt(typedInput(sessionID, "earlier work"))
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
    const text = "Find the brass key"
    const revertedText = "Find the silver key"
    const first = yield* user(sessionID, text, true)
    const second = yield* user(sessionID, revertedText, true)
    const before = yield* sessions.messages({ sessionID })
    const marker = before.flatMap(({ parts }) => parts).find((part) => part.type === "compaction")
    if (!marker) throw new Error("missing compaction marker")
    yield* llm.text("the summary")
    yield* compaction.process({ sessionID, messages: before, part: marker, profileDeferred: new Set([first.id, second.id]) })
    const moved = yield* sessions.messages({ sessionID })
    const firstCopy = moved.find(({ parts }) => parts.some((part) => part.type === "text" && part.text === text))
    const secondCopy = moved.find(({ parts }) => parts.some((part) => part.type === "text" && part.text === revertedText))
    if (!firstCopy || !secondCopy) throw new Error("compaction lost the waiting prompts")
    expect(firstCopy.info.id).not.toBe(first.id)
    expect(secondCopy.info.id).not.toBe(second.id)
    yield* prompt.pause({ sessionID })
    const reverted = yield* revert.revert({ sessionID, messageID: firstCopy.info.id, files: false })
    expect(reverted.revert?.messageID).toBe(firstCopy.info.id)
    expect(reverted.metadata?.movedPromptAliases?.[first.id]).toBe(firstCopy.info.id)
    expect(yield* llm.calls).toBe(2)
    yield* llm.text("the brass key is in the drawer")

    const answer = yield* prompt.prompt({ ...queuedPrompt(sessionID, first.id, text), unpause: true })

    expect(yield* llm.calls).toBe(3)
    const sent = JSON.stringify((yield* llm.inputs).at(-1) ?? null)
    expect(occurrences(sent, text)).toBe(1)
    expect(sent).not.toContain(revertedText)
    expect(answer.info).toMatchObject({ role: "assistant", parentID: first.id })
    expect(yield* pauses.get(sessionID)).toBeUndefined()
    expect((yield* sessions.get(sessionID)).revert).toBeUndefined()
    expect((yield* sessions.messages({ sessionID })).some(({ info }) =>
      info.id === firstCopy.info.id || info.id === secondCopy.info.id)).toBe(false)
  }),
  30_000,
)

it.instance("the turn after a shared answer expires both moved aliases", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), compaction: { tail_turns: 0 } }))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
    yield* llm.text("the earlier answer")
    yield* prompt.prompt(typedInput(sessionID, "earlier work"))
    const first = yield* user(sessionID, "Find the brass key", true)
    const second = yield* user(sessionID, "Find the silver key", true)
    yield* compaction.cut({ sessionID, messageID: first.id, side: "before", agent: "build", model: ref })
    yield* llm.text("the summary")
    yield* llm.text("both keys are in the drawer")
    const joined = yield* prompt.loop({ sessionID })
    const messages = yield* sessions.messages({ sessionID })
    const movedFirst = messages.find(({ parts }) => parts.some((part) => part.type === "text" && part.text === "Find the brass key"))
    const movedSecond = messages.find(({ parts }) => parts.some((part) => part.type === "text" && part.text === "Find the silver key"))
    if (!movedFirst || !movedSecond) throw new Error("compaction lost the waiting prompts")
    expect(movedFirst.info.id).not.toBe(first.id)
    expect(movedSecond.info.id).not.toBe(second.id)
    expect(joined.info).toMatchObject({ role: "assistant", parentID: movedSecond.info.id })
    const sharedRequest = JSON.stringify((yield* llm.inputs)[2])
    expect(sharedRequest).toContain("Find the brass key")
    expect(sharedRequest).toContain("Find the silver key")
    expect((yield* sessions.get(sessionID)).metadata?.movedPromptAliases).toMatchObject({
      [first.id]: movedFirst.info.id,
      [second.id]: movedSecond.info.id,
    })
    yield* llm.text("the next answer")
    yield* prompt.prompt(typedInput(sessionID, "Are there any other keys?"))
    expect((yield* sessions.get(sessionID)).metadata?.movedPromptAliases).toBeUndefined()
    expect(yield* llm.calls).toBe(4)
  }),
  30_000,
)

for (const moved of [false, true]) it.instance(`unpause on an ${moved ? "already moved" : "ordinary"} unanswered retry releases its pause`, () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), compaction: { tail_turns: 0 } }))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const pauses = yield* SessionPause.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
    yield* llm.text("the earlier answer")
    yield* prompt.prompt(typedInput(sessionID, "earlier work"))
    const text = "Find the brass key"
    const original = yield* user(sessionID, text, true)
    if (moved) {
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      const messages = yield* sessions.messages({ sessionID })
      const marker = messages.at(-1)?.parts.find((part) => part.type === "compaction")
      if (!marker) throw new Error("missing compaction marker")
      yield* llm.text("the summary")
      yield* compaction.process({ sessionID, messages, part: marker, profileDeferred: new Set([original.id]) })
    }
    yield* prompt.pause({ sessionID })
    yield* llm.text("the key is in the drawer")

    const retried = yield* prompt.prompt({ ...queuedPrompt(sessionID, original.id, text), unpause: true })

    expect(yield* pauses.get(sessionID)).toBeUndefined()
    expect(retried.info.role).toBe("assistant")
    expect(retried.parts.some((part) => part.type === "text" && part.text === "the key is in the drawer")).toBe(true)
    expect(yield* llm.calls).toBe(moved ? 3 : 2)
  }),
  30_000,
)

it.instance("a fresh explicit prompt ID ignores old message-row aliases when the session map is absent", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const { db } = yield* Database.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
    const original = MessageID.ascending()
    const previous = yield* user(sessionID, "Earlier note")
    yield* db.update(MessageTable)
      .set({ data: sql`json_set(${MessageTable.data}, '$.movedFrom', json_array(${original}))` })
      .where(eq(MessageTable.id, previous.id)).run().pipe(Effect.orDie)
    yield* llm.text("The fresh answer")

    const answer = yield* prompt.prompt(queuedPrompt(sessionID, original, "Fresh prompt"))

    expect(answer.info).toMatchObject({ role: "assistant", parentID: original })
    expect(yield* llm.calls).toBe(1)
  }),
  30_000,
)

it.instance("the session keeps only the 50 newest moved prompt IDs, until their targets are removed", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), compaction: { tail_turns: 0 } }))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
    yield* llm.text("the earlier answer")
    yield* prompt.prompt(typedInput(sessionID, "earlier work"))
    const pending = yield* Effect.forEach(Array.from({ length: 51 }, (_, i) => i),
      (i) => user(sessionID, `Waiting prompt ${i}`, true))
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
    const messages = yield* sessions.messages({ sessionID })
    const marker = messages.at(-1)?.parts.find((part) => part.type === "compaction")
    if (!marker) throw new Error("missing compaction marker")
    yield* llm.text("the summary")

    yield* compaction.process({ sessionID, messages, part: marker, profileDeferred: new Set(pending.map(({ id }) => id)) })

    const aliases = (yield* sessions.get(sessionID)).metadata?.movedPromptAliases
    expect(Object.keys(aliases ?? {})).toEqual(pending.slice(1).map(({ id }) => id))
    const targets = Object.values(aliases ?? {}).flatMap((target) => typeof target === "string" ? [MessageID.make(target)] : [])
    const { db } = yield* Database.Service
    yield* db.update(SessionTable).set({ time_updated: 1 }).where(eq(SessionTable.id, sessionID)).run().pipe(Effect.orDie)
    yield* sessions.removeMessage({ sessionID, messageID: targets[0] })
    expect((yield* sessions.get(sessionID)).metadata?.movedPromptAliases?.[pending[1].id]).toBeUndefined()
    // Vibeterm's continuation journal drops a waiting claim when metadata changes under an unchanged time.
    expect((yield* sessions.get(sessionID)).time.updated).toBeGreaterThan(1)
    expect(Object.keys((yield* sessions.get(sessionID)).metadata?.movedPromptAliases ?? {})).toHaveLength(49)
    for (const messageID of targets.slice(1)) yield* sessions.removeMessage({ sessionID, messageID })
    expect((yield* sessions.get(sessionID)).metadata?.movedPromptAliases).toBeUndefined()
  }),
  30_000,
)

it.instance("a fork does not inherit retry IDs from a prompt moved in the source session", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), compaction: { tail_turns: 0 } }))
    const sessions = yield* Session.Service
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const { id: sessionID } = yield* sessions.create({ title: "Source" })
    yield* llm.text("the earlier answer")
    yield* prompt.prompt(typedInput(sessionID, "earlier work"))
    const original = yield* user(sessionID, "Find the brass key", true)
    yield* compaction.cut({ sessionID, messageID: original.id, side: "before", agent: "build", model: ref })
    yield* llm.text("the summary")
    yield* llm.text("the key is in the drawer")
    yield* prompt.loop({ sessionID })
    const fork = yield* sessions.fork({ sessionID })
    expect(fork.metadata?.movedPromptAliases).toBeUndefined()

    const note = yield* prompt.prompt({ ...queuedPrompt(fork.id, original.id, "A different note"), noReply: true })

    expect(note.info).toMatchObject({ role: "user", sessionID: fork.id, id: original.id })
    expect(yield* llm.calls).toBe(3)
  }),
  30_000,
)

it.instance("compacting before a message does not restart a turn that an earlier compaction settled", () =>
  Effect.gen(function* () {
    // The first compaction keeps the newest turn, so its stopped step is still there for the second one to find.
    const { llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), compaction: { auto: false, tail_turns: 1 } }))
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const compaction = yield* SessionCompaction.Service
    const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const messages = sessions.messages({ sessionID: chat.id })
    const request = { sessionID: chat.id, agent: "build", model: ref }
    yield* llm.text("ready")
    yield* prompt.prompt({ ...request, parts: [{ type: "text", text: "get ready" }] })
    const question = yield* prompt.prompt({ ...request, noReply: true, parts: [{ type: "text", text: "do the work" }] })
    const step = yield* sessions.createMessage({
      id: MessageID.ascending(), sessionID: chat.id, role: "assistant", parentID: question.info.id, finish: "tool-calls",
      agent: "build", mode: "build", modelID: ref.modelID, providerID: ref.providerID, cost: 0,
      path: { cwd: chat.directory, root: chat.directory },
      tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: Date.now(), completed: Date.now() },
    })
    yield* sessions.updatePart({
      id: PartID.ascending(), messageID: step.id, sessionID: chat.id, type: "tool", tool: "first", callID: "call-1",
      state: { status: "completed", input: { value: "a" }, output: "a", title: "first", metadata: {}, time: { start: 1, end: 2 } },
    })
    yield* compaction.create({ ...request, auto: false })
    yield* llm.text("the summary")
    yield* prompt.loop({ sessionID: chat.id })
    expect(yield* llm.calls).toBe(2)

    yield* compaction.cut({ ...request, messageID: step.id, side: "before" })
    yield* llm.text("the second summary")
    yield* llm.text("nobody asked for this")
    yield* prompt.loop({ sessionID: chat.id })

    expect(yield* llm.calls).toBe(3)
    expect((yield* messages).at(-1)?.info).toMatchObject({ role: "assistant", summary: true })
  }),
  30_000,
)

it.instance("a turn whose summary a killed process left unwritten goes on when compacting again fails", () =>
  Effect.gen(function* () {
    const { llm, sessions, chat, messages } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const question = yield* prompt.prompt({
      sessionID: chat.id, agent: "build", model: ref, noReply: true, parts: [{ type: "text", text: "do the work" }],
    })
    const row = (parentID: MessageID) => ({
      id: MessageID.ascending(), sessionID: chat.id, role: "assistant" as const, parentID,
      agent: "build", mode: "build", modelID: ref.modelID, providerID: ref.providerID, cost: 0,
      path: { cwd: chat.directory, root: chat.directory },
      tokens: { input: 95_000, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: Date.now() },
    })
    const step = yield* sessions.createMessage({ ...row(question.info.id), finish: "tool-calls" })
    yield* sessions.updatePart({
      id: PartID.ascending(), messageID: step.id, sessionID: chat.id, type: "tool", tool: "first", callID: "call-1",
      state: { status: "completed", input: { value: "a" }, output: "a", title: "first", metadata: {}, time: { start: 1, end: 2 } },
    })
    yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: true })
    const request = (yield* messages).findLast((msg) => msg.info.role === "user")
    if (!request) throw new Error("no compaction request")
    yield* sessions.createMessage({ ...row(request.info.id), agent: "compaction", mode: "compaction", summary: true })
    yield* failTries(llm, 2)
    yield* llm.text("the answer")

    const result = yield* prompt.loop({ sessionID: chat.id })

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
  }),
  30_000,
)

it.instance("an overflow compaction left pending says the refused prompt was not answered when an account keeps it from being written", () =>
  Effect.gen(function* () {
    const { llm, sessions, chat, messages } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const events = yield* EventV2Bridge.Service
    const errors: string[] = []
    const off = yield* events.listen((event) => {
      if (event.type !== Session.Event.Error.type) return Effect.void
      const data = event.data as typeof Session.Event.Error.data.Type
      if (data.sessionID === chat.id && data.error && "message" in data.error.data) errors.push(String(data.error.data.message))
      return Effect.void
    })
    yield* Effect.addFinalizer(() => off)
    const question = yield* prompt.prompt({
      sessionID: chat.id, agent: "build", model: ref, noReply: true, parts: [{ type: "text", text: "too much" }],
    })
    yield* sessions.createMessage({
      id: MessageID.ascending(), sessionID: chat.id, role: "assistant", parentID: question.info.id,
      mode: "build", agent: "build", modelID: ref.modelID, providerID: ref.providerID, cost: 0,
      path: { cwd: chat.directory, root: chat.directory },
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: Date.now(), completed: Date.now() },
    })
    yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: true, overflow: true })
    yield* llm.error(401, loggedOut)

    yield* prompt.loop({ sessionID: chat.id })

    expect((yield* messages).at(-1)?.info).toMatchObject({
      role: "assistant", parentID: question.info.id, finish: "error", error: { name: "ContextOverflowError" },
    })
    expect(errors.at(-1)).toStartWith("This prompt was not answered")
    expect(yield* llm.calls).toBe(1)
  }),
  30_000,
)

/** A session whose first model reads images and whose compactions keep a short tail. */
const imageTurn = Effect.fn("test.imageTurn")(function* (otherContext = 100_000) {
  const { dir, llm } = yield* useServerConfig((url) => {
    const config = twoModelCfg(url)
    const models = config.provider.test.models
    const image = { attachment: true, modalities: { input: ["text" as const, "image" as const], output: ["text" as const] } }
    return {
      ...config, compaction: { preserve_recent_tokens: 1_000 },
      provider: { test: { ...config.provider.test, models: {
        ...models, "test-model": { ...models["test-model"], ...image },
        "other-model": { ...models["other-model"], limit: { context: otherContext, output: 10_000 } },
      } } },
    }
  })
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
  return { dir, llm, prompt, sessions, sessionID }
})

/** A turn whose first step runs a command and whose second one the provider refuses as too large. `during` runs in the first. */
const overflowAfterTool = Effect.fn("test.overflowAfterTool")(function* (input: {
  readonly text: string
  readonly parts?: SessionPrompt.PromptInput["parts"]
  readonly during?: (sessionID: SessionID) => Effect.Effect<unknown, unknown, any>
}) {
  const { dir, llm, prompt, sessions, sessionID } = yield* imageTurn()
  yield* llm.text("earlier answer")
  yield* prompt.prompt(typedInput(sessionID, "an earlier prompt"))
  const gate = yield* Deferred.make<void>()
  yield* llm.push(reply().tool("bash", {
    command: "echo sent >> marker; printf 'sent %s\\n' once; seq 1 1500", description: "send",
  }).wait(deferredAsPromise(gate)))
  yield* llm.error(413, tooLarge)
  yield* llm.text("the summary")
  yield* llm.text("the answer")
  const turn = yield* prompt.prompt({
    ...typedInput(sessionID, input.text), parts: [{ type: "text", text: input.text }, ...(input.parts ?? [])],
  }).pipe(Effect.forkChild)
  yield* Effect.raceFirst(llm.wait(2), Fiber.join(turn))
  yield* input.during?.(sessionID) ?? Effect.void
  yield* Deferred.succeed(gate, undefined)
  yield* Fiber.join(turn)
  yield* pollWithTimeout(
    Effect.gen(function* () {
      return (yield* (yield* SessionStatus.Service).get(sessionID)).type === "idle" || undefined
    }), "the session never came to rest", "10 seconds")
  const hits = yield* llm.hits
  expect(yield* Effect.promise(() => Bun.file(path.join(dir, "marker")).text())).toBe("sent\n")
  return {
    summary: JSON.stringify(hits[3]?.body), after: hits.slice(4).map((hit) => ({ model: hit.body.model, text: JSON.stringify(hit.body) })),
    texts: (yield* sessions.messages({ sessionID })).flatMap(({ info, parts }) =>
      info.role === "user" ? parts.flatMap((part) => part.type === "text" && !part.ignored ? [part.text] : []) : []),
  }
})

it.instance("a turn that grew too large after its tools ran is summarized with them and goes on", () =>
  Effect.gen(function* () {
    const text = `send it, and mind this: ${Array.from({ length: 600 }, (_, index) => `detail-${index}`).join(" ")} end of the prompt`
    const { summary, after, texts } = yield* overflowAfterTool({ text })
    expect(occurrences(summary, "sent once")).toBe(1)
    // The prompt is not cut, however long the tools behind it are.
    expect(summary).toContain(text)
    expect(texts.filter((item) => item === text)).toHaveLength(1)
    expect(after).toHaveLength(1)
    expect(after[0]!.text).toContain(goOn)
    expect(after[0]!.text).not.toContain("media attachments")
  }),
  { git: true },
  30_000,
)

/** A square image that does not compress: three bytes for each pixel. */
function noisePNG(side: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const frame = Buffer.alloc(8)
    frame.writeUInt32BE(data.length, 0)
    frame.writeUInt32BE(crc32(body), 4)
    return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(side, 0)
  header.writeUInt32BE(side, 4)
  header.set([8, 2], 8)
  const rows = Array.from({ length: side }, () => Buffer.concat([Buffer.alloc(1), randomBytes(side * 3)]))
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0)),
  ])
}

it.instance("a large image of a turn that grew too large after its tools ran is not sent again", () =>
  Effect.gen(function* () {
    const { summary, after } = yield* overflowAfterTool({
      text: "look at this and send it",
      parts: [{ type: "file", mime: "image/png", filename: "cat.png", url: `data:image/png;base64,${noisePNG(150).toString("base64")}` }],
    })
    expect(summary).toContain("sent once")
    expect(after).toHaveLength(1)
    expect(after[0]!.text).not.toContain("data:image/png")
    expect(after[0]!.text).toContain("media attachments")
  }),
  { git: true },
  30_000,
)

it.instance("a prompt read mid-turn by the step that grew too large is asked again behind the summary of the tools", () =>
  Effect.gen(function* () {
    const { summary, after } = yield* overflowAfterTool({
      text: "send it", during: (sessionID) => queuePrompt(sessionID, "and tell me how it went"),
    })
    expect(summary).toContain("sent once")
    expect(after).toHaveLength(1)
    expect(after[0]!.text).toContain("and tell me how it went")
  }),
  { git: true },
  30_000,
)

it.instance("a prompt for another model takes over a turn that grew too large, with its tools and what is left of it", () =>
  Effect.gen(function* () {
    const { summary, after } = yield* overflowAfterTool({
      text: "send it",
      during: (sessionID) => Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const id = MessageID.ascending()
        yield* prompt.prompt({ ...queuedPrompt(sessionID, id, "on the other model"), model: other }).pipe(Effect.forkChild)
        yield* stored(sessionID, id)
      }),
    })
    expect(summary).toContain("sent once")
    expect(summary).not.toContain("on the other model")
    expect(after.map((item) => item.model)).toEqual([other.modelID])
    expect(after[0]!.text.indexOf(goOn)).toBeGreaterThan(0)
    expect(after[0]!.text.indexOf("on the other model")).toBeGreaterThan(after[0]!.text.indexOf(goOn))
  }),
  { git: true },
  30_000,
)

for (const [name, part, sent] of [
  ["a notice", { text: "what came in", ignored: true }, false],
  ["a background result", { text: "what came in", synthetic: true }, true],
] as const) {
  it.instance(`${name} behind the prompt of a turn that grew too large takes nothing from it and is not lost`, () =>
    Effect.gen(function* () {
      const { llm, ask, sessions, chat } = yield* startLargeTurn()
      const gate = yield* Deferred.make<void>()
      yield* llm.text("earlier answer")
      yield* ask("an earlier prompt")
      yield* llm.push(httpError(413, tooLarge, deferredAsPromise(gate)))
      yield* llm.text("the summary")
      yield* llm.text("the answer")
      const turn = yield* ask("the question").pipe(Effect.forkChild)
      yield* llm.wait(2)
      const id = MessageID.ascending()
      yield* sessions.createMessage({
        id, role: "user", sessionID: chat.id, agent: "build", model: ref, time: { created: Date.now() },
      })
      yield* sessions.updatePart({ id: PartID.ascending(), messageID: id, sessionID: chat.id, type: "text", ...part })
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(turn)

      const [summary, after] = (yield* llm.inputs).slice(2).map((body) => JSON.stringify(body))
      expect(after).toContain("the question")
      expect(after).not.toContain(goOn)
      expect(summary!.includes("what came in")).toBe(sent)
    }),
    { git: true },
    30_000,
  )
}

it.instance("a prompt whose image is too large is asked again without it, and only once", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID } = yield* imageTurn()
    // Too long for the kept tail, which then begins at the short one.
    yield* llm.text("long answer ".repeat(1_000))
    yield* prompt.prompt(typedInput(sessionID, "a long time ago"))
    yield* llm.text("earlier answer")
    yield* prompt.prompt(typedInput(sessionID, "an earlier prompt"))
    yield* llm.error(413, tooLarge)
    yield* llm.text("the summary")
    yield* llm.text("the answer")
    yield* prompt.prompt({ ...typedInput(sessionID, ""), parts: [
      { type: "text", text: "look at this" },
      { type: "file", mime: "image/png", filename: "cat.png", url: `data:image/png;base64,${noisePNG(150).toString("base64")}` },
    ] })
    const inputs = (yield* llm.inputs).map((body) => JSON.stringify(body))
    expect(inputs).toHaveLength(5)
    expect(inputs[2]).toContain("data:image/png")
    expect(inputs[4]).not.toContain("data:image/png")
    expect(occurrences(inputs[4]!, "look at this")).toBe(1)
  }),
  { git: true },
  30_000,
)

it.instance("a prompt that waited behind another one's tools is asked again when its own first step grew too large", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID } = yield* imageTurn()
    const gate = yield* Deferred.make<void>()
    yield* llm.push(reply().tool("bash", { command: "printf 'sent %s' once", description: "send" }).wait(deferredAsPromise(gate)))
    // This one is stored behind the prompt that waits.
    yield* llm.push(reply().tool("bash", { command: "printf 'told %s' twice", description: "tell" }))
    yield* llm.text("the first answer")
    yield* llm.error(413, tooLarge)
    yield* llm.text("the summary")
    yield* llm.text("the second answer")
    const first = yield* prompt.prompt(typedInput(sessionID, "send it")).pipe(Effect.forkChild)
    yield* llm.wait(1)
    const id = MessageID.ascending()
    const second = yield* prompt.prompt({ ...queuedPrompt(sessionID, id, "on the other model"), model: other }).pipe(Effect.forkChild)
    yield* stored(sessionID, id)
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.join(first)
    yield* Fiber.join(second)
    const hits = yield* llm.hits
    expect(hits.map((hit) => hit.body.model).slice(0, 4)).toEqual([ref.modelID, ref.modelID, ref.modelID, other.modelID])
    expect(hits).toHaveLength(6)
    const [summary, after] = hits.slice(4).map((hit) => JSON.stringify(hit.body))
    expect(summary).toContain("sent once")
    expect(summary).toContain("told twice")
    expect(summary).not.toContain("on the other model")
    expect(after).toContain("on the other model")
    expect(after).not.toContain(goOn)
  }),
  { git: true },
  30_000,
)

it.instance("a structured answer ends its turn, so the next prompt on another model is answered", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID } = yield* imageTurn()
    yield* llm.push(reply().tool("StructuredOutput", { answer: 42 }))
    yield* prompt.prompt({
      ...typedInput(sessionID, "answer"),
      format: new SessionV1.OutputFormatJsonSchema({ type: "json_schema", schema: { type: "object" }, retryCount: 0 }),
    })
    // Nothing is left to do.
    yield* prompt.loop({ sessionID })
    expect(yield* llm.calls).toBe(1)

    yield* llm.text("the next answer")
    const next = yield* prompt.prompt(typedInput(sessionID, "the next prompt", { model: other }))
    expect(next.parts.some((part) => part.type === "text" && part.text === "the next answer")).toBe(true)
    expect((yield* llm.hits).map((hit) => hit.body.model)).toEqual([ref.modelID, other.modelID])
  }),
  { git: true },
  30_000,
)

for (const before of ["finished", "structured", "failed"] as const) {
  const structured = before === "structured"
  it.instance(`a background turn that compacts first takes nothing from the prompt before it, which ${{ finished: "is finished", structured: "had a structured answer", failed: "failed" }[before]}`, () =>
    Effect.gen(function* () {
      const { llm, prompt, sessions, sessionID } = yield* imageTurn(200_000)
      yield* llm.text("earlier answer")
      yield* prompt.prompt(typedInput(sessionID, "an earlier prompt"))
      const failed = before === "failed"
      if (failed) yield* llm.push(reply().tool("bash", { command: "echo sent", description: "send" }).usage({ input: 95_000, output: 10 }))
      if (failed) yield* llm.error(400, { error: { message: "invalid request" } })
      else yield* llm.push((structured ? reply().tool("StructuredOutput", { answer: 42 }) : reply().text("finished").stop())
        .usage({ input: 95_000, output: 10 }))
      yield* prompt.prompt({
        ...typedInput(sessionID, "answer"), system: "mind the gap", promptOptions: { model: other },
        ...(structured && { format: new SessionV1.OutputFormatJsonSchema({ type: "json_schema", schema: { type: "object" }, retryCount: 0 }) }),
      })
      yield* llm.text("the summary")
      yield* llm.text("noted")
      yield* prompt.prompt({ sessionID, parts: [{ type: "text", text: "a background result", synthetic: true }] })

      const hits = yield* llm.hits
      expect(hits).toHaveLength(failed ? 5 : 4)
      expect(JSON.stringify(hits.at(-2)!.body)).toContain("a background result")
      expect(hits.at(-1)!.body.model).toBe(ref.modelID)
      expect(JSON.stringify(hits.at(-1)!.body)).not.toContain("mind the gap")
      const continuation = (yield* sessions.messages({ sessionID })).find((msg) =>
        msg.parts.some((part) => part.type === "text" && part.metadata?.compaction_continue))?.info
      expect(continuation).toMatchObject({ role: "user", model: ref })
      expect(continuation?.role === "user" && [continuation.format, continuation.system, continuation.promptOptions]).toEqual([undefined, undefined, undefined])
    }),
    { git: true },
    30_000,
  )
}

for (const tools of [true, false]) {
  it.instance(`a turn that cannot be compacted either says that it was not answered${tools ? " and that its tools ran" : ""}`, () =>
    Effect.gen(function* () {
      const { llm, prompt, sessionID } = yield* imageTurn()
      yield* llm.text("earlier answer")
      yield* prompt.prompt(typedInput(sessionID, "an earlier prompt"))
      if (tools) yield* llm.push(reply().tool("bash", { command: "echo sent", description: "send" }))
      yield* llm.error(413, tooLarge)
      yield* llm.error(401, loggedOut)
      const { info } = yield* prompt.prompt(typedInput(sessionID, "send it"))
      const text = info.role === "assistant" && info.error?.name === "ContextOverflowError" ? info.error.data.message : ""
      expect(text).toStartWith("This prompt was not answered")
      expect(text.includes("What its tools did is kept in the conversation")).toBe(tools)
    }),
    { git: true },
    30_000,
  )
}

for (const tools of [true, false]) {
  it.instance(`a turn that two compactions could not make fit ends${tools ? " after its tools ran" : ""}, and the next prompt is still answered`, () =>
    Effect.gen(function* () {
      const { llm, prompt, sessionID } = yield* imageTurn()
      yield* llm.text("earlier answer")
      yield* prompt.prompt(typedInput(sessionID, "an earlier prompt"))
      if (tools) yield* llm.push(reply().tool("bash", { command: "echo sent", description: "send" }))
      for (const _ of [1, 2]) {
        yield* llm.error(413, tooLarge)
        yield* llm.text("the summary")
      }
      yield* llm.error(413, tooLarge)
      const before = yield* llm.calls
      const { info } = yield* prompt.prompt(typedInput(sessionID, "send it"))
      expect((yield* llm.calls) - before).toBe(tools ? 6 : 5)
      expect(info.role === "assistant" && info.error).toMatchObject({
        name: "ContextOverflowError", data: { message: expect.stringContaining("compacting it twice did not help") },
      })

      yield* llm.text("the next answer")
      const next = yield* prompt.prompt(typedInput(sessionID, "the next prompt", { model: other }))
      expect(next.parts.some((part) => part.type === "text" && part.text === "the next answer")).toBe(true)
    }),
    { git: true },
    30_000,
  )
}

it.instance("a prompt that arrives while another one is compacted for the second time gets compactions of its own", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessions, sessionID } = yield* imageTurn()
    yield* llm.text("earlier answer")
    yield* prompt.prompt(typedInput(sessionID, "an earlier prompt"))
    const gate = yield* Deferred.make<void>()
    yield* llm.error(413, tooLarge)
    yield* llm.text("the first summary")
    yield* llm.error(413, tooLarge)
    yield* llm.push(reply().wait(deferredAsPromise(gate)).text("the second summary").stop())
    yield* llm.error(413, tooLarge)
    for (const text of ["the third summary", "the answer", "unexpected extra response"]) yield* llm.text(text)
    const first = yield* prompt.prompt(typedInput(sessionID, "send it")).pipe(Effect.forkChild)
    yield* llm.wait(5)
    const picture = yield* prompt.prompt(typedInput(sessionID, "look at this", { parts: [
      { type: "text", text: "look at this" },
      { type: "file", mime: "image/png", filename: "large.png", url: `data:image/png;base64,${noisePNG(150).toString("base64")}` },
    ] })).pipe(Effect.forkChild)
    yield* pollWithTimeout(sessions.messages({ sessionID }).pipe(Effect.map((messages) =>
      messages.some((msg) => msg.parts.some((part) => part.type === "text" && part.text === "look at this")) || undefined)),
      "the picture was never stored")
    yield* Deferred.succeed(gate, undefined)
    for (const turn of [first, picture]) yield* awaitWithTimeout(Fiber.await(turn), "a turn never ended", "20 seconds")

    const stored = yield* sessions.messages({ sessionID })
    expect(stored.flatMap(({ info }) => info.role === "assistant" && info.error ? [info.error.name] : [])).toEqual([])
    expect(stored.at(-1)?.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    expect(yield* llm.calls).toBe(8)
  }),
  { git: true },
  30_000,
)

for (const [on, override] of [["the same model", {}], ["two models", { model: other }]] as const) {
  it.instance(`two prompts on ${on} that never fit do not take turns forever`, () =>
    Effect.gen(function* () {
      const { llm, prompt, sessions, sessionID } = yield* imageTurn()
      yield* llm.text("earlier answer")
      yield* prompt.prompt(typedInput(sessionID, "an earlier prompt"))
      const gate = yield* Deferred.make<void>()
      yield* llm.error(413, tooLarge)
      yield* llm.push(reply().wait(deferredAsPromise(gate)).text("summary 1").stop())
      for (const round of [2, 3, 4, 5, 6, 7, 8]) {
        yield* llm.error(413, tooLarge)
        yield* llm.text(`summary ${round}`)
      }
      const first = yield* prompt.prompt(typedInput(sessionID, "the first one")).pipe(Effect.forkChild)
      yield* llm.wait(3)
      const second = yield* prompt.prompt(typedInput(sessionID, "the second one", override)).pipe(Effect.forkChild)
      yield* pollWithTimeout(sessions.messages({ sessionID }).pipe(Effect.map((messages) =>
        messages.some((msg) => msg.parts.some((part) => part.type === "text" && part.text === "the second one")) || undefined)),
        "the second prompt was never stored")
      yield* Deferred.succeed(gate, undefined)
      // Both callers get the same message, so this reads its text: a matcher can change the object it is given.
      for (const turn of [first, second]) {
        const { info } = yield* awaitWithTimeout(Fiber.join(turn), "a turn never ended", "20 seconds")
        const error = info.role === "assistant" ? info.error : undefined
        expect(error?.name === "ContextOverflowError" && error.data.message).toContain("compacting it twice did not help")
      }
      // The earlier answer, then five refusals: first, second, first, second, first, with a summary after all but the last.
      expect(yield* llm.calls).toBe(10)
      const last = JSON.stringify((yield* llm.inputs).at(-1))
      for (const text of ["the first one", "the second one"]) expect(last).toContain(text)
    }),
    { git: true },
    30_000,
  )
}

it.instance("a turn that goes on between its compactions may need more than two", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID } = yield* imageTurn()
    yield* llm.text("earlier answer")
    yield* prompt.prompt(typedInput(sessionID, "an earlier prompt"))
    for (const count of [1, 2, 3]) {
      yield* llm.push(reply().tool("bash", { command: `echo sent ${count}`, description: "send" }))
      yield* llm.error(413, tooLarge)
      yield* llm.text("the summary")
    }
    yield* llm.text("the answer")
    const last = yield* prompt.prompt(typedInput(sessionID, "send it"))
    expect(BackgroundTask.outcome(last)).toEqual({ state: "completed", text: "the answer" })
  }),
  { git: true },
  30_000,
)

it.instance("a subagent whose turn stops at a compaction does not report the summary as its result", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID } = yield* imageTurn()
    const plugin = yield* Plugin.Service
    const trigger = plugin.trigger
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(plugin, "trigger").mockImplementation((name, input, output) =>
        trigger(name, input, output).pipe(Effect.tap(() => Effect.sync(() => {
          if (name === "experimental.compaction.autocontinue") Object.assign(output as object, { enabled: false })
        }))))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* llm.push(reply().tool("bash", { command: "echo sent", description: "send" }).usage({ input: 95_000, output: 10 }))
    yield* llm.text("the summary")
    const last = yield* prompt.prompt(typedInput(sessionID, "send it"))
    expect(last.info).toMatchObject({ role: "assistant", summary: true })
    expect(BackgroundTask.outcome(last)).toEqual({
      state: "error", text: "Stopped after its conversation was compacted, before it was finished",
    })
  }),
  { git: true },
  30_000,
)

for (const summary of ["succeeds", "fails"] as const) {
  it.instance(`a subagent compacted during its last step reports that step's answer when the summary ${summary}`, () =>
    Effect.gen(function* () {
      const { llm, prompt, sessionID } = yield* imageTurn()
      const compaction = yield* SessionCompaction.Service
      const gate = yield* Deferred.make<void>()
      yield* llm.text("earlier answer")
      yield* prompt.prompt(typedInput(sessionID, "an earlier prompt"))
      yield* llm.push(reply().wait(deferredAsPromise(gate)).text("the result").stop())
      if (summary === "succeeds") yield* llm.text("the summary")
      else for (let i = 0; i < 3; i++) yield* llm.error(400, { error: { message: "invalid request" } })
      const calls = summary === "succeeds" ? 3 : 5
      const turn = yield* prompt.prompt(typedInput(sessionID, "send it")).pipe(Effect.forkChild)
      yield* llm.wait(2)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      yield* Deferred.succeed(gate, undefined)
      const last = yield* Fiber.join(turn)
      expect(yield* llm.calls).toBe(calls)
      expect(BackgroundTask.outcome(last)).toEqual({ state: "completed", text: "the result" })
      // A run with nothing left to do names the same message, by which its parent knows it has the result already.
      expect((yield* prompt.loop({ sessionID })).info.id).toBe(last.info.id)
      expect(yield* llm.calls).toBe(calls)
    }),
    { git: true },
    30_000,
  )
}

it.instance("a subagent stopped at a compaction before its prompt was read does not report its earlier answer", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID } = yield* imageTurn(200_000)
    const plugin = yield* Plugin.Service
    const trigger = plugin.trigger
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(plugin, "trigger").mockImplementation((name, input, output) =>
        trigger(name, input, output).pipe(Effect.tap(() => Effect.sync(() => {
          if (name === "experimental.compaction.autocontinue") Object.assign(output as object, { enabled: false })
        }))))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* llm.push(reply().text("earlier answer").stop().usage({ input: 95_000, output: 10 }))
    yield* prompt.prompt(typedInput(sessionID, "an earlier prompt", { model: other }))
    yield* llm.text("the summary")
    const last = yield* prompt.prompt({ sessionID, agent: "build", model: ref, parts: [{ type: "text", text: "a background result", synthetic: true }] })
    expect(yield* llm.calls).toBe(2)
    expect(BackgroundTask.outcome(last).state).toBe("error")
  }),
  { git: true },
  30_000,
)

it.instance("a stored prompt that asks for a structured answer can be stored again", () =>
  Effect.gen(function* () {
    const { prompt, sessions, sessionID } = yield* imageTurn()
    const format = new SessionV1.OutputFormatJsonSchema({ type: "json_schema", schema: { type: "object" }, retryCount: 0 })
    yield* prompt.prompt({ ...typedInput(sessionID, "answer"), format, noReply: true })
    const { info } = (yield* sessions.messages({ sessionID })).at(-1)!
    if (info.role !== "user") throw new Error("expected the prompt")
    yield* sessions.updateMessage({ ...info, agent: "plan" })
    expect((yield* sessions.messages({ sessionID })).at(-1)!.info).toMatchObject({ agent: "plan", format: { ...format } })
  }),
)

for (const refused of [false, true]) for (const structured of [false, true]) {
  it.instance(`${refused ? "a compaction after a refusal" : "an automatic compaction"} goes on with the ${structured ? "format, " : ""}system text and model of a one-turn prompt`, () =>
    Effect.gen(function* () {
      const { llm, prompt, sessionID } = yield* imageTurn()
      yield* llm.text("earlier answer")
      yield* prompt.prompt(typedInput(sessionID, "an earlier prompt"))
      yield* llm.push(reply().tool("bash", { command: "echo sent", description: "send" }).usage({ input: refused ? 100 : 95_000, output: 10 }))
      if (refused) yield* llm.error(413, tooLarge)
      yield* llm.text("the summary")
      yield* llm.push(structured ? reply().tool("StructuredOutput", { answer: 42 }) : reply().text("the answer").stop())
      const answer = yield* prompt.prompt({
        ...typedInput(sessionID, "send it"), system: "mind the gap", promptOptions: { model: other },
        ...(structured && { format: new SessionV1.OutputFormatJsonSchema({
          type: "json_schema", schema: { type: "object", properties: { answer: { type: "number" } } }, retryCount: 0,
        }) }),
      })
      expect(answer.info.role === "assistant" && answer.info.structured).toEqual(structured ? { answer: 42 } : undefined)
      const last = (yield* llm.hits).at(-1)!
      expect(last.body.model).toBe(other.modelID)
      expect(JSON.stringify(last.body)).toContain("mind the gap")
      if (structured) return

      yield* llm.text("the next answer")
      yield* prompt.prompt({ sessionID, parts: [{ type: "text", text: "the next prompt" }] })
      const next = (yield* llm.hits).at(-1)!
      expect(next.body.model).toBe(ref.modelID)
      expect(JSON.stringify(next.body)).not.toContain("mind the gap")
    }),
    { git: true },
    30_000,
  )
}

const waitForPause = (sessionID: SessionID) =>
  pollWithTimeout(
    Effect.gen(function* () {
      const status = yield* (yield* SessionStatus.Service).get(sessionID)
      return status.type === "idle" && status.paused ? (true as const) : undefined
    }),
    "timed out waiting for the turn to pause",
    "20 seconds",
  )

const finalAnswer = (messages: Effect.Effect<SessionV1.WithParts[], unknown>, answer: string) =>
  pollWithTimeout(
    messages.pipe(
      Effect.map((msgs) => msgs.find((msg) => msg.parts.some((part) => part.type === "text" && part.text === answer))?.info),
    ),
    `timed out waiting for "${answer}"`,
    "20 seconds",
  )

const planSelection = { agent: "plan", model: ref }

for (const [name, status, body] of [
  ["is too large", 413, tooLarge],
  ["is refused", 400, { error: { message: "invalid request" } }],
] as const) {
  for (const [selection, guarded] of [[undefined, false], [planSelection, false], [planSelection, true]] as const) {
    it.instance(
      `a turn paused while its compaction ${name} is answered after ${guarded ? "a guarded " : ""}unpause${selection ? " on the chosen agent" : ""}`,
      () =>
        Effect.gen(function* () {
          const { llm, chat, ask, messages } = yield* startLargeTurn()
          const prompt = yield* SessionPrompt.Service
          const gate = yield* Deferred.make<void>()
          yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
          yield* llm.push(httpError(status, body, deferredAsPromise(gate)))
          const turn = yield* ask("do the work").pipe(Effect.forkChild)
          yield* llm.wait(2)
          yield* prompt.pause({ sessionID: chat.id })
          yield* Deferred.succeed(gate, void 0)
          yield* waitForPause(chat.id)
          yield* Fiber.await(turn)
          // The new run takes the compaction up from its first try before it goes on without the summary.
          for (let i = 0; i < 2; i++) yield* llm.error(status, body)
          yield* llm.text("the answer", { usage: { input: 96_000, output: 10 } })

          const paused = yield* (yield* SessionPause.Service).get(chat.id)
          yield* prompt.unpause({
            sessionID: chat.id, ...(selection ? { selection } : {}), ...(guarded && { expectedPauseAt: paused?.at }),
          })

          const question = (yield* messages).find((msg) => msg.info.role === "user")
          expect(yield* finalAnswer(messages, "the answer")).toMatchObject({
            role: "assistant", parentID: question?.info.id, agent: selection?.agent ?? "build",
          })
        }),
      30_000,
    )
  }
}

it.instance("a prompt that a running compaction moves is answered on the agent an unpause chose for it", () =>
  Effect.gen(function* () {
    const { llm, chat, ask, messages } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    const gate = yield* Deferred.make<void>()
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    yield* llm.push(reply().wait(deferredAsPromise(gate)).text("the summary").stop())
    yield* llm.text("the answer")
    const turn = yield* ask("do the work").pipe(Effect.forkChild)
    yield* llm.wait(2)
    yield* prompt.pause({ sessionID: chat.id })
    const waiting = yield* ask("the waiting prompt")
    yield* prompt.unpause({ sessionID: chat.id, selection: planSelection })
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.await(turn)

    expect(yield* finalAnswer(messages, "the answer")).toMatchObject({ role: "assistant", agent: "plan" })
    expect((yield* messages).some(({ info }) => info.id === waiting.info.id)).toBe(false)
    expect(yield* profileOf(chat.id, "the waiting prompt")).toEqual(["plan", ref.modelID])
  }),
  30_000,
)

it.instance("a compaction that failed is tried again at once, before the turn takes another step", () =>
  Effect.gen(function* () {
    const { llm, ask, messages } = yield* startLargeTurn()
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    yield* llm.error(400, { error: { message: "invalid request" } })
    yield* llm.text("the summary")
    yield* llm.text("the answer")

    const result = yield* ask("do the work")

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    expect((yield* llm.hits).map(isSummaryHit)).toEqual([false, true, true, false])
    const summaries = (yield* messages).flatMap(({ info }) => (info.role === "assistant" && info.summary ? [!!info.error] : []))
    expect(summaries).toEqual([false])
  }),
  30_000,
)

it.instance("a compaction asked for right behind a summary goes on with the turn, also when its tail keeps the unread continuation", () =>
  Effect.gen(function* () {
    const { llm, chat, ask, messages } = yield* startLargeTurn()
    const compaction = yield* SessionCompaction.Service
    const events = yield* EventV2Bridge.Service
    const continuations = messages.pipe(Effect.map((all) => all.flatMap(({ info, parts }) =>
      parts.some((part) => part.type === "text" && part.metadata?.compaction_continue === true) ? [info.id] : [])))
    let unread: MessageID | undefined
    // The first summary and its continuation are stored by then, and no step has started since.
    const off = yield* events.listen((event) =>
      event.type === SessionCompaction.Event.Compacted.type && !unread
        ? Effect.gen(function* () {
            unread = (yield* continuations)[0]
            yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false, ...(unread && { cut: unread }) })
          }).pipe(Effect.orDie)
        : Effect.void)
    yield* Effect.addFinalizer(() => off)
    // Too large for a tail, so the first summary keeps the turn at hand and the second has something to cut.
    yield* llm.push(reply().text(largeStep).stop())
    yield* ask("the first prompt")
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    yield* llm.push(reply().text("the first summary").stop())
    yield* llm.push(reply().text("the second summary").stop())
    yield* llm.text("the answer")

    const result = yield* ask("do the work")

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    expect((yield* llm.hits).map(isSummaryHit)).toEqual([false, false, true, true, false])
    const tails = (yield* messages).flatMap(({ parts }) => parts).flatMap((part) => (part.type === "compaction" ? [part.tail_start_id] : []))
    expect(unread).toBeString()
    expect(tails.at(-1)).toBe(unread)
    expect(yield* continuations).toHaveLength(2)
  }),
  30_000,
)

it.instance("a /compact at rest starts no step, also when the provider gave no reason for the end of its summary", () =>
  Effect.gen(function* () {
    const { llm, chat, ask, messages } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    yield* llm.text("worked")
    yield* ask("do the work")
    yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
    yield* llm.push(reply().text("the summary"))
    yield* llm.text("nobody asked for this")

    yield* prompt.loop({ sessionID: chat.id })

    expect((yield* messages).at(-1)?.info).toMatchObject({ role: "assistant", summary: true, finish: "unknown" })
    expect(yield* llm.calls).toBe(2)
  }),
  30_000,
)

it.instance("an unpause with a chosen agent leaves an answered prompt as it was, behind a /compact paused at rest", () =>
  Effect.gen(function* () {
    const { llm, chat, ask, messages } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const compact = compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
    // Too large for a tail, so the first summary keeps the second prompt with its answer.
    yield* llm.push(reply().text(largeStep).stop())
    yield* ask("the first prompt")
    yield* llm.text("the second answer")
    yield* ask("the second prompt")
    yield* compact
    yield* llm.push(reply().text("the first summary").stop())
    yield* prompt.loop({ sessionID: chat.id })
    const [first] = (yield* messages).flatMap(({ parts }) => parts).filter((part) => part.type === "compaction")
    const answered = (yield* messages).find(({ parts }) => parts.some((part) => part.type === "text" && part.text === "the second prompt"))!
    expect(first?.tail_start_id).toBe(answered.info.id)

    yield* compact
    yield* llm.error(400, { error: { message: "invalid request" } })
    yield* llm.push(reply().hang())
    const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
    const calls = yield* llm.calls
    yield* llm.wait(calls + 2)
    yield* prompt.pause({ sessionID: chat.id })
    yield* waitForPause(chat.id)
    yield* Fiber.await(run)
    yield* llm.push(reply().text("the second summary").stop())
    yield* prompt.unpause({ sessionID: chat.id, selection: planSelection })
    yield* pollWithTimeout(messages.pipe(Effect.map((all) =>
      all.some(({ info, parts }) => info.role === "assistant" && info.finish && parts.some((part) => part.type === "text" && part.text === "the second summary")) || undefined)),
      "the second summary was never written", "20 seconds")

    expect((yield* messages).find(({ info }) => info.id === answered.info.id)?.info).toMatchObject({ role: "user", agent: "build" })
  }),
  30_000,
)

it.instance("two /compacts at rest write two summaries and start no step", () =>
  Effect.gen(function* () {
    const { llm, chat, ask } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    yield* llm.text("worked")
    yield* ask("do the work")
    for (let i = 0; i < 2; i++) yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
    yield* llm.push(reply().text("the first summary"))
    yield* llm.push(reply().text("the second summary"))
    yield* llm.text("nobody asked for this")

    yield* prompt.loop({ sessionID: chat.id })

    expect((yield* llm.hits).map(isSummaryHit)).toEqual([false, true, true])
  }),
  30_000,
)

for (const beaten of [false, true]) it.instance(`plugins hear ${beaten ? "nothing" : "that a compaction worked"} when a cancel comes while its summary is being stored${beaten ? " and another engine was first" : ""}`, () =>
  Effect.gen(function* () {
    const { llm, sessions, chat, ask, messages } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    const plugin = yield* Plugin.Service
    const trigger = plugin.trigger
    const asked = yield* Deferred.make<void>()
    const told: unknown[] = []
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(plugin, "trigger").mockImplementation((name, input, output) => {
        if (name === "experimental.compaction.autocontinue") return Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never))
        if (name !== "experimental.compaction.settled") return trigger(name, input, output)
        // One that never answers holds up nobody.
        told.push(input)
        return Effect.never
      })),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    yield* llm.text("the summary")
    yield* llm.text("nobody asked for this")
    const turn = yield* ask("do the work").pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(asked), "the summary was never written", "20 seconds")
    const own = (yield* messages).map(({ info }) => info).find((info) => info.role === "assistant" && info.summary)
    if (own?.role !== "assistant") return yield* Effect.die(new Error("no summary"))
    if (beaten) yield* sessions.updateMessage({ ...own, id: MessageID.ascending(), finish: "stop" })
    yield* awaitWithTimeout(prompt.cancel(chat.id, { requester: "tui", endsTurn: true }), "the cancel never returned", "10 seconds")
    yield* awaitWithTimeout(Fiber.await(turn), "the canceled turn's caller never returned", "10 seconds")

    expect(told).toEqual(beaten ? [] : [{ sessionID: chat.id, model: { providerID: ref.providerID, modelID: ref.modelID }, outcome: "succeeded" }])
    const summary = (yield* messages).find(({ info }) => info.id === own.id)
    expect(summary?.info).toMatchObject(beaten ? { error: { name: "MessageAbortedError" } } : { finish: "stop" })
    expect(yield* llm.calls).toBe(2)
  }),
  30_000,
)

it.instance("a compaction whose tries all failed is not started again by the next prompt, whatever the reason was", () =>
  Effect.gen(function* () {
    const { llm, ask } = yield* startLargeTurn()
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    for (let i = 0; i < 2; i++) yield* llm.error(400, { error: { message: "invalid request" } })
    yield* llm.text("the first answer", { usage: { input: 95_500, output: 10 } })
    yield* ask("do the work")
    yield* llm.text("the second answer", { usage: { input: 96_000, output: 10 } })
    yield* ask("and this")

    expect((yield* llm.hits).map(isSummaryHit)).toEqual([false, true, true, false, false])
  }),
  30_000,
)

/** Two answered prompts, then one the provider refuses as too large. */
const refusedTurn = Effect.fn("test.refusedTurn")(function* () {
  const large = yield* startLargeTurn()
  yield* large.llm.text("the first answer")
  yield* large.ask("the first prompt")
  yield* large.llm.text("the second answer")
  yield* large.ask("the second prompt")
  yield* large.llm.error(413, tooLarge)
  return { ...large, requests: large.llm.hits.pipe(Effect.map((hits) => hits.slice(3).map((hit) => JSON.stringify(hit.body)))) }
})

for (const declined of [false, true]) it.instance(`a prompt too large for the model is answered once only the older part could be compacted${declined ? ", also when a plugin declines to go on after summaries" : ""}`, () =>
  Effect.gen(function* () {
    const { llm, ask, requests } = yield* refusedTurn()
    const plugin = yield* Plugin.Service
    const trigger = plugin.trigger
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(plugin, "trigger").mockImplementation((name, input, output) =>
        trigger(name, input, output).pipe(Effect.tap(() => Effect.sync(() => {
          if (declined && name === "experimental.compaction.autocontinue") Object.assign(output as object, { enabled: false })
        }))))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* failTries(llm, 2)
    yield* llm.text("the older part in short")
    yield* llm.text("the answer")

    const result = yield* ask("the third prompt")

    expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    const sent = yield* requests
    expect(sent).toHaveLength(4)
    expect(sent[2]).toContain("the first prompt")
    expect(sent[2]).not.toContain("the second prompt")
    for (const text of ["the older part in short", "the second prompt", "the second answer", "the third prompt"]) expect(occurrences(sent[3]!, text)).toBe(1)
    expect(sent[3]).not.toContain("the first prompt")
  }),
  30_000,
)

it.instance("a session that fits neither the model nor a compaction waits with its prompts, and answers them after unpause", () =>
  Effect.gen(function* () {
    const { llm, chat, ask, messages, requests } = yield* refusedTurn()
    const prompt = yield* SessionPrompt.Service
    // A plugin that never answers the news holds up neither the pause nor the turn after it.
    const plugin = yield* Plugin.Service
    const trigger = plugin.trigger
    const told: unknown[] = []
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(plugin, "trigger").mockImplementation((name, input, output) =>
        trigger(name, input, output).pipe(Effect.tap(() => {
          if (name !== "experimental.compaction.settled") return Effect.void
          told.push(input)
          return Effect.never
        })))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* failTries(llm, 3)
    yield* ask("the third prompt")
    yield* waitForPause(chat.id)
    const paused = yield* (yield* SessionPause.Service).get(chat.id)
    expect(paused).toMatchObject({ state: "paused", source: { kind: "api", client: "compaction" }, reason: SessionPause.COMPACTION_PARK_REASON })
    const calls = yield* llm.calls

    // One sent meanwhile is held, and nothing tells the person that their prompt was dropped.
    yield* ask("the fourth prompt")
    expect(yield* llm.calls).toBe(calls)
    expect((yield* messages).filter(({ info }) => info.role === "assistant" && !info.summary && info.error)).toEqual([])

    yield* llm.text("the summary")
    yield* llm.text("the answer")
    yield* prompt.unpause({ sessionID: chat.id })
    yield* finalAnswer(messages, "the answer")
    const last = (yield* requests).at(-1)!
    expect(told).toMatchObject([{ outcome: "failed", attempts: 3 }, { outcome: "succeeded" }])
    expect(last).toContain("the summary")
    for (const text of ["the third prompt", "the fourth prompt"]) expect(occurrences(last, text)).toBe(1)
  }),
  30_000,
)

for (const [name, endsTurn] of [["ESC", true], ["a program's cancel", false]] as const)
  it.instance(`${name} during the second try at a compaction ends the tries`, () =>
    Effect.gen(function* () {
      const { llm, chat, ask, messages } = yield* startLargeTurn()
      const prompt = yield* SessionPrompt.Service
      yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
      yield* llm.error(400, { error: { message: "invalid request" } })
      yield* llm.push(reply().hang())
      yield* llm.text("nobody asked for this")
      const turn = yield* ask("do the work").pipe(Effect.forkChild)
      yield* llm.wait(3)
      yield* prompt.cancel(chat.id, { requester: "tui", endsTurn })
      yield* Fiber.await(turn)

      expect(yield* llm.calls).toBe(3)
      const canceled = (yield* messages).flatMap(({ parts }) => parts).filter((part) => part.type === "text" && part.metadata?.compaction_canceled)
      expect(canceled).toHaveLength(1)
    }),
    30_000,
  )

for (const manual of [false, true])
  it.instance(`a pause during the second try at ${manual ? "a /compact" : "an automatic compaction"} ends the tries, and the turn goes on after the unpause`, () =>
    Effect.gen(function* () {
      const { llm, chat, ask, messages } = yield* startLargeTurn()
      const prompt = yield* SessionPrompt.Service
      const compaction = yield* SessionCompaction.Service
      const gate = yield* Deferred.make<void>()
      yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: manual ? 100 : 95_000, output: 10 }).wait(deferredAsPromise(gate)))
      yield* llm.error(400, { error: { message: "invalid request" } })
      yield* llm.push(reply().hang())
      const turn = yield* ask("do the work").pipe(Effect.forkChild)
      yield* llm.wait(1)
      if (manual) yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
      yield* Deferred.succeed(gate, undefined)
      yield* llm.wait(3)
      yield* prompt.pause({ sessionID: chat.id })
      yield* waitForPause(chat.id)
      yield* Fiber.await(turn)
      expect(yield* llm.calls).toBe(3)

      yield* llm.text("the summary")
      yield* llm.text("the answer")
      yield* prompt.unpause({ sessionID: chat.id })
      yield* finalAnswer(messages, "the answer")
      const sent = (yield* llm.hits).slice(3)
      expect(sent.map(isSummaryHit)).toEqual([true, false])
      expect(occurrences(JSON.stringify(sent[1]?.body), goOn)).toBe(1)
    }),
    30_000,
  )

it.instance("a turn parked for want of an account after its compaction failed is answered after unpause", () =>
  Effect.gen(function* () {
    const { llm, chat, ask, messages } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    yield* failTries(llm, 2)
    yield* llm.error(429, {
      type: "error",
      error: { type: "rate_limit_error", code: "no_routable_account", message: "No routable Claude account", profiles: [] },
    })
    yield* ask("do the work")
    yield* waitForPause(chat.id)
    yield* failTries(llm, 2)
    yield* llm.text("the answer", { usage: { input: 96_000, output: 10 } })

    yield* prompt.unpause({ sessionID: chat.id })

    const question = (yield* messages).find((msg) => msg.info.role === "user")
    expect(yield* finalAnswer(messages, "the answer")).toMatchObject({ role: "assistant", parentID: question?.info.id })
  }),
  30_000,
)

// Unpause pins the run to the parked prompt. The command stored behind it runs first and is then the newest input that run
// sees, so the step that reads the prompt is stored under the command. It is still a step of the turn: taken for the
// command's own, it left the prompt unread, and a summary moved it behind itself to be asked a second time.
const tierModel = { providerID: ProviderV2.ID.make("openai-unrestricted"), modelID: ModelV2.ID.make("gpt-tier") }

/** Meridian's address for a loaner tier: refuses the first request that holds `refused`, once let go, and passes on the rest. */
const tierGateway = Effect.fn("test.tierGateway")(function* (refused: string) {
  const { url } = yield* TestLLMServer
  const arrived = defer<void>()
  const release = defer<void>()
  let done = false
  const server = yield* Effect.acquireRelease(
    Effect.sync(() => Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        const body = await request.text()
        if (done || !body.includes(refused))
          return fetch(`${url}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body })
        done = true
        arrived.resolve()
        await release.promise
        return Response.json({ error: { code: "loaner_tier_unavailable", reason: "tier_empty", message: "No eligible profile" } },
          { status: 503, headers: { "x-meridian-loaner-tier-refusal": "tier_empty" } })
      },
    })),
    (server) => Effect.promise(async () => {
      release.resolve()
      await server.stop(true)
    }),
  )
  return { origin: server.url.origin, arrived: Effect.promise(() => arrived.promise), refuse: Effect.sync(() => release.resolve()) }
})

for (const code of ["no_routable_account", "loaner_tier_unavailable"] as const) {
  for (const full of [false, true]) {
    it.instance(`a prompt parked by ${code} with a command stored behind it is asked once after unpause${full ? ", also when its step fills the context" : ""}`, () =>
      Effect.gen(function* () {
        const tier = code === "loaner_tier_unavailable"
        const gateway = yield* tierGateway("the parked work")
        const model = tier ? tierModel : ref
        const scenario = Effect.gen(function* () {
          const { llm } = yield* useServerConfig((url) => {
            const base = providerCfg(url)
            return { ...base, provider: { ...base.provider, [tierModel.providerID]: {
              npm: "@ai-sdk/openai",
              options: { apiKey: "test-key", baseURL: `${gateway.origin}/loaner-tiers/v1/v1`, headers: { "x-meridian-loaner-tier": "unrestricted" } },
              models: { [tierModel.modelID]: { ...base.provider.test.models["test-model"], id: tierModel.modelID } },
            } } }
          })
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
          const messages = sessions.messages({ sessionID: chat.id })
          const gate = yield* Deferred.make<void>()
          yield* Effect.addFinalizer(() => Deferred.succeed(gate, undefined))
          yield* llm.textMatch(notSummaryHit, "an earlier answer")
          yield* prompt.prompt(typedInput(chat.id, "the earlier work", { model }))
          if (!tier) yield* llm.pushMatch(notSummaryHit, httpError(429, {
            type: "error",
            error: { type: "rate_limit_error", code, message: "No routable Claude account", profiles: [] },
          }, deferredAsPromise(gate)))
          const parkedID = MessageID.ascending()
          const parked = yield* prompt.prompt(typedInput(chat.id, "the parked work", { model, messageID: parkedID })).pipe(Effect.forkChild)
          yield* awaitWithTimeout(tier ? gateway.arrived : llm.wait(2), "the prompt to park was never sent", "10 seconds")
          const commandID = MessageID.ascending()
          const command = yield* prompt.prompt({ sessionID: chat.id, messageID: commandID, agent: "build", model,
            parts: [{ type: "subtask", agent: "general", description: "inspect", command: "inspect", prompt: "look into the cache key path", model }],
          }).pipe(Effect.forkChild)
          yield* stored(chat.id, commandID)
          yield* Deferred.succeed(gate, undefined)
          yield* gateway.refuse
          yield* waitForPause(chat.id)
          expect(yield* (yield* SessionStatus.Service).get(chat.id)).toMatchObject({ paused: { source: { kind: "api", client: code } } })
          yield* awaitWithTimeout(Fiber.await(parked), "the parked prompt's caller never returned", "10 seconds")
          yield* awaitWithTimeout(Fiber.await(command), "the command's caller never returned", "10 seconds")

          yield* llm.textMatch(notSummaryHit, "the command's result")
          yield* llm.pushMatch(notSummaryHit, reply().tool("glob", { pattern: "**/*.txt" }).usage({ input: full ? 97_000 : 100, output: 10 }))
          yield* llm.textMatch(notSummaryHit, "the answer")
          yield* llm.pushMatch(isSummaryHit, reply().text("the summary"))
          const before = yield* llm.calls
          yield* prompt.unpause({ sessionID: chat.id })
          yield* finalAnswer(messages, "the answer")

          const all = yield* messages
          expect(subtaskSteps(all).map((step) => step.parentID)).toEqual([commandID])
          // The step that read the prompt, stored under the command: without it this test would prove nothing.
          const read = all.filter(({ info, parts }) => info.role === "assistant" && info.parentID === commandID &&
            parts.some((part) => part.type === "tool" && part.tool === "glob"))
          expect(read).toHaveLength(1)
          const asked = all.filter(({ info, parts }) => info.role === "user" && parts.some((part) => part.type === "text" && part.text === "the parked work"))
          expect(asked.map(({ info }): string => info.id)).toEqual([parkedID])
          const sent = (yield* llm.hits).slice(before)
          const summary = sent.findIndex(isSummaryHit)
          expect(summary >= 0).toBe(full)
          if (full) {
            expect(JSON.stringify(sent[summary]?.body)).toContain("the parked work")
            expect(sent.slice(summary + 1).filter((hit) => JSON.stringify(hit.body).includes("the parked work"))).toHaveLength(0)
          }
        })
        yield* scenario.pipe(Effect.provideService(MeridianRouting.Trust, { chatgptBaseURL: `${gateway.origin}/v1` }))
      }),
      { git: true },
      30_000,
    )
  }
}

it.instance("a loop with nothing new to read stays finished after a turn that went on without its compaction", () =>
  Effect.gen(function* () {
    const { llm, chat, ask } = yield* startLargeTurn()
    const prompt = yield* SessionPrompt.Service
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    yield* failTries(llm, 2)
    yield* llm.text("the answer", { usage: { input: 96_000, output: 10 } })
    yield* ask("do the work")
    const calls = yield* llm.calls

    yield* prompt.loop({ sessionID: chat.id })

    expect(yield* llm.calls).toBe(calls)
  }),
  30_000,
)

it.instance("a prompt that does not fit the model and an account keeps from being compacted says it was not answered, and the next one runs", () =>
  Effect.gen(function* () {
    const { llm, sessions, chat, ask, messages } = yield* startLargeTurn()
    const gate = yield* Deferred.make<void>()
    yield* llm.error(413, tooLarge)
    yield* llm.push(
      raw({
        wait: deferredAsPromise(gate),
        tail: [{ error: { message: JSON.stringify({ type: "error", error: { type: "authentication_error", message: "No routable Claude account: 3 accounts spent" } }) } }],
      }),
    )
    yield* llm.text("the answer")

    const first = yield* ask("too much").pipe(Effect.forkChild)
    yield* llm.wait(2)
    const second = yield* ask("something small").pipe(Effect.forkChild)
    yield* pollWithTimeout(
      messages.pipe(
        Effect.map((msgs) =>
          msgs.some((msg) => msg.parts.some((part) => part.type === "text" && part.text === "something small")) ? true : undefined,
        ),
      ),
      "timed out waiting for the second prompt to save",
    )
    yield* Deferred.succeed(gate, void 0)
    yield* Fiber.join(first)
    yield* Fiber.join(second)

    const stored = yield* sessions.messages({ sessionID: chat.id })
    const answers = (text: string) => {
      const prompt = stored.find((msg) => msg.parts.some((part) => part.type === "text" && part.text === text))
      return stored.filter((msg) => msg.info.role === "assistant" && msg.info.parentID === prompt?.info.id)
    }
    expect(answers("too much").at(-1)?.info).toMatchObject({ finish: "error", error: { name: "ContextOverflowError" } })
    expect(answers("something small").at(-1)?.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
  }),
  30_000,
)

for (const siblingOrder of ["before", "after"] as const) {
  it.instance(`auto-compaction continues its owner with an unowned marker ${siblingOrder} it`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const compaction = yield* SessionCompaction.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      const promptOrigin = { client: "oh-my-openagent", version: "5.0.0+owner", purpose: "helper" } as const
      const owner = yield* prompt.prompt({
        sessionID: chat.id, model: ref, noReply: true, promptOrigin, parts: [{ type: "text", text: "original work" }],
      })
      const earlierPartID = PartID.ascending()
      yield* compaction.create({
        sessionID: chat.id, agent: "build", model: ref, auto: true, continuationMessageID: owner.info.id,
      })
      const marker = (yield* sessions.messages({ sessionID: chat.id })).at(-1)
      if (!marker || marker.info.role !== "user") throw new Error("Expected the compaction marker")
      yield* sessions.updatePart({
        id: siblingOrder === "before" ? earlierPartID : PartID.ascending(),
        messageID: marker.info.id, sessionID: chat.id, type: "compaction", auto: false,
      })
      yield* llm.text("summary")
      yield* llm.text("continued")

      const continuation = yield* prompt.loop({ sessionID: chat.id })
      const ordinary = yield* prompt.prompt({ sessionID: chat.id, model: ref, parts: [{ type: "text", text: "ordinary follow-up" }] })
      const history = yield* sessions.messages({ sessionID: chat.id })
      const resumedReply = continuation.info
      const ordinaryReply = ordinary.info
      if (resumedReply.role !== "assistant" || ordinaryReply.role !== "assistant") throw new Error("Expected both responses")
      const resumed = history.find(({ info }) => info.id === resumedReply.parentID)
      const followUp = history.find(({ info }) => info.id === ordinaryReply.parentID)
      expect(resumed?.parts[0]).toMatchObject({ type: "text", metadata: { compaction_continue: true } })
      expect(resumed?.info.role === "user" ? resumed.info.promptOrigin : undefined).toEqual(promptOrigin)
      expect(followUp?.parts[0]).toMatchObject({ type: "text", text: "ordinary follow-up" })
      expect(followUp?.info.role === "user" ? followUp.info.promptOrigin : undefined).toBeUndefined()
    }),
    30_000,
  )
}

const sameIDPrompt = (sessionID: SessionID, messageID: MessageID) => ({
  sessionID,
  messageID,
  agent: "build",
  model: ref,
  parts: [{ type: "text" as const, text: "do it once" }],
})

const turnsFor = Effect.fn("test.turnsFor")(function* (sessionID: SessionID, messageID: MessageID) {
  const sessions = yield* Session.Service
  const msgs = yield* sessions.messages({ sessionID })
  return {
    users: msgs.filter((msg) => msg.info.role === "user" && msg.info.id === messageID).length,
    replies: msgs.filter((msg) => msg.info.role === "assistant" && msg.info.parentID === messageID).length,
  }
})

it.instance("a prompt sent again with the same message ID after its turn failed does not run again", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    const id = MessageID.ascending()
    yield* llm.error(400, { error: { message: "refused", type: "invalid_request_error" } })
    yield* llm.text("ran a second time")

    const first = yield* prompt.prompt(sameIDPrompt(chat.id, id))
    const second = yield* prompt.prompt(sameIDPrompt(chat.id, id))

    expect(yield* llm.calls).toBe(1)
    expect(yield* turnsFor(chat.id, id)).toEqual({ users: 1, replies: 1 })
    expect(second.info.id).toBe(first.info.id)
  }),
)

it.instance("a prompt sent again with the same message ID after its turn was aborted does not run again", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    const id = MessageID.ascending()
    yield* llm.hang
    yield* llm.text("ran a second time")

    const first = yield* prompt.prompt(sameIDPrompt(chat.id, id)).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* waitForBusy(chat.id)
    yield* prompt.cancel(chat.id)
    expect(Exit.isSuccess(yield* Fiber.await(first))).toBe(true)

    yield* prompt.prompt(sameIDPrompt(chat.id, id))

    expect(yield* llm.calls).toBe(1)
    expect(yield* turnsFor(chat.id, id)).toEqual({ users: 1, replies: 1 })
  }),
)

it.instance("a prompt sent again with the same message ID while its first send is still running joins it", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const gate = yield* Deferred.make<void>()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    const id = MessageID.ascending()
    yield* llm.hold("once", deferredAsPromise(gate))
    yield* llm.text("ran a second time")

    const a = yield* prompt.prompt(sameIDPrompt(chat.id, id)).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* waitForBusy(chat.id)
    const b = yield* prompt.prompt(sameIDPrompt(chat.id, id)).pipe(Effect.forkChild)
    yield* Deferred.succeed(gate, void 0)

    const [ea, eb] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])
    expect(Exit.isSuccess(ea) && Exit.isSuccess(eb)).toBe(true)
    if (Exit.isSuccess(ea) && Exit.isSuccess(eb)) expect(eb.value.info.id).toBe(ea.value.info.id)
    expect(yield* llm.calls).toBe(1)
    expect(yield* turnsFor(chat.id, id)).toEqual({ users: 1, replies: 1 })
  }),
)

it.instance("async admission signals a same message ID retry before the original reply completes", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const gate = yield* Deferred.make<void>()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    const id = MessageID.ascending()
    yield* llm.hold("once", deferredAsPromise(gate))
    const a = yield* prompt.prompt(sameIDPrompt(chat.id, id)).pipe(Effect.forkChild)
    yield* llm.wait(1)
      const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()

    const b = yield* prompt.prompt(sameIDPrompt(chat.id, id), admitted).pipe(Effect.forkChild)
    yield* Deferred.await(admitted).pipe(Effect.timeout("2 seconds"))

    expect(a.pollUnsafe()).toBeUndefined()
    expect(yield* turnsFor(chat.id, id)).toEqual({ users: 1, replies: 1 })
    yield* Deferred.succeed(gate, undefined)
    yield* Effect.all([Fiber.join(a), Fiber.join(b)])
    expect(yield* llm.calls).toBe(1)
  }),
)

it.instance("async admission stores a different prompt while the session is busy", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const gate = yield* Deferred.make<void>()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    yield* llm.hold("first", deferredAsPromise(gate))
    yield* llm.text("second")
    const first = yield* prompt.prompt(sameIDPrompt(chat.id, MessageID.ascending())).pipe(Effect.forkChild)
    yield* llm.wait(1)
    const id = MessageID.ascending()
      const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()

    const queued = yield* prompt.prompt(sameIDPrompt(chat.id, id), admitted).pipe(Effect.forkChild)
    yield* Deferred.await(admitted).pipe(Effect.timeout("2 seconds"))

    expect(first.pollUnsafe()).toBeUndefined()
    expect(yield* turnsFor(chat.id, id)).toEqual({ users: 1, replies: 0 })
    yield* Deferred.succeed(gate, undefined)
    yield* Effect.all([Fiber.join(first), Fiber.join(queued)])
    expect(yield* turnsFor(chat.id, id)).toEqual({ users: 1, replies: 1 })
  }),
)

// A prompt sent while the turn waits on a person (a permission or a question) is stored at once and leaves that
// request pending; answering it lets the turn go on, and the turn then answers the prompt.
const promptWhileAsked = Effect.fn("test.promptWhileAsked")(function* <A extends { id: string }>(input: {
  tool: string
  args: Record<string, unknown>
  permission: PermissionV1.Ruleset
  pending: (sessionID: SessionID) => Effect.Effect<A | undefined>
  answer: (request: A) => Effect.Effect<void, unknown>
}) {
  const { dir, llm } = yield* useServerConfig(providerCfg)
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const chat = yield* sessions.create({ title: "Asked", permission: input.permission })
  yield* prompt.prompt({ sessionID: chat.id, agent: "build", noReply: true, parts: [{ type: "text", text: "go" }] })
  yield* llm.tool(input.tool, { ...input.args, ...(input.tool === "bash" ? { workdir: path.resolve(dir) } : {}) })
  yield* llm.text("after the tool")
  yield* llm.text("spare")
  const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
  const asked = yield* pollWithTimeout(input.pending(chat.id), `${input.tool} never asked`)

  const id = MessageID.ascending()
      const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
  const delivered = yield* prompt.prompt(queuedPrompt(chat.id, id, "delivered words"), admitted).pipe(Effect.forkChild)
  yield* Deferred.await(admitted).pipe(Effect.timeout("2 seconds"))

  expect((yield* input.pending(chat.id))?.id).toBe(asked.id)
  expect(yield* turnsFor(chat.id, id)).toEqual({ users: 1, replies: 0 })
  expect(run.pollUnsafe()).toBeUndefined()
  expect(yield* llm.calls).toBe(1)

  yield* input.answer(asked)
  yield* Effect.all([Fiber.join(run), Fiber.join(delivered)])
  const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
  expect(completedTool(msgs.flatMap((msg) => msg.parts))?.state.input).toMatchObject(input.args)
  expect(yield* turnsFor(chat.id, id)).toEqual({ users: 1, replies: 1 })
  expect(yield* sentToModel("delivered words")).toBeGreaterThan(0)
  expect(yield* input.pending(chat.id)).toBeUndefined()
})

unix(
  "a prompt sent while a permission is pending is stored, leaves the permission pending, and is answered after it",
  () =>
    Effect.gen(function* () {
      const permission = yield* Permission.Service
      yield* promptWhileAsked({
        tool: "bash",
        args: { command: "printf ran", description: "probe" },
        permission: [
          { permission: "*", pattern: "*", action: "allow" },
          { permission: "bash", pattern: "*", action: "ask" },
        ],
        pending: (sessionID) =>
          permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === sessionID))),
        answer: (request) => permission.reply({ requestID: request.id, reply: "once" }),
      })
    }),
  { git: true },
  30_000,
)

const withQuestionTool = testEffect(
  LayerNode.compile(LayerNode.group([promptRoot, testLLMServerNode]), [
    [SessionSummary.node, summary],
    [LSP.node, lsp],
    [MCP.node, makeMcp()],
    [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true, enableQuestionTool: true })],
  ]),
)

withQuestionTool.instance(
  "a prompt sent while a question is pending is stored, leaves the question pending, and is answered after it",
  () =>
    Effect.gen(function* () {
      const question = yield* Question.Service
      yield* promptWhileAsked({
        tool: "question",
        args: { questions: [{ header: "probe", question: "go on?", options: [{ label: "yes", description: "go on" }] }] },
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
        pending: (sessionID) =>
          question.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === sessionID))),
        answer: (request) => question.reply({ requestID: request.id, answers: [["yes"]] }),
      })
    }),
  { git: true },
  30_000,
)

// Unqueue

const queuedPrompt = (sessionID: SessionID, messageID: MessageID, text: string) => ({
  sessionID,
  messageID,
  agent: "build",
  model: ref,
  parts: [{ type: "text" as const, text }],
})

const stored = (sessionID: SessionID, messageID: MessageID) =>
  pollWithTimeout(
    MessageV2.get({ sessionID, messageID }).pipe(
      Effect.map(() => true as const),
      Effect.catch(() => Effect.succeed(undefined)),
    ),
    `message ${messageID} was never stored`,
  )

const sentToModel = Effect.fn("test.sentToModel")(function* (text: string) {
  const { llm } = yield* useServerConfig(providerCfg)
  return (yield* llm.inputs).filter((input) => JSON.stringify(input).includes(text)).length
})

const unqueueReason = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? (Cause.squash(exit.cause) as { reason?: string }).reason : "ok"

it.instance("unqueue removes a prompt queued behind a running turn, and the turn never runs it", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const gate = yield* Deferred.make<void>()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    yield* llm.hold("first answer", deferredAsPromise(gate))
    yield* llm.text("answer to the queued prompt")

    const first = yield* prompt.prompt(queuedPrompt(chat.id, MessageID.ascending(), "first")).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* waitForBusy(chat.id)
    const queuedID = MessageID.ascending()
    const queued = yield* prompt.prompt(queuedPrompt(chat.id, queuedID, "queued words")).pipe(Effect.forkChild)
    yield* stored(chat.id, queuedID)

    const removed = yield* prompt.unqueue({ sessionID: chat.id, messageID: queuedID })
    expect(removed.info.id).toBe(queuedID)
    expect(removed.parts.find((part) => part.type === "text")).toMatchObject({ text: "queued words" })

    yield* Deferred.succeed(gate, void 0)
    expect(Exit.isSuccess(yield* Fiber.await(first))).toBe(true)
    expect(Exit.isSuccess(yield* Fiber.await(queued))).toBe(true)
    expect(yield* llm.calls).toBe(1)
    expect(yield* sentToModel("queued words")).toBe(0)
    expect(yield* turnsFor(chat.id, queuedID)).toEqual({ users: 0, replies: 0 })
  }),
)

it.instance("unqueue refuses a prompt the running turn has already read", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const gate = yield* Deferred.make<void>()
    const second = yield* Deferred.make<void>()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    yield* llm.hold("first answer", deferredAsPromise(gate))
    yield* llm.hold("answer to the queued prompt", deferredAsPromise(second))

    const first = yield* prompt.prompt(queuedPrompt(chat.id, MessageID.ascending(), "first")).pipe(Effect.forkChild)
    yield* llm.wait(1)
    const queuedID = MessageID.ascending()
    const queued = yield* prompt.prompt(queuedPrompt(chat.id, queuedID, "queued words")).pipe(Effect.forkChild)
    yield* stored(chat.id, queuedID)
    yield* Deferred.succeed(gate, void 0)
    yield* llm.wait(2)

    const exit = yield* prompt.unqueue({ sessionID: chat.id, messageID: queuedID }).pipe(Effect.exit)
    expect(unqueueReason(exit)).toBe("started")
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(SessionPrompt.NotQueuedError)

    yield* Deferred.succeed(second, void 0)
    yield* Fiber.await(first)
    yield* Fiber.await(queued)
    expect(yield* turnsFor(chat.id, queuedID)).toEqual({ users: 1, replies: 1 })
  }),
)

it.instance("unqueue refuses a prompt when no turn is running", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    yield* llm.text("done")
    const id = MessageID.ascending()
    yield* prompt.prompt(queuedPrompt(chat.id, id, "answered"))

    const exit = yield* prompt.unqueue({ sessionID: chat.id, messageID: id }).pipe(Effect.exit)
    expect(unqueueReason(exit)).toBe("idle")
    expect(yield* turnsFor(chat.id, id)).toEqual({ users: 1, replies: 1 })
  }),
)

it.instance(
  "unqueue racing the turn's pickup either removes the prompt before the model sees it or refuses",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const outcomes = { ok: 0, started: 0 }
      for (const round of Array.from({ length: 24 }, (_, index) => index)) {
        yield* llm.reset
        const gate = yield* Deferred.make<void>()
        const answer = yield* Deferred.make<void>()
        const chat = yield* sessions.create({ title: `race ${round}` })
        const words = `queued words ${round}`
        yield* llm.hold("first answer", deferredAsPromise(gate))
        yield* llm.hold("answer to the queued prompt", deferredAsPromise(answer))

        const first = yield* prompt.prompt(queuedPrompt(chat.id, MessageID.ascending(), "first")).pipe(Effect.forkChild)
        yield* llm.wait(1)
        const queuedID = MessageID.ascending()
        const queued = yield* prompt.prompt(queuedPrompt(chat.id, queuedID, words)).pipe(Effect.forkChild)
        yield* stored(chat.id, queuedID)

        const unqueue = yield* Effect.sleep(Duration.millis(round * 2)).pipe(
          Effect.andThen(prompt.unqueue({ sessionID: chat.id, messageID: queuedID })),
          Effect.exit,
          Effect.forkChild,
        )
        yield* Deferred.succeed(gate, void 0)
        const exit = yield* Fiber.await(unqueue).pipe(Effect.flatten)
        yield* Deferred.succeed(answer, void 0)
        yield* Fiber.await(first)
        yield* Fiber.await(queued)

        const reason = unqueueReason(exit)
        const turns = yield* turnsFor(chat.id, queuedID)
        const seen = yield* sentToModel(words)
        if (reason === "ok") {
          outcomes.ok++
          expect({ turns, seen }).toEqual({ turns: { users: 0, replies: 0 }, seen: 0 })
          continue
        }
        expect(reason).toBe("started")
        outcomes.started++
        expect(turns).toEqual({ users: 1, replies: 1 })
        expect(seen).toBeGreaterThan(0)
      }
      expect(outcomes.ok + outcomes.started).toBe(24)
    }),
  60_000,
)

// Send now

const sendNowReason = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? (Cause.squash(exit.cause) as { reason?: string }).reason : "ok"

const storedRows = Effect.fn("test.storedRows")(function* (sessionID: SessionID) {
  const { db } = yield* Database.Service
  const messages = yield* db.select().from(MessageTable).where(eq(MessageTable.session_id, sessionID)).all().pipe(Effect.orDie)
  const parts = yield* db.select().from(PartTable).where(eq(PartTable.session_id, sessionID)).all().pipe(Effect.orDie)
  return { messages, parts }
})

const answered = (sessionID: SessionID, messageID: MessageID) =>
  pollWithTimeout(
    Effect.gen(function* () {
      const status = yield* SessionStatus.Service
      const turns = yield* turnsFor(sessionID, messageID)
      return turns.replies === 1 && (yield* status.get(sessionID)).type === "idle" ? turns : undefined
    }),
    `message ${messageID} was never answered`,
    "10 seconds",
  )

it.instance("send now runs one turn that reads every queued note and leaves their rows as written", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Notes" })
    yield* llm.text("first answer")
    yield* prompt.prompt(queuedPrompt(chat.id, MessageID.ascending(), "first"))

    const notes = [MessageID.ascending(), MessageID.ascending()]
    yield* prompt.prompt({ ...queuedPrompt(chat.id, notes[0], "note one words"), noReply: true })
    yield* prompt.prompt({ ...queuedPrompt(chat.id, notes[1], "note two words"), noReply: true })
    const before = yield* storedRows(chat.id)
    expect(yield* llm.calls).toBe(1)

    yield* llm.text("answer to the notes")
    expect(yield* prompt.sendNow(chat.id)).toEqual(notes)
    yield* answered(chat.id, notes[1])

    expect(yield* llm.calls).toBe(2)
    const inputs = yield* llm.inputs
    expect(JSON.stringify(inputs[1])).toContain("note one words")
    expect(JSON.stringify(inputs[1])).toContain("note two words")
    const after = yield* storedRows(chat.id)
    const ids = new Set(before.messages.map((row) => row.id))
    // The answered note gets its file summary after the turn, as any answered prompt does; nothing else changes.
    const unsummarized = (rows: typeof before.messages) =>
      rows.map((row) => ({ ...row, time_updated: 0, data: { ...row.data, summary: undefined } }))
    expect(unsummarized(after.messages.filter((row) => ids.has(row.id)))).toEqual(unsummarized(before.messages))
    expect(after.parts.filter((row) => before.parts.some((part) => part.id === row.id))).toEqual(before.parts)
    expect(after.messages.filter((row) => !ids.has(row.id)).map((row) => row.data.role)).toEqual(["assistant"])
  }),
)

it.instance("send now refuses when nothing is queued, or only notices the model never sees", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Nothing queued" })
    expect(sendNowReason(yield* prompt.sendNow(chat.id).pipe(Effect.exit))).toBe("empty")

    yield* llm.text("done")
    yield* prompt.prompt(queuedPrompt(chat.id, MessageID.ascending(), "answered"))
    expect(sendNowReason(yield* prompt.sendNow(chat.id).pipe(Effect.exit))).toBe("empty")

    yield* prompt.prompt({
      ...queuedPrompt(chat.id, MessageID.ascending(), "for the reader only"),
      parts: [{ type: "text", text: "for the reader only", ignored: true }],
      noReply: true,
    })
    const exit = yield* prompt.sendNow(chat.id).pipe(Effect.exit)
    expect(sendNowReason(exit)).toBe("empty")
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(SessionPrompt.SendNowRefusedError)
    expect(yield* llm.calls).toBe(1)
  }),
)

// A session with one answered prompt and a note after it. `at` acts within the step of `sendNow` that publishes the event,
// the first time only unless `each` is set.
const withNote = Effect.fnUntraced(function* (at?: {
  readonly each?: boolean
  readonly event: (event: { type: string; data: unknown }, noteID: MessageID) => boolean
  readonly act: (sessionID: SessionID, noteID: MessageID) => Effect.Effect<void>
}) {
  const { llm } = yield* useServerConfig(providerCfg)
  const events = yield* EventV2Bridge.Service
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const { id: sessionID } = yield* sessions.create({ title: "Notes" })
  yield* llm.text("first answer")
  yield* prompt.prompt(queuedPrompt(sessionID, MessageID.ascending(), "first"))
  const noteID = MessageID.ascending()
  yield* prompt.prompt({ ...queuedPrompt(sessionID, noteID, "the note"), noReply: true })
  let acted = 0
  if (at) {
    const unsubscribe = yield* events.listen((event) =>
      Effect.suspend(() => {
        if ((acted > 0 && !at.each) || !at.event(event, noteID)) return Effect.void
        acted++
        return at.act(sessionID, noteID)
      }),
    )
    yield* Effect.addFinalizer(() => unsubscribe)
  }
  const note = MessageV2.get({ sessionID, messageID: noteID }).pipe(Effect.map(({ info }) => info))
  return { llm, prompt, sessions, sessionID, noteID, note, acted: () => acted > 0 }
})

const replyTo = Effect.fnUntraced(function* (sessionID: SessionID, parentID: MessageID) {
  const sessions = yield* Session.Service
  return yield* sessions.createMessage({
    id: MessageID.ascending(), sessionID, role: "assistant", parentID, finish: "stop",
    mode: "build", agent: "build", modelID: ref.modelID, providerID: ref.providerID, cost: 0,
    path: { cwd: "/", root: "/" }, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: Date.now(), completed: Date.now() },
  })
})

const recorded = (event: { type: string }) => event.type === "session.updated"

it.instance("a note asked for as the session is paused stays a note, and the answer says why", () =>
  Effect.gen(function* () {
    const pauses = yield* SessionPause.Service
    const run = yield* withNote({
      event: recorded,
      act: (sessionID) => pauses.write(sessionID, { at: Date.now(), mode: "soft", state: "paused", source: { kind: "api" } }),
    })
    expect(sendNowReason(yield* run.prompt.sendNow(run.sessionID, run.noteID).pipe(Effect.exit))).toBe("paused")
    expect(run.acted()).toBe(true)
    expect(yield* run.note).toHaveProperty("noReply", true)
    expect(yield* run.llm.calls).toBe(1)
  }),
)

it.instance("a note asked for as another turn reads it stays as it is", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const run = yield* withNote({
      event: recorded,
      act: (sessionID, noteID) => replyTo(sessionID, noteID).pipe(Effect.provideService(Session.Service, sessions), Effect.orDie),
    })
    expect(sendNowReason(yield* run.prompt.sendNow(run.sessionID, run.noteID).pipe(Effect.exit))).toBe("empty")
    expect(run.acted()).toBe(true)
    expect(yield* run.note).toHaveProperty("noReply", true)
    expect(yield* run.llm.calls).toBe(1)
  }),
)

it.instance("a note asked for as the summary that took it is finished stays as it is", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    let summary: SessionV1.Assistant | undefined
    const run = yield* withNote({
      event: (event) => summary !== undefined && recorded(event),
      act: () => sessions.updateMessage({ ...summary!, finish: "stop" }).pipe(Effect.asVoid),
    })
    summary = { ...(yield* replyTo(run.sessionID, run.noteID)), summary: true, finish: undefined }
    yield* sessions.updateMessage(summary)
    expect(sendNowReason(yield* run.prompt.sendNow(run.sessionID, run.noteID).pipe(Effect.exit))).toBe("empty")
    expect(run.acted()).toBe(true)
    expect(yield* run.note).toHaveProperty("noReply", true)
  }),
)

const laterNote = (sessions: Session.Interface, sessionID: SessionID) =>
  sessions.updateMessage({
    id: MessageID.ascending(), sessionID, role: "user", agent: "build", model: ref, noReply: true, time: { created: Date.now() + 1 },
  }).pipe(Effect.asVoid)

it.instance("a note asked for as the session gets another one is answered", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const run = yield* withNote({ event: recorded, act: (sessionID) => laterNote(sessions, sessionID) })
    yield* run.llm.text("answer to the notes")
    expect(yield* run.prompt.sendNow(run.sessionID, run.noteID)).toEqual([run.noteID])
    expect(run.acted()).toBe(true)
    yield* run.llm.wait(2)
    expect(yield* run.note).toHaveProperty("noReply", false)
  }),
)

it.instance("a note asked for while the session does not stop changing stays a note, and the answer is to try again", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const run = yield* withNote({ each: true, event: recorded, act: (sessionID) => laterNote(sessions, sessionID) })
    expect(sendNowReason(yield* run.prompt.sendNow(run.sessionID, run.noteID).pipe(Effect.exit))).toBe("busy")
    expect(yield* run.note).toHaveProperty("noReply", true)
    expect(yield* run.llm.calls).toBe(1)
  }),
)

unix("a note asked for while a shell command has the session is answered after it, and is unread until then", () =>
  Effect.gen(function* () {
    const { directory } = yield* TestInstance
    const run = yield* withNote()
    const read = MessageV2.filterCompactedEffect(run.sessionID).pipe(
      Effect.map((history) => MessageV2.isRead(history, run.noteID)),
    )
    const gate = path.join(directory, "gate")
    const shell = yield* run.prompt
      .shell({ sessionID: run.sessionID, agent: "build", command: `until [ -e '${gate}' ]; do sleep 0.05; done` })
      .pipe(Effect.forkChild)
    yield* pollWithTimeout(
      run.sessions.messages({ sessionID: run.sessionID }).pipe(
        Effect.map((msgs) => (msgs.at(-1)?.parts.some((part) => part.type === "tool") ? true : undefined)),
      ),
      "the shell command never began",
    )
    expect(yield* read).toBe(false)
    yield* run.llm.text("answer to the note")
    expect(yield* run.prompt.sendNow(run.sessionID, run.noteID)).toEqual([run.noteID])
    expect(yield* run.llm.calls).toBe(1)
    expect(yield* read).toBe(false)
    yield* Effect.promise(() => Bun.write(gate, ""))
    yield* Fiber.join(shell)
    yield* run.llm.wait(2)
    expect(JSON.stringify((yield* run.llm.inputs)[1])).toContain("the note")
    yield* pollWithTimeout(read.pipe(Effect.map((done) => done || undefined)), "the note stayed unread")
  }),
  30_000,
)

unix("a note before a shell command a person ran can be sent now, and the command alone cannot", () =>
  Effect.gen(function* () {
    const run = yield* withNote()
    const shell = run.prompt.shell({ sessionID: run.sessionID, agent: "build", command: "echo from-the-shell" })
    yield* shell
    yield* run.llm.text("answer to the note")
    expect(yield* run.prompt.sendNow(run.sessionID)).toEqual([run.noteID])
    yield* run.llm.wait(2)
    const asked = JSON.stringify((yield* run.llm.inputs)[1])
    expect(asked).toContain("the note")
    expect(asked).toContain("from-the-shell")
    const answer = yield* pollWithTimeout(
      run.sessions.messages({ sessionID: run.sessionID }).pipe(
        Effect.map((msgs) => msgs.find((msg) => msg.parts.some((part) => part.type === "text" && part.text === "answer to the note"))),
      ),
      "the note was not answered",
    )
    expect(answer.info.role).toBe("assistant")

    const status = yield* SessionStatus.Service
    yield* pollWithTimeout(
      status.get(run.sessionID).pipe(Effect.map(({ type }) => (type === "idle" ? true : undefined))),
      "the turn never ended",
    )
    yield* shell
    expect(sendNowReason(yield* run.prompt.sendNow(run.sessionID).pipe(Effect.exit))).toBe("empty")
    expect(yield* run.llm.calls).toBe(2)
  }),
  30_000,
)

it.instance("queued notes sent now as another turn reads them get no second turn", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const events = yield* EventV2Bridge.Service
    const run = yield* withNote({
      event: recorded,
      act: (sessionID, noteID) => replyTo(sessionID, noteID).pipe(Effect.provideService(Session.Service, sessions), Effect.orDie),
    })
    yield* run.llm.text("unexpected second turn")
    const idle = yield* Deferred.make<void>()
    const unsubscribe = yield* events.listen((event) =>
      event.type === "session.idle" ? Deferred.succeed(idle, undefined).pipe(Effect.asVoid) : Effect.void)
    yield* Effect.addFinalizer(() => unsubscribe)
    expect(yield* run.prompt.sendNow(run.sessionID)).toEqual([run.noteID])
    expect(run.acted()).toBe(true)
    yield* awaitWithTimeout(Deferred.await(idle), "the run never ended")
    expect(yield* run.llm.calls).toBe(1)
  }),
)

it.instance("a turn that answers the note before its own run begins leaves no second turn, also with a later note waiting", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const status = yield* SessionStatus.Service
    const run = yield* withNote({
      event: (event, noteID) =>
        event.type === "message.updated" && (event.data as { info: { id: string } }).info.id === noteID,
      act: (sessionID, noteID) =>
        Effect.gen(function* () {
          yield* replyTo(sessionID, noteID)
          yield* sessions.updateMessage({
            id: MessageID.ascending(), sessionID, role: "user", agent: "build", model: ref, noReply: true, time: { created: Date.now() + 1 },
          })
        }).pipe(Effect.provideService(Session.Service, sessions), Effect.orDie),
    })
    yield* run.llm.text("unexpected second turn")
    const idles: unknown[] = []
    const events = yield* EventV2Bridge.Service
    const unsubscribe = yield* events.listen((event) =>
      Effect.sync(() => { if (event.type === "session.idle") idles.push(event.data) }))
    yield* Effect.addFinalizer(() => unsubscribe)
    yield* run.prompt.sendNow(run.sessionID, run.noteID)
    expect(run.acted()).toBe(true)
    yield* pollWithTimeout(Effect.sync(() => (idles.length > 0 ? true : undefined)), "the run never ended")
    expect((yield* status.get(run.sessionID)).type).toBe("idle")
    expect(yield* run.llm.calls).toBe(1)
  }),
)

it.instance("a note asked for while a summary that then fails is written is answered", () =>
  Effect.gen(function* () {
    const compaction = yield* SessionCompaction.Service
    const run = yield* withNote()
    const gate = yield* Deferred.make<void>()
    yield* run.llm.push(reply().wait(deferredAsPromise(gate)).streamError("the summary broke"))
    yield* run.llm.text("answer to the note")
    yield* compaction.create({ sessionID: run.sessionID, agent: "build", model: ref, auto: false })
    const compact = yield* run.prompt.loop({ sessionID: run.sessionID }).pipe(Effect.forkChild)
    yield* run.llm.wait(2)
    expect(yield* run.prompt.sendNow(run.sessionID, run.noteID)).toEqual([run.noteID])
    yield* Deferred.succeed(gate, void 0)
    yield* Fiber.await(compact)
    yield* pollWithTimeout(
      run.sessions.messages({ sessionID: run.sessionID }).pipe(
        Effect.map((msgs) =>
          msgs.some((msg) => msg.parts.some((part) => part.type === "text" && part.text === "answer to the note")) ? true : undefined),
      ),
      "the note was never answered",
    )
  }),
  30_000,
)

it.instance("send now refuses while a turn is running, which reads the notes itself", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const gate = yield* Deferred.make<void>()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Busy" })
    yield* llm.hold("first answer", deferredAsPromise(gate))

    const first = yield* prompt.prompt(queuedPrompt(chat.id, MessageID.ascending(), "first")).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* waitForBusy(chat.id)
    yield* prompt.prompt({ ...queuedPrompt(chat.id, MessageID.ascending(), "note while busy"), noReply: true })

    expect(sendNowReason(yield* prompt.sendNow(chat.id).pipe(Effect.exit))).toBe("busy")
    yield* Deferred.succeed(gate, void 0)
    yield* Fiber.join(first)
  }),
)

it.instance("assertNotBusy fails with BusyError when loop running", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const run = yield* SessionRunState.Service
    const sessions = yield* Session.Service
    yield* llm.hang

    const chat = yield* sessions.create({})
    yield* user(chat.id, "hi")

    const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* waitForBusy(chat.id)

    const exit = yield* run.assertNotBusy(chat.id).pipe(Effect.exit)
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      expect(Cause.squash(exit.cause)).toBeInstanceOf(Session.BusyError)
      expect(Cause.squash(exit.cause)).toMatchObject({ _tag: "SessionBusyError", sessionID: chat.id })
    }

    yield* prompt.cancel(chat.id)
    yield* Fiber.await(fiber)
  }),
)

noLLMServer.instance("assertNotBusy succeeds when idle", () =>
  Effect.gen(function* () {
    const run = yield* SessionRunState.Service
    const sessions = yield* Session.Service

    const chat = yield* sessions.create({})
    const exit = yield* run.assertNotBusy(chat.id).pipe(Effect.exit)
    expect(Exit.isSuccess(exit)).toBe(true)
  }),
)

// Shell semantics

it.instance("shell rejects with BusyError when loop running", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    yield* llm.hang
    yield* user(chat.id, "hi")

    const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* waitForBusy(chat.id)

    const exit = yield* prompt.shell({ sessionID: chat.id, agent: "build", command: "echo hi" }).pipe(Effect.exit)
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      expect(Cause.squash(exit.cause)).toBeInstanceOf(Session.BusyError)
      expect(Cause.squash(exit.cause)).toMatchObject({ _tag: "SessionBusyError", sessionID: chat.id })
    }

    yield* prompt.cancel(chat.id)
    yield* Fiber.await(fiber)
  }),
)

unixNoLLMServer(
  "shell captures stdout and stderr in completed tool output",
  () =>
    Effect.gen(function* () {
      const { prompt, run, chat } = yield* boot()
      const result = yield* prompt.shell({
        sessionID: chat.id,
        agent: "build",
        command: "printf out && printf err >&2",
      })

      expect(result.info.role).toBe("assistant")
      const tool = completedTool(result.parts)
      if (!tool) return

      expect(tool.state.output).toContain("out")
      expect(tool.state.output).toContain("err")
      expect(tool.state.metadata.output).toContain("out")
      expect(tool.state.metadata.output).toContain("err")
      yield* run.assertNotBusy(chat.id)
    }),
  { config: cfg },
)

unixNoLLMServer(
  "shell passes the tool call's session, message and call ids and the shell source to shell.env",
  () =>
    Effect.gen(function* () {
      const { prompt, chat } = yield* boot()
      const result = yield* prompt.shell({
        sessionID: chat.id,
        agent: "build",
        command: 'printf "%s|%s" "$HOOK_IDS" "$HOOK_SOURCE"',
      })

      const tool = completedTool(result.parts)
      if (!tool) return
      expect(tool.state.output).toBe([chat.id, result.info.id, tool.callID, "shell"].join("|"))
      expect(tool.messageID).toBe(result.info.id)
    }),
  {
    config: {
      ...cfg,
      plugin: [pathToFileURL(path.join(import.meta.dir, "..", "fixture", "shell-env-plugin.ts")).href],
    },
  },
)

unixNoLLMServer(
  "shell completes a fast command on the preferred shell",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const { prompt, run, chat } = yield* boot()
      const result = yield* prompt.shell({
        sessionID: chat.id,
        agent: "build",
        command: "pwd",
      })

      expect(result.info.role).toBe("assistant")
      const tool = completedTool(result.parts)
      if (!tool) return

      expect(tool.state.input.command).toBe("pwd")
      expect(tool.state.output).toContain(dir)
      expect(tool.state.metadata.output).toContain(dir)
      yield* run.assertNotBusy(chat.id)
    }),
  { config: cfg },
)

unixNoLLMServer(
  "shell uses configured shell over env shell",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        if (!(yield* hasBash)) return

        const { prompt, chat } = yield* boot()
        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "[[ 1 -eq 1 ]] && printf configured",
        })

        const tool = completedTool(result.parts)
        if (!tool) return
        expect(tool.state.output).toContain("configured")
      }),
    ),
  { config: { ...cfg, shell: "bash" } },
  30_000,
)

unixNoLLMServer(
  "shell commands can change directory after startup",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        const { directory: dir } = yield* TestInstance
        const { prompt, run, chat } = yield* boot()
        const parent = path.dirname(dir)
        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "cd .. && pwd",
        })

        expect(result.info.role).toBe("assistant")
        const tool = completedTool(result.parts)
        if (!tool) return

        expect(tool.state.output).toContain(parent)
        expect(tool.state.metadata.output).toContain(parent)
        yield* run.assertNotBusy(chat.id)
      }),
    ),
  { config: cfg },
)

unixNoLLMServer(
  "shell lists files from the project directory",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const { prompt, run, chat } = yield* boot()
      yield* writeText(path.join(dir, "README.md"), "# e2e\n")

      const result = yield* prompt.shell({
        sessionID: chat.id,
        agent: "build",
        command: "command ls",
      })

      expect(result.info.role).toBe("assistant")
      const tool = completedTool(result.parts)
      if (!tool) return

      expect(tool.state.input.command).toBe("command ls")
      expect(tool.state.output).toContain("README.md")
      expect(tool.state.metadata.output).toContain("README.md")
      yield* run.assertNotBusy(chat.id)
    }),
  { config: cfg },
)

unixNoLLMServer(
  "shell captures stderr from a failing command",
  () =>
    Effect.gen(function* () {
      const { prompt, run, chat } = yield* boot()
      const result = yield* prompt.shell({
        sessionID: chat.id,
        agent: "build",
        command: "command -v __nonexistent_cmd_e2e__ || echo 'not found' >&2; exit 1",
      })

      expect(result.info.role).toBe("assistant")
      const tool = completedTool(result.parts)
      if (!tool) return

      expect(tool.state.output).toContain("not found")
      expect(tool.state.metadata.output).toContain("not found")
      yield* run.assertNotBusy(chat.id)
    }),
  { config: cfg },
)

unixNoLLMServer(
  "shell updates running metadata before process exit",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        const { prompt, chat } = yield* boot()

        const fiber = yield* prompt
          .shell({ sessionID: chat.id, agent: "build", command: "printf first && sleep 0.2 && printf second" })
          .pipe(Effect.forkChild)

        yield* pollWithTimeout(
          Effect.gen(function* () {
            const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
            const taskMsg = msgs.find((item) => item.info.role === "assistant")
            const tool = taskMsg ? toolPart(taskMsg.parts) : undefined
            if (tool?.state.status === "running" && tool.state.metadata?.output.includes("first")) return true
          }),
          "timed out waiting for running shell metadata",
        )

        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
      }),
    ),
  { config: cfg },
  30_000,
)

it.instance(
  "loop waits while shell runs and starts after shell exits",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.text("after-shell")

      const sh = yield* prompt
        .shell({ sessionID: chat.id, agent: "build", command: "sleep 0.2" })
        .pipe(Effect.forkChild)
      yield* waitForBusy(chat.id)

      const loop = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* Effect.sleep(50)

      expect(yield* llm.calls).toBe(0)

      yield* Fiber.await(sh)
      const exit = yield* Fiber.await(loop)

      expect(Exit.isSuccess(exit)).toBe(true)
      if (Exit.isSuccess(exit)) {
        expect(exit.value.info.role).toBe("assistant")
        expect(exit.value.parts.some((part) => part.type === "text" && part.text === "after-shell")).toBe(true)
      }
      expect(yield* llm.calls).toBe(1)
    }),
  { git: true },
  10_000,
)

it.instance(
  "shell completion resumes queued loop callers",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.text("done")

      const sh = yield* prompt
        .shell({ sessionID: chat.id, agent: "build", command: "sleep 0.2" })
        .pipe(Effect.forkChild)
      yield* waitForBusy(chat.id)

      const a = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      const b = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* Effect.sleep(50)

      expect(yield* llm.calls).toBe(0)

      yield* Fiber.await(sh)
      const [ea, eb] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])

      expect(Exit.isSuccess(ea)).toBe(true)
      expect(Exit.isSuccess(eb)).toBe(true)
      if (Exit.isSuccess(ea) && Exit.isSuccess(eb)) {
        expect(ea.value.info.id).toBe(eb.value.info.id)
        expect(ea.value.info.role).toBe("assistant")
      }
      expect(yield* llm.calls).toBe(1)
    }),
  { git: true },
  10_000,
)

unix(
  "command ! expansion uses configured shell over env shell",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        if (!(yield* hasBash)) return
        const { llm } = yield* useServerConfig((url) => ({
          ...providerCfg(url),
          shell: "bash",
          command: {
            probe: {
              template: "Probe: !`[[ 1 -eq 1 ]] && printf configured`",
            },
          },
        }))

        const { prompt, chat } = yield* boot()
        yield* llm.text("done")

        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "probe",
          arguments: "",
        })

        expect(result.info.role).toBe("assistant")
        const inputs = yield* llm.inputs
        expect(JSON.stringify(inputs.at(-1)?.messages)).toContain("configured")
      }),
    ),
  30_000,
)

unixNoLLMServer(
  "cancel interrupts shell and resolves cleanly",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        const { directory: dir } = yield* TestInstance
        const afs = yield* FSUtil.Service
        const ready = path.join(dir, ".shell-ready")

        const sh = yield* prompt
          .shell({ sessionID: chat.id, agent: "build", command: ": > '.shell-ready'; sleep 30" })
          .pipe(Effect.forkChild)
        yield* pollWithTimeout(
          afs.existsSafe(ready).pipe(Effect.map((exists) => (exists ? (true as const) : undefined))),
          "shell never created readiness marker",
        )

        yield* prompt.cancel(chat.id)

        const status = yield* SessionStatus.Service
        expect((yield* status.get(chat.id)).type).toBe("idle")
        const busy = yield* run.assertNotBusy(chat.id).pipe(Effect.exit)
        expect(Exit.isSuccess(busy)).toBe(true)

        const exit = yield* Fiber.await(sh)
        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) {
          expect(exit.value.info.role).toBe("assistant")
          const tool = completedTool(exit.value.parts)
          if (tool) {
            expect(tool.state.output).toContain("User aborted the command")
          }
        }
      }),
    ),
  { git: true, config: cfg },
  30_000,
)

unixNoLLMServer(
  "cancel persists aborted shell result when shell ignores TERM",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        const { prompt, chat } = yield* boot()
        const { directory: dir } = yield* TestInstance
        const afs = yield* FSUtil.Service
        const ready = path.join(dir, ".trap-ready")

        const sh = yield* prompt
          .shell({
            sessionID: chat.id,
            agent: "build",
            // Touch marker AFTER trap installs so the test waits for the actual
            // ignore-TERM state before cancelling; otherwise SIGTERM can arrive
            // before `trap` runs and the escalation path is never exercised.
            command: `trap '' TERM; touch "${ready}"; sleep 30`,
          })
          .pipe(Effect.forkChild)

        yield* Effect.gen(function* () {
          while (!(yield* afs.existsSafe(ready))) {
            yield* Effect.sleep(Duration.millis(10))
          }
        }).pipe(Effect.timeout(Duration.seconds(5)))

        yield* prompt.cancel(chat.id)

        const exit = yield* Fiber.await(sh)
        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) {
          expect(exit.value.info.role).toBe("assistant")
          const tool = completedTool(exit.value.parts)
          if (tool) {
            expect(tool.state.output).toContain("User aborted the command")
          }
        }
      }),
    ),
  { git: true, config: cfg },
  30_000,
)

function cancelDrainedBash(mixed: boolean) {
  return () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), shell: "/bin/sh" }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const chat = yield* sessions.create({
        title: "Interrupted bash truncation",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "run bash" }],
      })

      // Ignore TERM before producing the sentinel, then close both pipes without exiting.
      const command = `trap '' TERM; i=0; while [ "$i" -lt 4000 ]; do printf "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx %05d\\n" "$i"; i=$((i + 1)); done; printf truncation-ready; exec 1>&- 2>&-; exec sleep 30`
      const response = reply().tool("bash", { command, timeout: 30_000, workdir: path.resolve(dir) })
      const terminal: { readonly callID: string; readonly status: "completed" | "error"; readonly error?: string }[] = []
      const readStarted = yield* Deferred.make<void>()
      if (mixed) {
        const registry = yield* ToolRegistry.Service
        const { read } = yield* registry.named()
        const release = yield* Deferred.make<void>()
        const execute = read.execute
        read.execute = () =>
          Deferred.succeed(readStarted, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(Effect.interrupt),
          )
        yield* Effect.addFinalizer(() =>
          Deferred.succeed(release, undefined).pipe(Effect.andThen(Effect.sync(() => void (read.execute = execute)))),
        )
        const events = yield* EventV2Bridge.Service
        const off = yield* events.listen((event) =>
          Effect.sync(() => {
            if (event.type !== SessionV1.Event.PartUpdated.type) return
            const { part } = Schema.decodeUnknownSync(SessionV1.Event.PartUpdated.data)(event.data)
            if (part.sessionID !== chat.id || part.type !== "tool") return
            if (part.state.status === "completed" || part.state.status === "error") {
              terminal.push({
                callID: part.callID,
                status: part.state.status,
                ...(part.state.status === "error" && { error: part.state.error }),
              })
            }
          }),
        )
        yield* Effect.addFinalizer(() => off)
        response.tool("read", { filePath: path.join(dir, "unresolved.txt") })
      }
      yield* llm.push(response)

      const reader = yield* Deferred.make<{
        fiber: Fiber.Fiber<unknown, unknown>
        child: ChildProcessSpawner.ChildProcessHandle
      }>()
      const spawn = spawner.spawn
      const observeReader = spyOn(spawner, "spawn").mockImplementation((input) => {
        const child = spawn(input)
        if (input._tag !== "StandardCommand" || input.command !== command) return child
        return child.pipe(
          Effect.map((handle) => {
            const output = handle.all
            return Object.assign(handle, {
              all: Stream.unwrap(
                Effect.withFiber((fiber) => Deferred.succeed(reader, { fiber, child: handle }).pipe(Effect.as(output))),
              ),
            })
          }),
        )
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => observeReader.mockRestore()))

      const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      const pendingReader = yield* awaitWithTimeout(Deferred.await(reader), "Bash output reader never started", "10 seconds")
      yield* awaitWithTimeout(Fiber.join(pendingReader.fiber), "Bash output reader never drained")
      if (mixed) yield* awaitWithTimeout(Deferred.await(readStarted), "Unrelated read never started")
      const ready = yield* pollWithTimeout(
        sessions.messages({ sessionID: chat.id }).pipe(
          Effect.map((messages) => {
            const assistant = messages.findLast((item) => item.info.role === "assistant")
            const parts = assistant?.parts.filter((part) => part.type === "tool")
            const bash = parts?.find((part) => part.tool === "bash")
            if (bash?.state.status !== "running") return
            const output: unknown = bash.state.metadata?.output
            if (typeof output !== "string" || !output.includes("truncation-ready")) return
            const other = parts?.find((part) => part.tool === "read" && part.state.status === "running")
            if (mixed && !other) return
            return { bash, other }
          }),
        ),
        "timed out waiting for truncated shell output",
      )
      yield* prompt.cancel(chat.id)

      const exit = yield* Fiber.await(run)
      const childRunning = yield* pendingReader.child.isRunning
      if (childRunning) yield* pendingReader.child.kill({ killSignal: "SIGKILL" })
      expect(Exit.isSuccess(exit)).toBe(true)
      if (Exit.isFailure(exit)) return

      const tool = completedTool(exit.value.parts)
      if (!tool) throw new Error("cancel did not retain the completed Bash result")
      expect(tool.tool).toBe("bash")
      expect(tool.callID).toBe(ready.bash.callID)
      expect(childRunning).toBe(false)

      expect(tool.state.metadata.truncated).toBe(true)
      const outputPath: unknown = tool.state.metadata.outputPath
      expect(typeof outputPath).toBe("string")
      if (typeof outputPath !== "string") throw new Error("cancel did not retain the Bash output path")
      expect(tool.state.output).toMatch(/\.\.\.output truncated\.\.\./)
      expect(tool.state.output).toMatch(/Full output saved to:\s+\S+/)
      expect(tool.state.output).toContain("User aborted the command")
      expect(tool.state.output).not.toContain("Tool execution aborted")
      const full = yield* Effect.promise(() => Bun.file(outputPath).text())
      expect(full).toContain(" 00000\n")
      expect(full).toEndWith(" 03999\ntruncation-ready")
      if (mixed) {
        if (!ready.other) throw new Error("Unrelated read was not present before cancellation")
        expect(terminal).toEqual([
          { callID: ready.other.callID, status: "error", error: MessageV2.INTERRUPTED_CALL },
          { callID: ready.bash.callID, status: "completed" },
        ])
      }
    })
}

unix(
  "cancel finalizes interrupted bash tool output through normal truncation",
  cancelDrainedBash(false),
  { git: true },
  30_000,
)

unix("cancel stores the unrelated abort before the foreground Bash result", cancelDrainedBash(true), 30_000)

for (const scenario of ["post-hook gap", "early abort", "retry ID reuse", "late result", "retry without reuse", "normal reused result"] as const) {
  unix(`cancel preserves the exact foreground result across ${scenario}`, () =>
    Effect.gen(function* () {
      yield* useServerConfig((url) => ({ ...providerCfg(url), shell: "/bin/sh" }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const llm = yield* LLM.Service
      const plugin = yield* Plugin.Service
      const enteredHook = yield* Deferred.make<void>()
      const releaseHook = yield* Deferred.make<void>()
      const aborting = yield* Deferred.make<void>()
      const outputReady = yield* Deferred.make<void>()
      const first = defer<Exit.Exit<void, unknown>>()
      const callID = "same-provider-id"
      const normalRetry = scenario === "retry without reuse" || scenario === "normal reused result"
      const late = scenario === "late result"
      const retry = normalRetry || late || scenario === "retry ID reuse"
      const trigger = plugin.trigger
      const observeHook = spyOn(plugin, "trigger").mockImplementation((name, input, output) =>
        trigger(name, input, output).pipe(
          Effect.tap(() => Effect.gen(function* () {
            if (name !== "tool.execute.after" || typeof output !== "object" || output === null || !("output" in output))
              return
            if (typeof output.output !== "string") return
            const initial = output.output.includes("attempt-A")
            output.output = `${output.output}post-hook`
            if (initial && scenario !== "post-hook gap") {
              yield* Deferred.succeed(enteredHook, undefined)
              yield* Deferred.await(releaseHook)
            }
          })),
        ),
      )
      let attempts = 0
      const stream = spyOn(llm, "stream").mockImplementation(({ tools }) => {
        const execute = tools.bash?.execute
        if (!execute) throw new Error("Built-in Bash was not resolved")
        const attempt = ++attempts
        if (attempt === 3 && scenario === "normal reused result") {
          return Stream.make(
            LLMEvent.textStart({ id: "final" }),
            LLMEvent.textDelta({ id: "final", text: "Tool result received" }),
            LLMEvent.textEnd({ id: "final" }),
            LLMEvent.stepFinish({ index: 0, reason: "stop" }),
          )
        }
        if (attempt > 2) throw new Error(`Unexpected additional model dispatch: ${attempt}`)
        const ctrl = new AbortController()
        const args = { command: `printf attempt-${attempt === 1 ? "A" : "B"}` }
        const invoke = () => Promise.resolve(execute(args, { toolCallId: callID, messages: [], abortSignal: ctrl.signal }))
        const finish = Effect.gen(function* () {
          const stale = yield* Effect.promise(() => first.promise)
          yield* stale
          return LLMEvent.stepFinish({ index: 0, reason: "stop" })
        })
        const run = Effect.gen(function* () {
          if (retry && attempt === 1) {
            void invoke().then(() => first.resolve(Exit.void), (error) => first.resolve(Exit.fail(error)))
            yield* Deferred.await(enteredHook)
            return yield* Effect.fail(new APICallError({
              message: "provider overloaded",
              url: "http://localhost/test",
              requestBodyValues: {},
              statusCode: 503,
              isRetryable: true,
              responseHeaders: { "retry-after-ms": "0" },
            }))
          }
          yield* Effect.promise(invoke)
          if (late) yield* Deferred.succeed(releaseHook, undefined)
          if (late || scenario === "retry ID reuse") {
            const stale = yield* Effect.promise(() => first.promise)
            yield* stale
          }
          yield* Deferred.succeed(outputReady, undefined)
          return yield* Effect.never
        })
        const input = LLMEvent.toolInputStart({ id: callID, name: "BASH" })
        const call = LLMEvent.toolCall({
          id: callID,
          name: "bash",
          input: args,
          providerMetadata: { fixture: { attempt } },
        })
        const retryResponse: Stream.Stream<LLMEvent> =
          scenario === "normal reused result"
            ? Stream.concat(
                Stream.make(input, call),
                Stream.fromEffect(
                  Effect.promise(invoke).pipe(
                    Effect.map((value) => LLMEvent.toolResult({ id: callID, name: "bash", result: { type: "json", value } })),
                  ),
                ),
              )
            : Stream.make(
                LLMEvent.textStart({ id: "retry" }),
                LLMEvent.textDelta({ id: "retry", text: "text-only retry" }),
                LLMEvent.textEnd({ id: "retry" }),
              )
        const stream: Stream.Stream<LLMEvent, unknown> =
          normalRetry && attempt === 2
            ? Stream.concat(retryResponse, Stream.fromEffect(finish))
            : Stream.concat(Stream.make(...(normalRetry ? [input, call] : [input])), Stream.fromEffect(run))
        return stream.pipe(Stream.ensuring(Effect.sync(() => ctrl.abort()).pipe(
          Effect.andThen(Deferred.succeed(aborting, undefined)),
          // The broken step waits for the result of its own call before the next one starts.
          Effect.andThen(retry && !late ? Deferred.succeed(releaseHook, undefined) : Effect.void),
        )))
      })
      yield* Effect.addFinalizer(() => Deferred.succeed(releaseHook, undefined).pipe(Effect.andThen(Effect.sync(() => {
        stream.mockRestore()
        observeHook.mockRestore()
      }))))
      yield* user(chat.id, "run bash")
      const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      if (scenario === "early abort") {
        yield* awaitWithTimeout(Deferred.await(enteredHook), "Bash never reached the after hook", "10 seconds")
        const cancel = yield* prompt.cancel(chat.id).pipe(Effect.forkChild)
        yield* awaitWithTimeout(Deferred.await(aborting), "Provider stream did not abort")
        yield* Deferred.succeed(releaseHook, undefined)
        yield* Fiber.join(cancel)
      } else if (!normalRetry) {
        yield* awaitWithTimeout(Deferred.await(outputReady), "Bash did not return before cancellation", "10 seconds")
        yield* prompt.cancel(chat.id)
      }
      yield* Fiber.join(run)
      const messages = yield* sessions.messages({ sessionID: chat.id })
      const [abandoned] = late ? messages.splice(messages.findIndex((message) => toolPart(message.parts)), 1) : []
      if (abandoned) expect(errorTool(abandoned.parts)?.state).toMatchObject({
        input: { command: "printf attempt-A" }, error: MessageV2.INTERRUPTED_CALL, metadata: { interrupted: true },
      })
      const steps = messages.flatMap((message) => toolPart(message.parts) ? [completedTool(message.parts)!] : [])
      const reused = scenario === "retry ID reuse" || scenario === "normal reused result"
      expect(steps).toHaveLength(reused ? 2 : 1)
      for (const [index, part] of steps.entries()) {
        const expected = late ? "B" : ["A", "B"][index]
        expect(part.state.output).toContain(`attempt-${expected}post-hook`)
        expect(part.tool).toBe("bash")
        expect(part.callID).toBe(callID)
        expect(part.state.input).toMatchObject({ command: `printf attempt-${expected}` })
        expect(part.state.metadata.engine).toMatchObject({ phase: "running" })
        if (normalRetry) expect(part.metadata).toEqual({ fixture: { attempt: index + 1 } })
      }
      expect(attempts).toBe(scenario === "normal reused result" ? 3 : retry ? 2 : 1)
    }), 30_000)
}

it.instance(
  "prompts that waited behind a shell are not sent again after the run that read them all failed",
  () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.error(400, { error: { message: "invalid request" } })
      yield* llm.text("sent again")

      let joined = () => false
      const make = Runner.make
      yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(Runner, "make").mockImplementation((scope, options) => {
          const runner = make(scope, options)
          joined = () => runner.state._tag === "ShellThenRun" && runner.state.run.again.length > 0
          return runner
        })),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )
      const marker = path.join(directory, "release")
      const sh = yield* prompt
        .shell({ sessionID, agent: "build", command: `while [ ! -f '${marker}' ]; do sleep 0.05; done` })
        .pipe(Effect.forkChild)
      yield* waitForBusy(sessionID)
      const sent = yield* Effect.forEach(["first", "second"], (words) =>
        prompt.prompt(typedInput(sessionID, words)).pipe(Effect.forkChild))
      yield* pollWithTimeout(Effect.sync(() => joined() || undefined), "no prompt joined the run of the other", "10 seconds")
      expect(yield* llm.calls).toBe(0)
      yield* writeText(marker, "")
      yield* Fiber.join(sh)
      yield* Effect.forEach(sent, (fiber) => Fiber.await(fiber))

      const [request] = yield* llm.inputs
      expect(JSON.stringify(request)).toContain("first")
      expect(JSON.stringify(request)).toContain("second")
      expect(yield* llm.calls).toBe(1)
    }),
  { git: true },
  30_000,
)

unixNoLLMServer(
  "cancel interrupts loop queued behind shell",
  () =>
    Effect.gen(function* () {
      const { prompt, chat } = yield* boot()

      const sh = yield* prompt.shell({ sessionID: chat.id, agent: "build", command: "sleep 30" }).pipe(Effect.forkChild)
      yield* waitForBusy(chat.id)

      const loop = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* Effect.sleep(50)

      yield* prompt.cancel(chat.id)

      const exit = yield* Fiber.await(loop)
      expect(Exit.isSuccess(exit)).toBe(true)
      if (Exit.isSuccess(exit)) {
        const tool = completedTool(exit.value.parts)
        expect(tool?.state.output).toContain("User aborted the command")
      }

      yield* Fiber.await(sh)
    }),
  { git: true, config: cfg },
  30_000,
)

unixNoLLMServer(
  "shell rejects when another shell is already running",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        const { prompt, chat } = yield* boot()

        const a = yield* prompt
          .shell({ sessionID: chat.id, agent: "build", command: "sleep 30" })
          .pipe(Effect.forkChild)
        yield* waitForBusy(chat.id)

        const exit = yield* prompt.shell({ sessionID: chat.id, agent: "build", command: "echo hi" }).pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          expect(Cause.squash(exit.cause)).toBeInstanceOf(Session.BusyError)
        }

        yield* prompt.cancel(chat.id)
        yield* Fiber.await(a)
      }),
    ),
  { git: true, config: cfg },
  30_000,
)

// Abort signal propagation tests for inline tool execution

function hangUntilAborted(tool: { execute: (...args: any[]) => any }) {
  return Effect.gen(function* () {
    const ready = yield* Deferred.make<void>()
    const aborted = yield* Deferred.make<void>()
    const original = tool.execute
    tool.execute = (_args: any, ctx: any) => {
      ctx.abort.addEventListener("abort", () => succeedVoid(aborted), { once: true })
      if (ctx.abort.aborted) succeedVoid(aborted)
      succeedVoid(ready)
      return Effect.callback<never>(() => Effect.sync(() => succeedVoid(aborted)))
    }
    const restore = Effect.addFinalizer(() => Effect.sync(() => void (tool.execute = original)))
    return { ready, aborted, restore }
  })
}

noLLMServer.instance(
  "interrupt propagates abort signal to read tool via file part (text/plain)",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const registry = yield* ToolRegistry.Service
      const { read } = yield* registry.named()
      const { ready, restore } = yield* hangUntilAborted(read)
      yield* restore

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Abort Test" })

      const testFile = path.join(dir, "test.txt")
      yield* writeText(testFile, "hello world")

      const fiber = yield* prompt
        .prompt({
          sessionID: chat.id,
          agent: "build",
          parts: [
            { type: "text", text: "read this" },
            { type: "file", url: `file://${testFile}`, filename: "test.txt", mime: "text/plain" },
          ],
        })
        .pipe(Effect.forkChild)

      yield* awaitWithTimeout(Deferred.await(ready), "timed out waiting for read tool to start", "10 seconds")
      yield* prompt.cancel(chat.id)
      yield* Fiber.interrupt(fiber)
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
    }),
  { config: cfg },
  30_000,
)

noLLMServer.instance(
  "a mentioned image keeps the label it was mentioned by",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Mention" })
      const shot = path.join(dir, "shot.png")
      const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
      yield* Effect.promise(() => Bun.write(shot, Buffer.from(png, "base64")))
      const source = { type: "file" as const, path: "shot.png", text: { start: 8, end: 17, value: "@shot.png" } }
      // The composer mentions every file as text; the server finds out that this one is a picture.
      const message = yield* prompt.prompt({
        sessionID: chat.id, agent: "build", noReply: true,
        parts: [
          { type: "text", text: "look at @shot.png" },
          { type: "file", mime: "text/plain", filename: "shot.png", url: pathToFileURL(shot).href, source },
        ],
      })
      const files = message.parts.filter((part) => part.type === "file")
      expect(files).toMatchObject([{ mime: "image/png", filename: "shot.png", source }])
    }),
  { config: cfg },
  30_000,
)

noLLMServer.instance(
  "interrupt propagates abort signal to read tool via file part (directory)",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const registry = yield* ToolRegistry.Service
      const { read } = yield* registry.named()
      const { ready, restore } = yield* hangUntilAborted(read)
      yield* restore

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Abort Test" })

      const fiber = yield* prompt
        .prompt({
          sessionID: chat.id,
          agent: "build",
          parts: [
            { type: "text", text: "read this" },
            { type: "file", url: `file://${dir}`, filename: "dir", mime: "application/x-directory" },
          ],
        })
        .pipe(Effect.forkChild)

      yield* awaitWithTimeout(Deferred.await(ready), "timed out waiting for read tool to start", "10 seconds")
      yield* prompt.cancel(chat.id)
      yield* Fiber.interrupt(fiber)
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
    }),
  { config: cfg },
  30_000,
)

// Missing file handling

noLLMServer.instance(
  "does not fail the prompt when a file part is missing",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})

      const missing = path.join(dir, "does-not-exist.ts")
      const msg = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [
          { type: "text", text: "please review @does-not-exist.ts" },
          {
            type: "file",
            mime: "text/plain",
            url: `file://${missing}`,
            filename: "does-not-exist.ts",
          },
        ],
      })

      if (msg.info.role !== "user") throw new Error("expected user message")
      const hasFailure = msg.parts.some(
        (part) => part.type === "text" && part.synthetic && part.text.includes("Read tool failed to read"),
      )
      expect(hasFailure).toBe(true)

      yield* sessions.remove(session.id)
    }),
  { config: cfg },
)

noLLMServer.instance(
  "keeps stored part order stable when file resolution is async",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})

      const missing = path.join(dir, "still-missing.ts")
      const msg = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [
          {
            type: "file",
            mime: "text/plain",
            url: `file://${missing}`,
            filename: "still-missing.ts",
          },
          { type: "text", text: "after-file" },
        ],
      })

      if (msg.info.role !== "user") throw new Error("expected user message")

      const stored = yield* MessageV2.get({
        sessionID: session.id,
        messageID: msg.info.id,
      })
      const text = stored.parts.filter((part) => part.type === "text").map((part) => part.text)

      expect(text[0]?.startsWith("Called the Read tool with the following input:")).toBe(true)
      expect(text[1]?.includes("Read tool failed to read")).toBe(true)
      expect(text[2]).toBe("after-file")

      yield* sessions.remove(session.id)
    }),
  { config: cfg },
)

// Special characters in filenames

noLLMServer.instance(
  "handles filenames with # character",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      yield* writeText(path.join(dir, "file#name.txt"), "special content\n")

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const parts = yield* prompt.resolvePromptParts("Read @file#name.txt")
      const fileParts = parts.filter((part) => part.type === "file")

      expect(fileParts.length).toBe(1)
      expect(fileParts[0].filename).toBe("file#name.txt")
      expect(fileParts[0].url).toContain("%23")

      const decodedPath = fileURLToPath(fileParts[0].url)
      expect(decodedPath).toBe(path.join(dir, "file#name.txt"))

      const message = yield* prompt.prompt({
        sessionID: session.id,
        parts,
        noReply: true,
      })
      const stored = yield* MessageV2.get({ sessionID: session.id, messageID: message.info.id })
      const textParts = stored.parts.filter((part) => part.type === "text")
      const hasContent = textParts.some((part) => part.text.includes("special content"))
      expect(hasContent).toBe(true)

      yield* sessions.remove(session.id)
    }),
  { git: true, config: cfg },
)

// Regression: empty assistant turn loop

it.instance("does not loop empty assistant turns for a simple reply", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({ title: "Prompt regression" })

    yield* llm.text("packages/opencode/src/session/processor.ts")

    const result = yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      parts: [{ type: "text", text: "Where is SessionProcessor?" }],
    })

    expect(result.info.role).toBe("assistant")
    expect(result.parts.some((part) => part.type === "text" && part.text.includes("processor.ts"))).toBe(true)

    const msgs = yield* sessions.messages({ sessionID: session.id })
    expect(msgs.filter((msg) => msg.info.role === "assistant")).toHaveLength(1)
    expect(yield* llm.calls).toBe(1)
  }),
)

it.instance("records aborted errors when prompt is cancelled mid-stream", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({ title: "Prompt cancel regression" })

    yield* llm.hang

    const fiber = yield* prompt
      .prompt({
        sessionID: session.id,
        agent: "build",
        parts: [{ type: "text", text: "Cancel me" }],
      })
      .pipe(Effect.forkChild)

    yield* llm.wait(1)
    yield* waitForBusy(session.id)
    yield* prompt.cancel(session.id)

    const exit = yield* Fiber.await(fiber)
    expect(Exit.isSuccess(exit)).toBe(true)
    if (Exit.isSuccess(exit)) {
      expect(exit.value.info.role).toBe("assistant")
      if (exit.value.info.role === "assistant") {
        expect(exit.value.info.error?.name).toBe("MessageAbortedError")
      }
    }

    const msgs = yield* sessions.messages({ sessionID: session.id })
    const last = msgs.findLast((msg) => msg.info.role === "assistant")
    expect(last?.info.role).toBe("assistant")
    if (last?.info.role === "assistant") {
      expect(last.info.error?.name).toBe("MessageAbortedError")
    }
  }),
)

// Agent variant

noLLMServer.instance(
  "applies agent variant only when using agent model",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})

      const other = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        model: { providerID: ProviderV2.ID.make("opencode"), modelID: ModelV2.ID.make("kimi-k2.5-free") },
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })
      if (other.info.role !== "user") throw new Error("expected user message")
      expect(other.info.model.variant).toBeUndefined()

      const match = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello again" }],
      })
      if (match.info.role !== "user") throw new Error("expected user message")
      expect(match.info.model).toEqual({
        providerID: ProviderV2.ID.make("test"),
        modelID: ModelV2.ID.make("test-model"),
        variant: "xhigh",
      })
      expect(match.info.model.variant).toBe("xhigh")

      const override = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        variant: "high",
        parts: [{ type: "text", text: "hello third" }],
      })
      if (override.info.role !== "user") throw new Error("expected user message")
      expect(override.info.model.variant).toBe("high")

      const modelDefault = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        variant: "default",
        parts: [{ type: "text", text: "hello fourth" }],
      })
      if (modelDefault.info.role !== "user") throw new Error("expected user message")
      expect(modelDefault.info.model.variant).toBe("default")

      yield* sessions.remove(session.id)
    }),
  {
    config: {
      ...cfg,
      provider: {
        ...cfg.provider,
        test: {
          ...cfg.provider.test,
          models: {
            "test-model": {
              ...cfg.provider.test.models["test-model"],
              variants: { xhigh: {}, high: {} },
            },
          },
        },
      },
      agent: {
        build: {
          model: "test/test-model",
          variant: "xhigh",
        },
      },
    },
  },
)

noLLMServer.instance(
  "a command's own agent keeps its variant when the sender runs at the model's default",
  () =>
    Effect.gen(function* () {
      const { prompt, chat } = yield* boot()
      const ran = (command: string, variant: string) =>
        prompt
          .command({ sessionID: chat.id, command, arguments: "", agent: "build", model: "test/test-model", variant })
          .pipe(Effect.map(({ info }) => (info.role === "user" ? [info.agent, info.model.variant] : undefined)))
      expect(yield* ran("planned", "default")).toEqual(["plan", "high"])
      expect(yield* ran("planned", "xhigh")).toEqual(["plan", "xhigh"])
      expect(yield* ran("plain", "default")).toEqual(["build", "default"])
    }),
  {
    config: {
      ...cfg,
      provider: {
        ...cfg.provider,
        test: {
          ...cfg.provider.test,
          models: { "test-model": { ...cfg.provider.test.models["test-model"], variants: { xhigh: {}, high: {} } } },
        },
      },
      agent: {
        build: { model: "test/test-model", variant: "xhigh" },
        plan: { model: "test/test-model", variant: "high" },
      },
      command: {
        planned: { template: "Plan it", agent: "plan", native: true },
        plain: { template: "Do it", native: true },
      },
    },
  },
)

noLLMServer.instance(
  "persists the final user profile after message hooks override it",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})

      const message = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        model: { providerID: ProviderV2.ID.make("opencode"), modelID: ModelV2.ID.make("kimi-k2.5-free") },
        variant: "low",
        noReply: true,
        parts: [{ type: "text", text: "input" }],
      })

      if (message.info.role !== "user") throw new Error("expected user message")
      expect(message.info.agent).toBe("plan")
      expect(message.info.model).toEqual({ ...ref, variant: "high" })
      const stored = yield* sessions.get(session.id)
      expect(stored.agent).toBe("plan")
      expect(stored.model).toEqual({ providerID: ref.providerID, id: ref.modelID, variant: "high" })
    }),
  {
    config: {
      ...cfg,
      plugin: [pathToFileURL(path.join(import.meta.dir, "..", "fixture", "message-profile-plugin.ts")).href],
    },
  },
)

noLLMServer.instance(
  "marks a prompt as choosing its profile from its own fields, never from what a message hook redeems",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const send = (modelID: string, text: string) =>
        prompt.prompt({ sessionID: session.id, agent: "build", noReply: true, parts: [{ type: "text", text }],
          model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make(modelID) } })
      const marks = [
        yield* send("test-model", "the first prompt"),
        // A plain delivery stamped with the session's own model, whose ticket the hook redeems into another.
        yield* send("test-model", "[ticket] plain"),
        // A delivery that names another model than the session's and also carries a ticket.
        yield* send("other-model", "[ticket] named"),
      ].map(({ info }) => (info.role === "user" && "profileChosen" in info ? info.profileChosen : "absent"))
      expect(marks).toEqual(["absent", "absent", true])
      const stored = yield* sessions.messages({ sessionID: session.id })
      expect(stored.map(({ info }) => info.role === "user" && info.model.modelID))
        .toEqual(["test-model", "ticket-model", "ticket-model"].map((id) => ModelV2.ID.make(id)))
    }),
  {
    config: {
      ...cfg,
      provider: {
        test: {
          ...cfg.provider.test,
          models: {
            "test-model": cfg.provider.test.models["test-model"],
            "other-model": { ...cfg.provider.test.models["test-model"], id: "other-model", name: "Other Model" },
            "ticket-model": { ...cfg.provider.test.models["test-model"], id: "ticket-model", name: "Ticket Model" },
          },
        },
      },
      plugin: [pathToFileURL(path.join(import.meta.dir, "..", "fixture", "ticket-profile-plugin.ts")).href],
    },
  },
)

// Agent / command resolution errors

noLLMServer.instance(
  "unknown agent throws typed error",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const exit = yield* prompt
        .prompt({
          sessionID: session.id,
          agent: "nonexistent-agent-xyz",
          noReply: true,
          parts: [{ type: "text", text: "hello" }],
        })
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const err = Cause.squash(exit.cause)
        expect(err).not.toBeInstanceOf(TypeError)
        expect(NamedError.Unknown.isInstance(err)).toBe(true)
        if (NamedError.Unknown.isInstance(err)) {
          expect(err.data.message).toContain('Agent not found: "nonexistent-agent-xyz"')
        }
      }
    }),
  30_000,
)

noLLMServer.instance(
  "unknown agent error includes available agent names",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const exit = yield* prompt
        .prompt({
          sessionID: session.id,
          agent: "nonexistent-agent-xyz",
          noReply: true,
          parts: [{ type: "text", text: "hello" }],
        })
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const err = Cause.squash(exit.cause)
        expect(NamedError.Unknown.isInstance(err)).toBe(true)
        if (NamedError.Unknown.isInstance(err)) {
          expect(err.data.message).toContain("build")
        }
      }
    }),
  30_000,
)

noLLMServer.instance(
  "unknown command throws typed error with available names",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const exit = yield* prompt
        .command({
          sessionID: session.id,
          command: "nonexistent-command-xyz",
          arguments: "",
        })
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const err = Cause.squash(exit.cause)
        expect(err).not.toBeInstanceOf(TypeError)
        expect(NamedError.Unknown.isInstance(err)).toBe(true)
        if (NamedError.Unknown.isInstance(err)) {
          expect(err.data.message).toContain('Command not found: "nonexistent-command-xyz"')
          expect(err.data.message).toContain("init")
        }
      }
    }),
  30_000,
)

const runOneTool = Effect.fn("test.runOneTool")(function* (
  config: (url: string) => Partial<ConfigV1.Info>,
  tool: string,
  input: Record<string, unknown>,
) {
  const { llm } = yield* useServerConfig(config)
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const chat = yield* sessions.create({
    title: "Tool time limit",
    permission: [{ permission: "*", pattern: "*", action: "allow" }],
  })
  yield* prompt.prompt({ sessionID: chat.id, agent: "build", noReply: true, parts: [{ type: "text", text: "go" }] })
  yield* llm.tool(tool, input)
  yield* llm.text("after the tool")
  const result = yield* prompt.loop({ sessionID: chat.id })
  const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
  return { llm, result, part: toolPart(msgs.flatMap((msg) => msg.parts)) }
})

for (const probe of [
  { name: "looks up the pick inside an opted-in task", tool: "task", optIn: true, lookup: true },
  { name: "leaves an opted-in task dormant until asked", tool: "task", optIn: true, lookup: false },
  { name: "does not expose the resolver to an old task", tool: "task", optIn: false, lookup: true },
  { name: "does not advertise a shadowed opted-in task", tool: "task", optIn: false, lookup: true, shadow: true },
  { name: "exposes the resolver to every tool that opts in, and offers picks for the task tool only", tool: "other", optIn: true, lookup: true },
  { name: "does not advertise a task that lists no rows", tool: "task", optIn: true, lookup: true, noRows: true },
  { name: "does not advertise a task with no loaded source of picks", tool: "task", optIn: true, lookup: true, noSource: true },
  { name: "tells the task why the pick could not be read", tool: "task", optIn: true, lookup: true, fails: true },
]) {
  it.instance(`subtask model picks: ${probe.name}`, () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const file = path.join(directory, "subtask-picks.mjs")
      const pick = { model: "test/category-model", variant: "high" }
      const target = probe.tool === "task" ? { kind: "category", name: "quick" } : { kind: "agent", name: "explore" }
      const row = { ...target, model: "test/test-model", variant: null }
      const shadowed = path.join(directory, "shadowed-task.mjs")
      if (probe.shadow) {
        yield* writeText(shadowed, `export default async () => ({
          tool: { task: { description: "Shadowed task", args: {}, taskModelDefault: 2, taskModelRows: async () => ({ rows: [] }), execute: async () => "shadowed" } },
        })`)
      }
      yield* writeText(file, `
        export default async ({ directory, taskModelDefaults }) => {
          const duringInit = await taskModelDefaults?.supported(directory)
          const requests = []
          return {
            ${probe.noSource ? "" : `"experimental.task.modelPick.resolve": async (input, output) => {
              requests.push(input)
              ${probe.fails ? 'throw new Error("database is locked")' : ""}
              output.pick = ${JSON.stringify(pick)}
            },`}
            tool: {
              ${JSON.stringify(probe.tool)}: {
                description: "Subtask pick probe",
                args: {},
                ${probe.optIn ? "taskModelDefault: 2," : ""}
                ${probe.noRows ? "" : `taskModelRows: async ({ sessionID }) => ({ rows: [${JSON.stringify(row)}], notApplied: "asked for " + sessionID }),`}
                async execute(_args, context) {
                  const resolver = context.taskModelDefault
                  const pick = ${probe.lookup}
                    ? await resolver?.resolve(${JSON.stringify(target)}).catch((error) => error instanceof Error && error.message)
                    : undefined
                  return JSON.stringify({
                    version: resolver?.version ?? null,
                    pick: pick ?? null,
                    requests,
                    supportVersion: taskModelDefaults?.version,
                    duringInit,
                    supported: await taskModelDefaults?.supported(directory),
                    otherDirectory: await taskModelDefaults?.supported(directory + "/.."),
                    rows: (await taskModelDefaults?.rows({ directory, sessionID: context.sessionID })) ?? null,
                    otherRows: (await taskModelDefaults?.rows({ directory: directory + "/..", sessionID: context.sessionID })) ?? null,
                  })
                },
              },
            },
          }
        }
      `)
      const { part } = yield* runOneTool(
        (url) => ({
          ...providerCfg(url),
          snapshot: false,
          plugin: [...(probe.shadow ? [pathToFileURL(shadowed).href] : []), pathToFileURL(file).href],
        }),
        probe.tool,
        {},
      )
      if (part?.state.status !== "completed") throw new Error(`Subtask pick probe did not complete: ${JSON.stringify(part)}`)
      const supported = probe.tool === "task" && probe.optIn && !probe.noSource && !probe.noRows
      const called = probe.optIn && !probe.noSource && probe.lookup
      expect(JSON.parse(part.state.output)).toEqual({
        version: probe.optIn ? 2 : null,
        supportVersion: 2,
        duringInit: false,
        supported,
        otherDirectory: false,
        rows: supported ? { rows: [row], notApplied: `asked for ${part.sessionID}` } : null,
        otherRows: null,
        pick: probe.fails ? "database is locked" : called ? pick : null,
        requests: called ? [{
          version: 2,
          sessionID: part.sessionID,
          messageID: part.messageID,
          callID: part.callID,
          agent: "build",
          target,
        }] : [],
      })
    }),
  )
}

it.instance(
  "a plugin tool that never finishes is ended at its declared limit and the turn continues",
  () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      yield* writeText(
        path.join(directory, ".opencode", "tool", "hang.ts"),
        [
          "export default {",
          "  description: 'never finishes',",
          "  args: {},",
          "  timeout: 300,",
          "  execute: () => new Promise(() => {}),",
          "}",
          "",
        ].join("\n"),
      )
      const { llm, result, part } = yield* runOneTool(providerCfg, "hang", {})

      expect(part?.state.status).toBe("error")
      if (part?.state.status === "error")
        expect(part.state.error).toBe(LIMIT_ERROR)
      expect(yield* llm.calls).toBe(2)
      expect(JSON.stringify((yield* llm.inputs)[1])).toContain("tool call exceeded its 300ms limit (tool default)")
      expect(result.parts.some((item) => item.type === "text" && item.text === "after the tool")).toBe(true)
      // The limit ended the call, so the owner must not stay busy on the promise the tool never settles.
      yield* pollWithTimeout(
        Effect.sync(() => (OwnerQuiescence.status().active === 0 ? true : undefined)),
        "the hung tool kept its owner admission after its limit ended the call",
      )
    }),
  30_000,
)

// The model calls `hang`, a command or another tool, which ends at its limit or by itself, and stops in the middle of its next
// call without closing the stream. `beside` runs too, but nothing of that call ever arrives.
const stalledStep = Effect.fn("test.stalledStep")(function* (input: {
  /** What the stream still brings of the ended call. The late result comes once its end is stored. */
  delivers: "nothing" | "its end" | "a late result"
  noHalf?: boolean
  inputEnds?: boolean
  dispatch?: "hosted" | "unknown"
  /** The command goes on in the background at its timeout. */
  moves?: boolean
  /** The call is announced only after its end and after these events, or never. */
  announcedAfter?: LLMEvent[] | "never"
  overdue?: { tool: string; args: Record<string, unknown> }
  beside?: { tool: string; args: Record<string, unknown>; first?: boolean }
  permission?: PermissionV1.Ruleset
  /** The provider runs a call of its own meanwhile, until this is there. */
  hosted?: Effect.Effect<unknown>
  /** Runs right before a call's end is written. */
  beforeEnd?: (callID: string, tools: Parameters<LLM.Interface["stream"]>[0]["tools"]) => void
  writing?: (callID: string, clock: TestClock.TestClock) => Effect.Effect<void>
}) {
  const { directory } = yield* TestInstance
  const overdue = input.overdue ?? { tool: "hang", args: {} }
  yield* writeText(
    path.join(directory, ".opencode", "tool", "hang.ts"),
    "export default { description: 'never finishes', args: {}, timeout: 300, execute: () => new Promise(() => {}) }\n",
  )
  yield* writeText(
    path.join(directory, ".opencode", "tool", "gated.ts"),
    "export default { description: 'waits for the test', args: {}, execute: () => globalThis.gatedToolResult }\n",
  )
  yield* useServerConfig((url) => ({
    ...providerCfg(url),
    shell: "/bin/sh",
    bash_background: { on_timeout: input.moves ? "background" : "kill" },
    ...(overdue.tool === "read" && { tool_timeout: { read: 300 } }),
  }))
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const llm = yield* LLM.Service
  const chat = yield* sessions.create({
    title: "Pinned",
    permission: [{ permission: "*", pattern: "*", action: "allow" }, ...(input.permission ?? [])],
  })
  const requests: ModelMessage[][] = []
  const executed: string[] = []
  const over = yield* Deferred.make<void>()
  const besideOver = yield* Deferred.make<void>()
  const stored = yield* Deferred.make<void>()
  const taken = yield* Deferred.make<void>()
  let offered: Parameters<LLM.Interface["stream"]>[0]["tools"] = {}
  let cutAt = 0
  const stream = spyOn(llm, "stream").mockImplementation(({ tools, messages, onDispatch }) => {
    if (input.dispatch !== "unknown") onDispatch?.(input.dispatch === "hosted")
    if (!requests.length) offered = tools
    requests.push(structuredClone(messages))
    if (requests.length > 1)
      return Stream.make(
        LLMEvent.textStart({ id: "final" }),
        LLMEvent.textDelta({ id: "final", text: "went on" }),
        LLMEvent.textEnd({ id: "final" }),
        LLMEvent.stepFinish({ index: 0, reason: "stop" }),
      )
    const ctrl = new AbortController()
    const run = ({ tool, args }: { tool: string; args: Record<string, unknown> }, toolCallId: string) => {
      executed.push(toolCallId)
      const work = Promise.resolve(tools[tool].execute!(args, { toolCallId, messages: [], abortSignal: ctrl.signal }))
      if (toolCallId === "beside") void work.finally(() => Deferred.doneUnsafe(besideOver, Effect.void))
      return work
    }
    const ended = Effect.promise((): Promise<LLMEvent[]> => {
      if (input.beside?.first) void run(input.beside, "beside")
      const work = run(overdue, "ended")
      if (input.beside && !input.beside.first) void run(input.beside, "beside")
      return work.then(
        (value) =>
          input.delivers === "its end"
            ? [LLMEvent.toolResult({ id: "ended", name: overdue.tool, result: { type: "json", value } })]
            : [],
        (error: Error) =>
          input.delivers === "its end" ? [LLMEvent.toolError({ id: "ended", name: overdue.tool, message: error.message })] : [],
      ).finally(() => Deferred.doneUnsafe(over, Effect.void))
    }).pipe(Stream.fromEffect, Stream.flatMap(Stream.fromIterable))
    const announcement = [
      LLMEvent.toolInputStart({ id: "ended", name: overdue.tool }),
      LLMEvent.toolCall({ id: "ended", name: overdue.tool, input: overdue.args, providerMetadata: { fixture: { signature: "seen" } } }),
    ]
    const half = input.noHalf ? [] : [
      LLMEvent.toolInputStart({ id: "half", name: "hang" }),
      LLMEvent.toolInputDelta({ id: "half", name: "hang", text: '{"command":' }),
      ...(input.inputEnds ? [LLMEvent.toolInputEnd({ id: "half", name: "hang" })] : []),
    ]
    const late = Stream.fromIterable([
      ...(input.delivers === "a late result"
        ? [LLMEvent.toolResult({ id: "ended", name: overdue.tool, result: { type: "text", value: "late result" } })]
        : []),
      ...(Array.isArray(input.announcedAfter) ? [...input.announcedAfter, ...announcement, ...half] : []),
    ])
    const hosted = { id: "hosted", name: "hosted_search", providerExecuted: true }
    return Stream.fromIterable([
      ...(input.announcedAfter ? [] : announcement),
      ...(input.hosted ? [LLMEvent.toolCall({ ...hosted, input: {} })] : []),
      ...(Array.isArray(input.announcedAfter) ? [] : half),
    ]).pipe(
      Stream.concat(ended),
      Stream.concat(Stream.fromEffectDrain(Deferred.await(stored))),
      Stream.concat(late),
      // Pulled only once the engine is done with what came before.
      Stream.concat(Stream.fromEffectDrain(Deferred.succeed(taken, undefined))),
      Stream.concat(
        input.hosted
          ? Stream.fromEffect(Effect.as(input.hosted, LLMEvent.toolResult({ ...hosted, result: { type: "text", value: "found" } })))
          : Stream.empty,
      ),
      Stream.concat(Stream.never),
      Stream.ensuring(
        Effect.sync(() => {
          cutAt = clock.currentTimeMillisUnsafe()
          ctrl.abort()
        }),
      ),
    )
  })
  yield* Effect.addFinalizer(() => Effect.sync(() => stream.mockRestore()))
  // Every end written for a call. Writing the same one again only adds what the provider said of the call.
  const settled: string[] = []
  const ends = new Map<string, string>()
  const updatePart = sessions.updatePart
  const written = spyOn(sessions, "updatePart").mockImplementation((part) => {
    const end = part.type === "tool" && ["error", "completed"].includes(part.state.status) && JSON.stringify(part.state)
    if (part.type === "tool" && end && ends.get(part.callID) !== end) {
      ends.set(part.callID, end)
      settled.push(`${part.callID} ${part.state.status}`)
      input.beforeEnd?.(part.callID, offered)
      if (input.writing) return Effect.andThen(input.writing(part.callID, clock), updatePart(part))
    }
    return updatePart(part)
  })
  yield* Effect.addFinalizer(() => Effect.sync(() => written.mockRestore()))

  const clock = yield* TestClock.make()
  yield* clock.setTime(Date.now())
  yield* user(chat.id, "go")
  const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.provideService(Clock.Clock, clock), Effect.forkScoped)
  const messages = sessions.messages({ sessionID: chat.id })
  const call = (id: string) =>
    Effect.map(messages, (all) =>
      all.flatMap((message) => message.parts).find((part): part is SessionV1.ToolPart => part.type === "tool" && part.callID === id))
  const passing = clock.adjust("1 second").pipe(Effect.forever)
  // A command's limit follows this clock, a tool's does not. The command itself takes real time to start.
  if (overdue.tool === "bash") {
    yield* pollWithTimeout(
      call("ended").pipe(Effect.map((part) => (part?.state.status === "running" && part.state.metadata?.output ? true : undefined))),
      "the command printed nothing",
      "20 seconds",
    )
    yield* clock.adjust("2 seconds")
  }
  if (input.announcedAfter) {
    yield* awaitWithTimeout(Deferred.await(over), "the call never passed its limit", "20 seconds")
    // Long enough for the watch to look again and again.
    yield* clock.adjust("1 minute")
    expect(settled).toEqual([])
  } else if (input.delivers === "nothing" && overdue.tool === "gated") {
    // It ends in time, so its end is stored only with the step's.
    yield* awaitWithTimeout(Deferred.await(over), "the call never ended", "20 seconds")
  } else
    yield* pollWithTimeout(
      call("ended").pipe(Effect.map((part) => (part && !["pending", "running"].includes(part.state.status) ? true : undefined))),
      "the end of the call that passed its limit was never stored",
      "20 seconds",
    )
  yield* Deferred.succeed(stored, undefined)
  const takenUp = awaitWithTimeout(Deferred.await(taken), "the stream's late events were never taken up", "10 seconds")
  if (!input.announcedAfter) yield* takenUp
  const finished = awaitWithTimeout(Effect.raceFirst(Fiber.join(run), passing), "the turn never went on", "30 seconds")
  const besideEnded = awaitWithTimeout(Deferred.await(besideOver), "the call beside it never ended", "10 seconds")
  const givenUpAfter = Effect.suspend(() => {
    const now = clock.currentTimeMillisUnsafe()
    return Effect.map(finished, () => cutAt - now)
  })
  return { clock, call, messages, finished, givenUpAfter, takenUp, besideEnded, requests, executed, settled }
})

// A read that hangs in the open. Such a tool has no part of its own before it is announced, as one that may write has.
const hungRead = Effect.gen(function* () {
  const file = path.join((yield* TestInstance).directory, "hang.fifo")
  expect(Bun.spawnSync(["mkfifo", file]).exitCode).toBe(0)
  // The blocked open holds a filesystem worker thread; opening the write end releases it.
  yield* Effect.addFinalizer(() =>
    Effect.try({
      try: () => closeSync(openSync(file, constants.O_WRONLY | constants.O_NONBLOCK)),
      catch: (cause) => cause,
    }).pipe(Effect.ignore))
  return { tool: "read", args: { filePath: file } }
})

const LIMIT_ERROR =
  "tool call exceeded its 300ms limit (tool default). It may already have taken effect: check before repeating it."
/** What a request tells the model of each call, in its order: the texts of all its results. */
const pairs = (request: ModelMessage[]) => {
  const parts = request.flatMap((message) => (typeof message.content === "string" ? [] : [...message.content]))
  const results = parts.flatMap((part) =>
    part.type === "tool-result" ? [{ id: part.toolCallId, text: "value" in part.output ? String(part.output.value) : "" }] : [])
  const calls = parts.flatMap((part) => (part.type === "tool-call" ? [part.toolCallId] : []))
  expect(results.map(({ id }) => id).toSorted()).toEqual(calls.toSorted())
  return calls.map((id) => [id, ...results.filter((result) => result.id === id).map(({ text }) => text)])
}

// The model calls one tool, and the stream then stands still until somebody stops the turn. The end of the stream aborts the
// call: `obeys` ends of that before anything is stored, and `ignores` not before the turn is over, or by itself while the step
// closes: after the ends of all calls were taken up, and before the step stops waiting for this one. A call whose tool ends
// after the abort stores its result itself, so that one is not aborted: it had looked for that just before the Stop.
const stoppedStep = Effect.fn("test.stoppedStep")(function* (input: {
  call: { tool: string; args: Record<string, unknown> }
  announced: boolean
  ends: "before" | "after" | "while it closes"
  /** Runs instead of waiting for the tool to start, and returns what has to go on once the call is stored. */
  held?: Effect.Effect<Effect.Effect<unknown>, unknown, SessionPrompt.Service>
}) {
  const { directory } = yield* TestInstance
  const over = Promise.withResolvers<void>()
  const started = yield* Deferred.make<void>()
  Object.assign(globalThis, { toolStarted: () => Deferred.doneUnsafe(started, Effect.void), toolOver: over.promise })
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    over.resolve()
    Reflect.deleteProperty(globalThis, "toolStarted")
    Reflect.deleteProperty(globalThis, "toolOver")
  }))
  yield* writeText(
    path.join(directory, ".opencode", "tool", "obeys.ts"),
    `export default { description: "stops when told", args: {}, execute: (_, { abort }) => new Promise((_, reject) => {
      abort.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))
      globalThis.toolStarted()
    }) }\n`,
  )
  yield* writeText(
    path.join(directory, ".opencode", "tool", "ignores.ts"),
    `export default { description: "goes on", args: {}, execute: async () => {
      globalThis.toolStarted()
      await globalThis.toolOver
      return "too late"
    } }\n`,
  )
  yield* useServerConfig(providerCfg)
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const llm = yield* LLM.Service
  const chat = yield* sessions.create({ title: "Pinned", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
  const requests: ModelMessage[][] = []
  const taken = yield* Deferred.make<void>()
  let ended = false
  let closing = false
  let work: Promise<unknown> | undefined
  const stream = spyOn(llm, "stream").mockImplementation(({ tools, messages }) => {
    requests.push(structuredClone(messages))
    if (requests.length > 1)
      return Stream.make(
        LLMEvent.textStart({ id: "final" }),
        LLMEvent.textDelta({ id: "final", text: "went on" }),
        LLMEvent.textEnd({ id: "final" }),
        LLMEvent.stepFinish({ index: 0, reason: "stop" }),
      )
    const ctrl = new AbortController()
    const { tool, args } = input.call
    return Stream.fromIterable([
      LLMEvent.toolInputStart({ id: "call", name: tool }),
      ...(input.announced ? [LLMEvent.toolCall({ id: "call", name: tool, input: args })] : []),
    ]).pipe(
      Stream.concat(Stream.fromEffectDrain(Effect.sync(() => {
        work = Promise.resolve(tools[tool].execute!(args, { toolCallId: "call", messages: [], abortSignal: ctrl.signal }))
          .finally(() => (ended = true))
        work.catch(() => {})
      }))),
      Stream.concat(Stream.fromEffectDrain(Deferred.succeed(taken, undefined))),
      Stream.concat(Stream.never),
      Stream.ensuring(Effect.promise(async () => {
        closing = input.ends === "while it closes"
        if (!closing) ctrl.abort()
        if (input.ends === "before") await work?.catch(() => {})
      })),
    )
  })
  yield* Effect.addFinalizer(() => Effect.sync(() => stream.mockRestore()))
  yield* user(chat.id, "go")
  const clock = yield* Clock.Clock
  const run = yield* prompt.loop({ sessionID: chat.id }).pipe(
    Effect.exit,
    Effect.provideService(Clock.Clock, {
      currentTimeMillis: clock.currentTimeMillis,
      currentTimeNanos: clock.currentTimeNanos,
      currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
      currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
      // The step's last wait for a call is over as soon as the tool has ended in it.
      sleep: (duration) => {
        if (!closing || Duration.toMillis(duration) !== 250) return clock.sleep(duration)
        closing = false
        return Effect.promise(async () => {
          over.resolve()
          await work
        })
      },
    }),
    Effect.forkScoped,
  )
  yield* awaitWithTimeout(Deferred.await(taken), "the step never got to the call", "10 seconds")
  const release = input.held
    ? yield* input.held
    : yield* awaitWithTimeout(Deferred.await(started), "the tool never started", "10 seconds").pipe(Effect.as(Effect.void))
  const cancel = yield* prompt.cancel(chat.id, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped)
  const state = yield* pollWithTimeout(
    sessions.messages({ sessionID: chat.id }).pipe(Effect.map((all) =>
      all.flatMap(({ parts }) => parts).flatMap((part) =>
        part.type === "tool" && part.callID === "call" && !["pending", "running"].includes(part.state.status) ? [part.state] : [])[0])),
    "the stopped call was never stored",
    "20 seconds",
  )
  expect(ended).toBe(input.ends !== "after")
  yield* release
  yield* awaitWithTimeout(Fiber.join(cancel), "the Stop never ended", "20 seconds")
  yield* awaitWithTimeout(Fiber.join(run), "the turn never ended", "20 seconds")
  yield* user(chat.id, "and now?")
  yield* awaitWithTimeout(prompt.loop({ sessionID: chat.id }), "the next turn never ended", "20 seconds")
  const inputs = requests[1].flatMap(({ content }) => (typeof content === "string" ? [] : [...content])).flatMap((part) =>
    part.type === "tool-call" ? [part.input] : [])
  return { state, inputs, pairs: pairs(requests[1]) }
})

for (const announced of [true, false]) for (const [tool, ends] of [["obeys", "before"], ["ignores", "after"]] as const)
  it.instance(`a Stop leaves the input and the mark of ${announced ? "a" : "an unannounced"} running call that ends ${ends} it is stored`, () =>
    Effect.gen(function* () {
      const args = { what: "matters" }
      const { state, inputs, pairs } = yield* stoppedStep({ call: { tool, args }, announced, ends })
      expect(state).toMatchObject({
        status: "error", input: args, error: MessageV2.INTERRUPTED_CALL, metadata: { interrupted: true },
      })
      expect(inputs).toEqual([args])
      expect(pairs).toEqual([["call", MessageV2.INTERRUPTED_CALL]])
    }),
    60_000,
  )

for (const announced of [true, false])
  it.instance(`${announced ? "a" : "an unannounced"} call whose result arrives while the step closes after a Stop keeps it`, () =>
    Effect.gen(function* () {
      const args = { what: "matters" }
      const { state, inputs, pairs } = yield* stoppedStep({ call: { tool: "ignores", args }, announced, ends: "while it closes" })
      expect(state).toMatchObject({ status: "completed", input: args, output: "too late" })
      expect(inputs).toEqual([args])
      expect(pairs).toEqual([["call", "too late"]])
    }),
    60_000,
  )

it.instance("a Stop keeps the input of an unannounced call that still waited for its snapshot, and says that it did not run", () =>
  Effect.gen(function* () {
    const args = { what: "matters" }
    const sessions = yield* Session.Service
    const captured = yield* Deferred.make<void>()
    const track = spyOn(yield* Snapshot.Service, "track").mockImplementation(() => Deferred.await(captured).pipe(Effect.as(undefined)))
    yield* Effect.addFinalizer(() => Deferred.succeed(captured, undefined).pipe(Effect.andThen(Effect.sync(() => track.mockRestore()))))
    const waiting = yield* Deferred.make<void>()
    const updatePart = sessions.updatePart
    const seen = spyOn(sessions, "updatePart").mockImplementation((part) =>
      updatePart(part).pipe(Effect.tap(() =>
        part.type === "tool" && part.state.status === "pending" && part.state.metadata?.engine?.phase === "waiting-for-snapshot"
          ? Deferred.succeed(waiting, undefined)
          : Effect.void)))
    yield* Effect.addFinalizer(() => Effect.sync(() => seen.mockRestore()))
    const { state } = yield* stoppedStep({
      call: { tool: "obeys", args },
      announced: false,
      ends: "before",
      held: awaitWithTimeout(Deferred.await(waiting), "the call never waited for its snapshot", "10 seconds").pipe(
        Effect.as(Deferred.succeed(captured, undefined))),
    })
    expect(state).toMatchObject({ status: "error", input: args, error: "Tool execution aborted", metadata: { interrupted: true } })
    expect(state.status === "error" && state.metadata?.incomplete).toBeUndefined()
  }),
  60_000,
)

// Another process takes SQLite's writer at the Stop and keeps it past the minute that the closing writes have together. It
// lets go when the turn asks for the writer a second time.
fileBacked.instance("a finished call keeps its result when the database is busy for longer than a Stop waits", () =>
  Effect.gen(function* () {
    const { directory } = yield* TestInstance
    yield* writeText(
      path.join(directory, ".opencode", "tool", "quick.ts"),
      "export default { description: 'answers at once', args: {}, execute: async () => 'quick result' }\n",
    )
    yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const llm = yield* LLM.Service
    const { db } = yield* Database.Service
    const paths = yield* db.all<{ name: string; file: string }>(sql`PRAGMA database_list`)
    const filename = paths.find((entry) => entry.name === "main")?.file
    if (!filename) throw new Error("expected a file-backed database")
    // Both connections share this thread, so waiting inside SQLite would never end.
    yield* db.run("PRAGMA busy_timeout = 0")
    const { Database: SqliteDatabase } = yield* Effect.promise(() => import("bun:sqlite"))
    using writer = new SqliteDatabase(filename, { create: false })
    const chat = yield* sessions.create({ title: "Pinned", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
    const ran = yield* Deferred.make<void>()
    const stream = spyOn(llm, "stream").mockImplementation(({ tools }) =>
      Stream.make(
        LLMEvent.toolInputStart({ id: "call", name: "quick" }),
        LLMEvent.toolCall({ id: "call", name: "quick", input: {} }),
      ).pipe(
        Stream.concat(Stream.fromEffectDrain(Effect.promise(() =>
          Promise.resolve(tools.quick.execute!({}, { toolCallId: "call", messages: [], abortSignal: AbortSignal.any([]) }))))),
        Stream.concat(Stream.fromEffectDrain(Deferred.succeed(ran, undefined))),
        Stream.concat(Stream.never),
      ))
    yield* Effect.addFinalizer(() => Effect.sync(() => stream.mockRestore()))
    const clock = yield* TestClock.make()
    yield* clock.setTime(Date.now())
    yield* user(chat.id, "go")
    const run = yield* prompt.loop({ sessionID: chat.id }).pipe(
      Effect.exit,
      Effect.provideService(Clock.Clock, clock),
      Effect.forkScoped,
    )
    yield* awaitWithTimeout(Deferred.await(ran), "the step never got to the end of the call", "10 seconds")

    // Whether the result was written in a transaction that was already open, which is the one that closes the step.
    const withTheStep: boolean[] = []
    const updatePart = sessions.updatePart
    const written = spyOn(sessions, "updatePart").mockImplementation((part) =>
      part.type === "tool" && part.state.status === "completed"
        ? Effect.andThen(
            Effect.map(Effect.serviceOption(db.$client.transactionService), (open) => void withTheStep.push(Option.isSome(open))),
            updatePart(part),
          )
        : updatePart(part))
    yield* Effect.addFinalizer(() => Effect.sync(() => written.mockRestore()))
    let waits = 0
    const unwatch = DatabaseTransaction.observeWait((context) => {
      if (Context.get(context, Clock.Clock) === clock && ++waits === 2) writer.run("COMMIT")
      return () => {}
    })
    yield* Effect.addFinalizer(() => Effect.sync(unwatch))
    const markCanceled = SessionAbort.markCanceled
    const marked = spyOn(SessionAbort, "markCanceled").mockImplementation((...args) => {
      if (!waits && !writer.inTransaction) writer.run("BEGIN IMMEDIATE")
      return markCanceled(...args)
    })
    yield* Effect.addFinalizer(() => Effect.sync(() => marked.mockRestore()))
    const cancel = yield* prompt.cancel(chat.id, { requester: "tui", endsTurn: true }).pipe(Effect.forkScoped)
    const passing = clock.adjust("1 second").pipe(Effect.forever)
    yield* awaitWithTimeout(Effect.raceFirst(Fiber.join(run), passing), "the turn never ended", "30 seconds")
    yield* awaitWithTimeout(Fiber.join(cancel), "the Stop never ended", "20 seconds")

    expect(waits).toBeGreaterThanOrEqual(2)
    expect(withTheStep).toEqual([true])
    const [, step] = yield* sessions.messages({ sessionID: chat.id })
    expect(step.info.role === "assistant" && step.info.time.completed).toBeGreaterThan(0)
    expect(step.parts.flatMap((part) => (part.type === "tool" ? [part.state] : []))).toMatchObject([
      { status: "completed", output: "quick result" },
    ])
  }),
  60_000,
)

for (const delivers of ["nothing", "its end", "a late result"] as const)
  it.instance(`the turn goes on after a call's limit when the stalled stream still brings ${delivers} of it`, () =>
    Effect.gen(function* () {
      const { finished, call, requests, executed, settled, messages } = yield* stalledStep({ delivers })
      const result = yield* finished
      expect(result.parts.some((part) => part.type === "text" && part.text === "went on")).toBe(true)
      expect(yield* call("ended")).toMatchObject({
        state: { status: "error", input: {}, error: LIMIT_ERROR },
        metadata: { fixture: { signature: "seen" } },
      })
      expect((yield* call("half"))?.state).toMatchObject({ status: "error", error: "Tool execution aborted", metadata: { incomplete: true } })
      expect(settled).toEqual(["ended error", "half error"])
      expect(executed).toEqual(["ended"])
      expect(requests).toHaveLength(2)
      // The half received call was never complete, so the model does not hear of it.
      expect(pairs(requests[1])).toEqual([["ended", LIMIT_ERROR]])
      const [, broken] = yield* messages
      expect(broken.info).toMatchObject({ role: "assistant", finish: "tool-calls" })
      expect(broken.info.role === "assistant" && broken.info.error).toBeUndefined()
      expect(broken.parts.find((part) => part.type === "retry")).toMatchObject({
        attempt: 1,
        error: { data: { message: expect.stringContaining("silent for 5m") } },
      })
    }),
    60_000,
  )

unix("the turn goes on after a command was stopped at its limit and the stream stalls", () =>
  Effect.gen(function* () {
    const { finished, call, requests, settled } = yield* stalledStep({
      delivers: "nothing",
      overdue: { tool: "bash", args: { command: "echo before; sleep 60", timeout: 1_000, description: "runs too long" } },
    })
    yield* finished
    const { state } = (yield* call("ended"))!
    expect(state).toMatchObject({ status: "completed", input: { timeout: 1_000 }, metadata: { timedOut: true } })
    expect(state.status === "completed" && state.output).toContain("before")
    expect(state.status === "completed" && state.output).toContain("terminated command after exceeding timeout 1000 ms")
    expect(settled).toEqual(["ended completed", "half error"])
    expect(pairs(requests[1])).toEqual([
      ["ended", state.status === "completed" ? state.output : ""],
    ])
  }),
  60_000,
)

it.instance("a stalled stream is kept while a call it never announced still runs, whose result then stays", () =>
  Effect.gen(function* () {
    const gate = Promise.withResolvers<string>()
    Object.assign(globalThis, { gatedToolResult: gate.promise })
    yield* Effect.addFinalizer(() => Effect.sync(() => Reflect.deleteProperty(globalThis, "gatedToolResult")))
    const { clock, givenUpAfter, besideEnded, call, requests, executed, settled } = yield* stalledStep({
      delivers: "nothing",
      noHalf: true,
      beside: { tool: "gated", args: {} },
    })
    expect(executed).toEqual(["ended", "beside"])
    yield* clock.adjust("20 minutes")
    expect(requests).toHaveLength(1)
    expect(settled).toEqual(["ended error"])
    gate.resolve("finished beside it")
    yield* besideEnded
    expect(yield* givenUpAfter).toBeGreaterThanOrEqual(300_000)
    expect((yield* call("beside"))?.state).toMatchObject({ status: "completed", output: "finished beside it" })
    expect(requests).toHaveLength(2)
    expect(pairs(requests[1])).toEqual([
      ["ended", LIMIT_ERROR],
      ["beside", "finished beside it"],
    ])
  }),
  60_000,
)

it.instance("calls the stream never announced come last, in the order they started, and none starts once it is given up", () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    const file = path.join((yield* TestInstance).directory, "asked.txt")
    yield* writeText(file, "read once allowed")
    let refused: unknown
    const { finished, requests, settled } = yield* stalledStep({
      delivers: "nothing",
      announcedAfter: "never",
      overdue: yield* hungRead,
      beside: { tool: "read", args: { filePath: file }, first: true },
      permission: [{ permission: "read", pattern: "*.txt", action: "ask" }],
      // While the results of the given up step are stored, the SDK gets to one more call.
      beforeEnd: (callID, tools) => {
        if (callID !== "beside") return
        try {
          void tools.read.execute!({ filePath: file }, { toolCallId: "too late", messages: [], abortSignal: AbortSignal.any([]) })
        } catch (error) {
          refused = error
        }
      },
    })
    const [asked] = yield* permission.list()
    yield* permission.reply({ requestID: asked.id, reply: "once" })
    yield* finished
    expect(settled).toEqual(["beside completed", "ended error", "half error"])
    expect(pairs(requests[1])).toEqual([
      ["beside", expect.stringContaining("read once allowed")],
      ["ended", expect.stringContaining("tool call exceeded its 300ms limit")],
    ])
    expect(refused).toMatchObject({ name: "AbortError" })
  }),
  60_000,
)

it.instance("a call that passes its limit before the stream announces it stands where the stream puts it", () =>
  Effect.gen(function* () {
    const { finished, takenUp, call, requests, settled, messages } = yield* stalledStep({
      delivers: "nothing",
      overdue: yield* hungRead,
      announcedAfter: [
        LLMEvent.reasoningStart({ id: "why" }),
        LLMEvent.reasoningDelta({ id: "why", text: "I have to read this" }),
        LLMEvent.reasoningEnd({ id: "why" }),
      ],
    })
    yield* takenUp
    expect(settled).toEqual(["ended error"])
    expect((yield* call("ended"))?.metadata).toEqual({ fixture: { signature: "seen" } })
    yield* finished
    const [, broken] = yield* messages
    expect(broken.parts.flatMap((part) => (part.type === "tool" ? [part.callID] : part.type === "reasoning" ? [part.text] : []))).toEqual([
      "I have to read this",
      "ended",
      "half",
    ])
    expect(pairs(requests[1])).toEqual([
      ["ended", expect.stringContaining("tool call exceeded its 300ms limit")],
    ])
  }),
  60_000,
)

it.instance("a repeated call that passes its limit before it is announced is still checked, once, and a person may take their time", () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    const overdue = yield* hungRead
    const repeats = ["first", "second"].flatMap((id) => [
      LLMEvent.toolInputStart({ id, name: "read" }),
      LLMEvent.toolCall({ id, name: "read", input: overdue.args }),
      LLMEvent.toolResult({ id, name: "read", result: { type: "text", value: "the same" } }),
    ])
    const { clock, finished, takenUp, requests, settled } = yield* stalledStep({ delivers: "nothing", overdue, announcedAfter: repeats })
    const asks = yield* pollWithTimeout(
      permission.list().pipe(Effect.map((all) => (all.length ? all : undefined))),
      "nobody was asked about the repeated call",
      "10 seconds",
    )
    expect(asks.map((ask) => ask.permission)).toEqual(["doom_loop"])
    yield* clock.adjust("20 minutes")
    expect(requests).toHaveLength(1)
    expect(settled).toEqual(["first completed", "second completed"])
    yield* permission.reply({ requestID: asks[0].id, reply: "once" })
    yield* takenUp
    expect(settled).toEqual(["first completed", "second completed", "ended error"])
    yield* finished
    expect(yield* permission.list()).toEqual([])
    expect(requests).toHaveLength(2)
  }),
  60_000,
)

it.instance("a person who is asked about a repeated call uses up none of the time a stalled stream has", () =>
  Effect.gen(function* () {
    Object.assign(globalThis, { gatedToolResult: "all well" })
    yield* Effect.addFinalizer(() => Effect.sync(() => Reflect.deleteProperty(globalThis, "gatedToolResult")))
    const permission = yield* Permission.Service
    const { clock, givenUpAfter, takenUp, settled } = yield* stalledStep({
      delivers: "nothing",
      noHalf: true,
      overdue: { tool: "gated", args: {} },
      announcedAfter: ["first", "second"].flatMap((id) => [
        LLMEvent.toolInputStart({ id, name: "gated" }),
        LLMEvent.toolCall({ id, name: "gated", input: {} }),
        LLMEvent.toolResult({ id, name: "gated", result: { type: "text", value: "the same" } }),
      ]),
    })
    const [asked] = yield* pollWithTimeout(
      permission.list().pipe(Effect.map((all) => (all.length ? all : undefined))),
      "nobody was asked about the repeated call",
      "10 seconds",
    )
    yield* clock.adjust("20 minutes")
    yield* permission.reply({ requestID: asked.id, reply: "once" })
    yield* takenUp
    expect(yield* givenUpAfter).toBeGreaterThanOrEqual(300_000)
    expect(settled).toEqual(["first completed", "second completed", "ended completed"])
  }),
  60_000,
)

for (const dispatch of ["hosted", "unknown"] as const) {
  it.instance(`the legacy limit watchdog cuts half-sent input when the route is ${dispatch}`, () =>
    Effect.gen(function* () {
      const { givenUpAfter, call, requests } = yield* stalledStep({ delivers: "its end", dispatch })
      expect(yield* givenUpAfter).toBeGreaterThanOrEqual(300_000)
      expect((yield* call("ended"))?.state.status).toBe("error")
      expect(requests).toHaveLength(2)
    }),
    60_000,
  )
}

it.instance("the legacy limit watchdog cuts a stalled stream with only an unstored result", () =>
  Effect.gen(function* () {
    const file = path.join((yield* TestInstance).directory, "unstored.txt")
    yield* writeText(file, "result the stream never brought")
    const { besideEnded, givenUpAfter, call, requests } = yield* stalledStep({
      delivers: "its end",
      noHalf: true,
      dispatch: "unknown",
      beside: { tool: "read", args: { filePath: file } },
    })
    yield* besideEnded
    expect((yield* call("ended"))?.state.status).toBe("error")
    expect((yield* call("beside"))?.state.status).not.toBe("completed")
    expect(requests).toHaveLength(1)
    expect(yield* givenUpAfter).toBeGreaterThanOrEqual(300_000)
    expect(pairs(requests[1])).toEqual([
      ["ended", LIMIT_ERROR],
      ["beside", expect.stringContaining("result the stream never brought")],
    ])
  }),
  60_000,
)

it.instance("a stalled stream is kept while the provider runs a call of its own", () =>
  Effect.gen(function* () {
    Object.assign(globalThis, { gatedToolResult: "all well" })
    yield* Effect.addFinalizer(() => Effect.sync(() => Reflect.deleteProperty(globalThis, "gatedToolResult")))
    const found = yield* Deferred.make<void>()
    const { clock, givenUpAfter, call, requests } = yield* stalledStep({
      delivers: "its end",
      overdue: { tool: "gated", args: {} },
      hosted: Deferred.await(found),
    })
    yield* clock.adjust("20 minutes")
    expect(requests).toHaveLength(1)
    yield* Deferred.succeed(found, undefined)
    yield* pollWithTimeout(
      call("hosted").pipe(Effect.map((part) => (part?.state.status === "completed" ? true : undefined))),
      "the provider's result was never stored",
      "10 seconds",
    )
    expect(yield* givenUpAfter).toBeGreaterThanOrEqual(300_000)
    expect((yield* call("hosted"))?.state).toMatchObject({ status: "completed", output: "found" })
    expect(requests).toHaveLength(2)
  }),
  60_000,
)

it.instance("a stalled stream is kept while what it brought is still being written, and the silence counts from then on", () =>
  Effect.gen(function* () {
    Object.assign(globalThis, { gatedToolResult: "all well" })
    yield* Effect.addFinalizer(() => Effect.sync(() => Reflect.deleteProperty(globalThis, "gatedToolResult")))
    const { givenUpAfter, call, requests } = yield* stalledStep({
      delivers: "its end",
      overdue: { tool: "gated", args: {} },
      hosted: Effect.void,
      writing: (callID, clock) =>
        callID === "hosted"
          ? Effect.forEach(Array.from({ length: 20 }), () => clock.adjust("1 minute"), { discard: true })
          : Effect.void,
    })
    yield* pollWithTimeout(
      call("hosted").pipe(Effect.map((part) => (part?.state.status === "completed" ? true : undefined))),
      "the provider's result was never stored",
      "10 seconds",
    )
    expect(requests).toHaveLength(1)
    expect(yield* givenUpAfter).toBeGreaterThanOrEqual(300_000)
    expect((yield* call("hosted"))?.state).toMatchObject({ status: "completed", output: "found" })
    expect(requests).toHaveLength(2)
  }),
  60_000,
)

it.instance("a plugin that never finishes with a text holds up neither the text, nor what comes after it, nor the owner", () =>
  Effect.gen(function* () {
    const plugin = yield* Plugin.Service
    const trigger = plugin.trigger
    let hung = false
    // The hook joins the loaded ones, so the engine runs it like any other.
    const hanging = spyOn(plugin, "trigger").mockImplementation((name, input, output) => {
      if (name !== "experimental.text.complete" || hung) return trigger(name, input, output)
      return plugin.list().pipe(
        Effect.tap((hooks) => Effect.sync(() => hooks.push({
          "experimental.text.complete": () => {
            if (hung) return Promise.resolve()
            hung = true
            return new Promise(() => {})
          },
        }))),
        Effect.andThen(trigger(name, input, output)),
      )
    })
    yield* Effect.addFinalizer(() => Effect.sync(() => hanging.mockRestore()))
    const { finished, call, requests, messages } = yield* stalledStep({
      delivers: "nothing",
      noHalf: true,
      announcedAfter: [
        LLMEvent.textStart({ id: "why" }),
        LLMEvent.textDelta({ id: "why", text: "I have to run this" }),
        LLMEvent.textEnd({ id: "why" }),
      ],
    })
    yield* finished
    expect(hung).toBe(true)
    const [, broken] = yield* messages
    expect(broken.parts.find((part) => part.type === "text")).toMatchObject({
      text: "I have to run this",
      time: { end: expect.any(Number) },
    })
    // Only its announcement, which the stream brings after the text, says this of the call.
    expect((yield* call("ended"))?.metadata).toEqual({ fixture: { signature: "seen" } })
    expect(pairs(requests[1])).toEqual([["ended", LIMIT_ERROR]])
    yield* pollWithTimeout(
      Effect.sync(() => (OwnerQuiescence.status().active === 0 ? true : undefined)),
      "the hung hook kept its owner admission after its limit",
    )
  }),
  60_000,
)

it.instance("a call whose result cannot be read has ended with an error, and does not keep a stalled stream", () =>
  Effect.gen(function* () {
    const gate = Promise.withResolvers<string>()
    Object.assign(globalThis, { gatedToolResult: gate.promise })
    yield* Effect.addFinalizer(() => Effect.sync(() => Reflect.deleteProperty(globalThis, "gatedToolResult")))
    const plugin = yield* Plugin.Service
    const trigger = plugin.trigger
    const changing = spyOn(plugin, "trigger").mockImplementation((name, input, output) =>
      trigger(name, input, output).pipe(Effect.tap(() => Effect.sync(() => {
        // It now says that it is a list of contents, and is none.
        if (name === "tool.execute.after") Object.assign(output as object, { type: "content", value: "no list" })
      }))))
    yield* Effect.addFinalizer(() => Effect.sync(() => changing.mockRestore()))
    const { finished, besideEnded, call, requests } = yield* stalledStep({ delivers: "nothing", beside: { tool: "gated", args: {} } })
    // Not before the other call's end is stored: the first end starts the watch, and its clock stands still until then.
    gate.resolve("fine until a plugin changed it")
    yield* besideEnded
    yield* finished
    const unreadable = expect.stringContaining("what it returned could not be read")
    expect((yield* call("beside"))?.state).toMatchObject({ status: "error", error: unreadable })
    expect(requests).toHaveLength(2)
    expect(pairs(requests[1])).toContainEqual(["beside", unreadable])
  }),
  60_000,
)

it.instance("a repeated request is given up like the first one, and the step after it runs its tools", () =>
  Effect.gen(function* () {
    const { directory } = yield* TestInstance
    yield* writeText(
      path.join(directory, ".opencode", "tool", "hang.ts"),
      "export default { description: 'never finishes', args: {}, timeout: 300, execute: () => new Promise(() => {}) }\n",
    )
    yield* writeText(
      path.join(directory, ".opencode", "tool", "quick.ts"),
      "export default { description: 'answers at once', args: {}, execute: async () => 'quick result' }\n",
    )
    yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const llm = yield* LLM.Service
    const chat = yield* sessions.create({ title: "Pinned", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
    const executed: string[] = []
    let requests = 0
    const stream = spyOn(llm, "stream").mockImplementation(({ tools, onDispatch }) => {
      onDispatch?.(false)
      requests++
      const run = (id: string, name: string) =>
        Stream.fromIterable<LLMEvent>([LLMEvent.toolInputStart({ id, name }), LLMEvent.toolCall({ id, name, input: {} })]).pipe(
          Stream.concat(Stream.fromEffect(Effect.promise(async (): Promise<LLMEvent> => {
            executed.push(id)
            try {
              const value: unknown = await tools[name].execute!({}, { toolCallId: id, messages: [], abortSignal: AbortSignal.any([]) })
              return LLMEvent.toolResult({ id, name, result: { type: "json", value } })
            } catch (error) {
              return LLMEvent.toolError({ id, name, message: String(error), error })
            }
          }))),
        )
      // It breaks off in the middle of a call.
      if (requests === 1)
        return Stream.fromIterable<LLMEvent>([
          LLMEvent.toolInputStart({ id: "cut", name: "quick" }),
        ]).pipe(Stream.concat(Stream.fail(new Error("The stream timed out"))))
      if (requests === 2)
        return run("late", "hang").pipe(
          Stream.concat(Stream.fromIterable<LLMEvent>([LLMEvent.toolInputStart({ id: "half", name: "quick" })])),
          Stream.concat(Stream.never),
        )
      if (requests === 3)
        return run("next", "quick").pipe(
          Stream.concat(Stream.fromIterable<LLMEvent>([LLMEvent.stepFinish({ index: 0, reason: "tool-calls" })])),
        )
      return Stream.fromIterable<LLMEvent>([
        LLMEvent.textStart({ id: "final" }),
        LLMEvent.textDelta({ id: "final", text: "went on" }),
        LLMEvent.textEnd({ id: "final" }),
        LLMEvent.stepFinish({ index: 0, reason: "stop" }),
      ])
    })
    yield* Effect.addFinalizer(() => Effect.sync(() => stream.mockRestore()))
    const clock = yield* TestClock.make()
    yield* clock.setTime(Date.now())
    yield* user(chat.id, "go")
    const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.provideService(Clock.Clock, clock), Effect.forkScoped)
    const passing = clock.adjust("1 second").pipe(Effect.forever)
    const result = yield* awaitWithTimeout(Effect.raceFirst(Fiber.join(run), passing), "the turn never went on", "30 seconds")
    expect(result.parts.some((part) => part.type === "text" && part.text === "went on")).toBe(true)
    expect(requests).toBe(4)
    expect(executed).toEqual(["late", "next"])
    const parts = (yield* sessions.messages({ sessionID: chat.id })).flatMap((message) => message.parts)
    expect(parts.find((part) => part.type === "tool" && part.callID === "next")).toMatchObject({
      state: { status: "completed", output: "quick result" },
    })
  }),
  60_000,
)

it.instance("a stalled stream is kept while a call beside it waits for a permission", () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    const file = path.join((yield* TestInstance).directory, "asked.txt")
    yield* writeText(file, "read once allowed")
    const { clock, finished, call, requests } = yield* stalledStep({
      delivers: "its end",
      beside: { tool: "read", args: { filePath: file } },
      permission: [{ permission: "read", pattern: "*", action: "ask" }],
    })
    const [asked] = yield* pollWithTimeout(
      permission.list().pipe(Effect.map((all) => (all.length ? all : undefined))),
      "the call never asked",
      "10 seconds",
    )
    yield* clock.adjust("20 minutes")
    expect(requests).toHaveLength(1)
    yield* permission.reply({ requestID: asked.id, reply: "once" })
    yield* finished
    expect((yield* call("beside"))?.state).toMatchObject({ status: "completed", output: expect.stringContaining("read once allowed") })
    expect(requests).toHaveLength(2)
  }),
  60_000,
)

for (const [stalls, delivers, noHalf, inputEnds] of [
  ["with nothing more", "its end", true, false],
  ["in the next call", "its end", false, false],
  ["behind the input of the next call", "its end", false, true],
  ["before it brings the result", "nothing", false, false],
] as const)
  it.instance(`the turn goes on after a call that ended well when the stream then stalls ${stalls}`, () =>
    Effect.gen(function* () {
      Object.assign(globalThis, { gatedToolResult: "all well" })
      yield* Effect.addFinalizer(() => Effect.sync(() => Reflect.deleteProperty(globalThis, "gatedToolResult")))
      const { givenUpAfter, requests, executed, settled } = yield* stalledStep({
        delivers,
        noHalf,
        inputEnds,
        overdue: { tool: "gated", args: {} },
      })
      expect(yield* givenUpAfter).toBeGreaterThanOrEqual(300_000)
      expect(executed).toEqual(["ended"])
      expect(settled).toEqual(["ended completed", ...(noHalf ? [] : ["half error"])])
      expect(pairs(requests[1])).toEqual([["ended", "all well"]])
    }),
    60_000,
  )

unix("the turn goes on after a command moved to the background and the stream stalls in the next call", () =>
  Effect.gen(function* () {
    const { finished, requests, settled } = yield* stalledStep({
      delivers: "its end",
      moves: true,
      overdue: { tool: "bash", args: { command: "echo before; sleep 60", timeout: 1_000, description: "runs on" } },
    })
    yield* finished
    expect(settled).toEqual(["ended completed", "half error"])
    expect(pairs(requests[1])).toEqual([["ended", expect.stringContaining("moved to the background")]])
  }),
  60_000,
)

for (const reason of ["tool-calls", "stop"] as const)
  it.instance(`the model does not read a call it never finished sending when its step ends with ${reason}`, () =>
    Effect.gen(function* () {
      yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const llm = yield* LLM.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      const requests: ModelMessage[][] = []
      const stream = spyOn(llm, "stream").mockImplementation(({ messages }) => {
        requests.push(structuredClone(messages))
        const answer = [
          LLMEvent.textStart({ id: "text" }),
          LLMEvent.textDelta({ id: "text", text: "I will look" }),
          LLMEvent.textEnd({ id: "text" }),
        ]
        return requests.length === 1
          ? Stream.fromIterable([
              ...answer,
              LLMEvent.toolInputStart({ id: "half", name: "read" }),
              LLMEvent.toolInputDelta({ id: "half", name: "read", text: '{"filePath":' }),
              LLMEvent.stepFinish({ index: 0, reason }),
            ])
          : Stream.fromIterable([...answer, LLMEvent.stepFinish({ index: 0, reason: "stop" })])
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => stream.mockRestore()))
      yield* user(chat.id, "go")
      yield* awaitWithTimeout(prompt.loop({ sessionID: chat.id }), "the turn never ended", "20 seconds")
      if (reason === "stop") {
        expect(requests).toHaveLength(1)
        yield* user(chat.id, "and now?")
        yield* awaitWithTimeout(prompt.loop({ sessionID: chat.id }), "the next turn never ended", "20 seconds")
      }
      expect(requests).toHaveLength(2)
      expect(pairs(requests[1])).toEqual([])
      // Without the call, the text of the step would end the request, which newer models refuse.
      expect(requests[1].at(-1)?.role).toBe("user")
      expect(JSON.stringify(requests[1]).includes("I will look")).toBe(reason === "stop")
    }),
    60_000,
  )

const hosted = (id: string) => LLMEvent.toolCall({ id, name: "hosted_search", providerExecuted: true, input: {} })
const found = (id: string) =>
  LLMEvent.toolResult({ id, name: "hosted_search", providerExecuted: true, result: { type: "text", value: "found" } })

for (const [breaks, message, running] of [
  ["an error", "The stream timed out", false],
  ["an error while it runs another", "The stream timed out", true],
  ["a refusal", `${SessionPause.REFUSAL_PREFIX}all of them are spent`, false],
  ["silence", undefined, false],
] as const)
  it.instance(`a request in which the provider ran a call is not sent again after ${breaks}, and its result stays`, () =>
    Effect.gen(function* () {
      yield* useServerConfig(providerCfg)
      const plugin = yield* Plugin.Service
      const trigger = spyOn(plugin, "trigger")
      yield* Effect.addFinalizer(() => Effect.sync(() => trigger.mockRestore()))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const llm = yield* LLM.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      const requests: ModelMessage[][] = []
      const stream = spyOn(llm, "stream").mockImplementation(({ messages, onDispatch }) => {
        if (breaks === "silence") onDispatch?.(false)
        requests.push(structuredClone(messages))
        if (requests.length === 1)
          return Stream.fromIterable([hosted("one"), found("one"), ...(running ? [hosted("two")] : [])]).pipe(
            Stream.concat(message ? Stream.fail(new Error(message)) : Stream.never),
          )
        return Stream.make(
          LLMEvent.textStart({ id: "final" }),
          LLMEvent.textDelta({ id: "final", text: "went on" }),
          LLMEvent.textEnd({ id: "final" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop" }),
        )
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => stream.mockRestore()))
      const clock = yield* TestClock.make()
      yield* clock.setTime(Date.now())
      yield* user(chat.id, "go")
      const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.provideService(Clock.Clock, clock), Effect.forkScoped)
      const passing = clock.adjust("1 second").pipe(Effect.forever)
      const step = yield* awaitWithTimeout(Effect.raceFirst(Fiber.join(run), passing), "the turn never ended", "30 seconds")
      expect(requests).toHaveLength(1)
      expect(trigger.mock.calls.filter(([name]) => name === "experimental.session.step.failed")).toEqual([])
      expect(yield* (yield* SessionPause.Service).get(chat.id)).toBeUndefined()
      expect(step.info.role === "assistant" && step.info.error).toMatchObject({
        data: { message: expect.stringContaining(message ?? "silent for 5m") },
      })
      expect(step.parts.flatMap((part) => (part.type === "tool" ? [part.state] : []))).toMatchObject([
        { status: "completed", output: "found" },
        ...(running ? [{ status: "error", error: MessageV2.INTERRUPTED_CALL }] : []),
      ])

      yield* user(chat.id, "and now?")
      yield* awaitWithTimeout(prompt.loop({ sessionID: chat.id }), "the next turn never ended", "20 seconds")
      expect(requests).toHaveLength(2)
      expect(pairs(requests[1])).toEqual([["one", "found"], ...(running ? [["two", MessageV2.INTERRUPTED_CALL]] : [])])
    }),
    60_000,
  )

for (const [description, reports] of [
  ["watches a repeated request only once a call has ended in it", [false]],
  ["does not watch an unclassified retry after a safe dispatch", []],
  ["does not watch a hosted-capable retry after a safe dispatch", [true]],
  ["revokes the watch when a retry redispatches as hosted-capable", [false, true]],
] as const)
  it.instance(description, () =>
    Effect.gen(function* () {
      yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const llm = yield* LLM.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      const again = yield* Deferred.make<void>()
      const answer = yield* Deferred.make<void>()
      const thinking = yield* Deferred.make<void>()
      const endStream = yield* Deferred.make<void>()
      const providerError = "The provider closed the stream after search"
      const clock = yield* TestClock.make()
      yield* clock.setTime(Date.now())
      let requests = 0
      let cutAt = 0
      const stream = spyOn(llm, "stream").mockImplementation(({ onDispatch }) => {
        requests++
        if (requests === 1) {
          onDispatch?.(false)
          return Stream.make(
            LLMEvent.toolCall({ id: "one", name: "no_such_tool", input: {} }),
            LLMEvent.toolError({ id: "one", name: "no_such_tool", message: "there is no such tool" }),
          ).pipe(Stream.concat(Stream.fail(new Error("The stream timed out"))))
        }
        for (const possible of reports) onDispatch?.(possible)
        return Stream.make(LLMEvent.textStart({ id: "slow" }), LLMEvent.textDelta({ id: "slow", text: "let me see" })).pipe(
          Stream.concat(Stream.fromEffectDrain(Deferred.succeed(again, undefined).pipe(Effect.andThen(Deferred.await(answer))))),
          Stream.concat(Stream.make(hosted("two"), found("two"))),
          Stream.concat(Stream.fromEffectDrain(Deferred.succeed(thinking, undefined))),
          Stream.concat(Stream.fromEffectDrain(Deferred.await(endStream))),
          Stream.concat(Stream.fail(new Error(providerError))),
          Stream.ensuring(Effect.sync(() => void (cutAt = clock.currentTimeMillisUnsafe()))),
        )
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => stream.mockRestore()))
      yield* user(chat.id, "go")
      const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.provideService(Clock.Clock, clock), Effect.forkScoped)
      const passing = clock.adjust("1 second").pipe(Effect.forever)
      yield* awaitWithTimeout(Effect.raceFirst(Deferred.await(again), passing), "the request was never repeated", "20 seconds")
      yield* clock.adjust("20 minutes")
      expect(cutAt).toBe(0)
      yield* Deferred.succeed(answer, undefined)
      yield* awaitWithTimeout(Deferred.await(thinking), "the repeated request never answered", "10 seconds")
      const answered = clock.currentTimeMillisUnsafe()
      const safe = reports.at(-1) === false
      if (!safe) {
        yield* clock.adjust("20 minutes")
        expect(cutAt).toBe(0)
        yield* Deferred.succeed(endStream, undefined)
      }
      const step = yield* awaitWithTimeout(Effect.raceFirst(Fiber.join(run), passing), "the turn never ended", "30 seconds")
      expect(requests).toBe(2)
      if (safe) expect(cutAt - answered).toBeGreaterThanOrEqual(300_000)
      expect(step.info.role === "assistant" && step.info.error).toMatchObject({
        data: { message: expect.stringContaining(safe ? "silent for 5m" : providerError) },
      })
    }),
    60_000,
  )

it.instance("a finished hosted result stops typed overflow without compaction or resend", () =>
  Effect.gen(function* () {
    yield* useServerConfig((url) => ({ ...providerCfg(url), compaction: { auto: true } }))
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const llm = yield* LLM.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    const failure = { type: "error", error: { code: "context_length_exceeded", message: "Too much." } }
    const stream = spyOn(llm, "stream").mockImplementation(() =>
      stream.mock.calls.length === 1
        ? Stream.make(hosted("one"), found("one")).pipe(Stream.concat(Stream.fail(failure)))
        : Stream.make(
            LLMEvent.textStart({ id: "final" }),
            LLMEvent.textDelta({ id: "final", text: "went on" }),
            LLMEvent.textEnd({ id: "final" }),
            LLMEvent.stepFinish({ index: 0, reason: "stop" }),
          ),
    )
    yield* Effect.addFinalizer(() => Effect.sync(() => stream.mockRestore()))
    yield* user(chat.id, "go")
    yield* awaitWithTimeout(prompt.loop({ sessionID: chat.id }), "the turn never ended", "20 seconds")

    const messages = yield* sessions.messages({ sessionID: chat.id })
    const step = messages[1]
    expect(step.parts.flatMap((part) => (part.type === "tool" ? [part.state] : []))).toMatchObject([
      { status: "completed", output: "found" },
    ])
    expect({
      error: step.info.role === "assistant" && step.info.error,
      requests: stream.mock.calls.length,
      compacted: messages.some(({ parts, info }) =>
        (info.role === "assistant" && info.summary) || parts.some((part) => part.type === "compaction"),
      ),
    }).toMatchObject({
      error: { name: "ContextOverflowError", data: { responseBody: JSON.stringify(failure) } },
      requests: 1,
      compacted: false,
    })
  }),
  60_000,
)

for (const announced of [true, false]) for (const way of ["a normal end", "an error", "a Stop", "a pause", "a compaction"] as const)
  it.instance(`a finished ${announced ? "" : "but unannounced "}call keeps its result when ${way} ends the stream`, () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      yield* writeText(
        path.join(directory, ".opencode", "tool", "quick.ts"),
        "export default { description: 'answers at once', args: {}, execute: async () => 'quick result' }\n",
      )
      const compacts = way === "a compaction"
      const { llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), ...(compacts && { compaction: { auto: true } }) }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const pauses = yield* SessionPause.Service
      const models = yield* LLM.Service
      const chat = yield* sessions.create({ title: "Pinned", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
      const answer = (announced ? reply().tool("quick", {}).text("beside it") : reply().reason("beside it").tool("quick", {}))
        .usage({ input: compacts ? 97_000 : 10, output: 10 })
      const item = way === "a Stop" ? answer.hang().item() : answer.item()
      if (way === "an error" && item.type === "sse")
        item.tail[item.tail.length - 1] = { error: { message: "server had an error", type: "server_error", code: "server_error" } }
      yield* llm.push(item)
      for (const n of [1, 2, 3, 4]) yield* llm.text(`answer ${n}`)
      yield* user(chat.id, "go")

      const ran = yield* Deferred.make<void>()
      const held = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const stream = models.stream
      const following = spyOn(models, "stream").mockImplementation((input) => {
        const execute = input.tools.quick?.execute
        if (!execute) return stream(input)
        const quick: typeof execute = (args, options) =>
          Promise.resolve(execute(args, options)).finally(() => Deferred.doneUnsafe(ran, Effect.void))
        return stream({ ...input, tools: { ...input.tools, quick: { ...input.tools.quick, execute: quick } } })
      })
      const updatePart = sessions.updatePart
      const holding = spyOn(sessions, "updatePart").mockImplementation((part) =>
        part.type === (announced ? "text" : "reasoning") && !Deferred.isDoneUnsafe(held)
          ? Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release)), Effect.andThen(updatePart(part)))
          : updatePart(part))
      yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined).pipe(Effect.andThen(Effect.sync(() => {
        following.mockRestore()
        holding.mockRestore()
      }))))

      const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.exit, Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(held), "the step never got to what stands beside the call", "10 seconds")
      yield* awaitWithTimeout(Deferred.await(ran), "the tool never ran while the step was held", "10 seconds")
      if (way === "a pause") yield* prompt.pause({ sessionID: chat.id, source: { kind: "tui" } })
      if (way === "a Stop") yield* awaitWithTimeout(cancelHeld(chat.id, release), "the Stop never ended", "20 seconds")
      yield* Deferred.succeed(release, undefined)
      if (way === "a pause")
        yield* pollWithTimeout(
          pauses.get(chat.id).pipe(Effect.map((pause) => (pause?.state === "paused" ? true : undefined))),
          "the turn never paused",
          "20 seconds",
        )
      else yield* awaitWithTimeout(Fiber.join(run), "the turn never ended", "30 seconds")

      const [, step] = yield* sessions.messages({ sessionID: chat.id })
      expect(step.parts.flatMap((part) => (part.type === "tool" ? [part.state] : []))).toMatchObject([
        { status: "completed", output: "quick result" },
      ])
      if (way === "an error") {
        const [, retried] = yield* llm.inputs
        expect(JSON.stringify(retried).split("quick result")).toHaveLength(2)
      }
      if (way === "a pause") yield* prompt.cancel(chat.id)
    }),
    60_000,
  )

unix(
  "records a Bash spawn failure as a tool error and continues the same turn",
  () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const shell = path.join(directory, "bash")
      yield* writeText(shell, "#!/bin/sh\n")
      const { llm, result, part } = yield* runOneTool((url) => ({ ...providerCfg(url), shell }), "bash", {
        command: "printf unreachable",
      })

      expect(part?.state.status).toBe("error")
      expect(yield* llm.calls).toBe(2)
      expect(JSON.stringify((yield* llm.inputs)[1])).toMatch(/permission\s*denied|eacces/i)
      expect(result.parts.some((item) => item.type === "text" && item.text === "after the tool")).toBe(true)
    }),
  30_000,
)

unix(
  "bash's own timeout raises its limit above tool_timeout.default",
  () =>
    Effect.gen(function* () {
      const { part } = yield* runOneTool((url) => ({ ...providerCfg(url), tool_timeout: { default: 300 } }), "bash", {
        command: "sleep 1; printf slept",
        timeout: 5000,
        description: "sleep",
      })
      expect(part?.state.status).toBe("completed")
      if (part?.state.status === "completed") expect(part.state.output).toContain("slept")
    }),
  { git: true },
  30_000,
)

unix(
  "a read hung opening a FIFO ends at a lower tool_timeout.default and the turn continues",
  () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const fifo = path.join(directory, "hang.fifo")
      expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0)
      // The blocked open holds a filesystem worker thread; opening the write end releases it.
      yield* Effect.addFinalizer(() =>
        Effect.try({
          try: () => closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK)),
          catch: (cause) => cause,
        }).pipe(Effect.ignore),
      )
      const started = Date.now()
      const { llm, result, part } = yield* runOneTool(
        (url) => ({ ...providerCfg(url), tool_timeout: { default: 300 } }),
        "read",
        { filePath: fifo },
      )

      expect(part?.state.status).toBe("error")
      if (part?.state.status === "error")
        expect(part.state.error).toStartWith("tool call exceeded its 300ms limit (config: tool_timeout.default)")
      expect(Date.now() - started).toBeLessThan(10_000)
      expect(yield* llm.calls).toBe(2)
      expect(result.parts.some((item) => item.type === "text" && item.text === "after the tool")).toBe(true)
    }),
  30_000,
)

unix(
  "tool_timeout.bash ends a bash call even when the call asks for longer",
  () =>
    Effect.gen(function* () {
      const started = Date.now()
      const { part } = yield* runOneTool((url) => ({ ...providerCfg(url), tool_timeout: { bash: 300 } }), "bash", {
        command: "sleep 20",
        timeout: 60_000,
        description: "sleep",
      })
      expect(part?.state.status).toBe("error")
      if (part?.state.status === "error")
        expect(part.state.error).toStartWith("tool call exceeded its 300ms limit (config: tool_timeout.bash)")
      expect(Date.now() - started).toBeLessThan(10_000)
    }),
  { git: true },
  30_000,
)

unix(
  "forks a session in the background while its turn runs a tool",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const status = yield* SessionStatus.Service
      const chat = yield* sessions.create({
        title: "Background fork",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const ready = path.join(dir, "fork-ready")
      yield* prompt.prompt({ sessionID: chat.id, agent: "build", noReply: true, parts: [{ type: "text", text: "run" }] })
      yield* llm.tool("bash", { command: `touch '${ready}'; sleep 30`, timeout: 30_000, workdir: path.resolve(dir) })

      const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* pollWithTimeout(
        Effect.gen(function* () {
          const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
          const tool = toolPart(msgs.findLast((item) => item.info.role === "assistant")?.parts ?? [])
          if (tool?.state.status !== "running") return
          return (yield* Effect.promise(() => Bun.file(ready).exists())) ? (true as const) : undefined
        }),
        "timed out waiting for the running tool",
      )

      const settled = yield* sessions.fork({ sessionID: chat.id, unsettled: "settle" })
      const copied = yield* sessions.messages({ sessionID: settled.id })
      const answer = copied.findLast((item) => item.info.role === "assistant")
      expect(answer?.info.role === "assistant" && answer.info.time.completed).toBeGreaterThan(0)
      const tool = errorTool(answer?.parts ?? [])
      expect(tool?.state.error).toContain("the command executed, its result is unknown")
      expect(tool?.state.metadata).toMatchObject({ interrupted: true, forked: true })
      expect(tool?.state.input).toMatchObject({ command: `touch '${ready}'; sleep 30` })
      expect((yield* status.get(settled.id)).type).toBe("idle")

      const excluded = yield* sessions.fork({ sessionID: chat.id, unsettled: "exclude" })
      expect((yield* sessions.messages({ sessionID: excluded.id })).map((item) => item.info.role)).toEqual(["user"])

      // The source turn is untouched: still busy, its tool still running.
      expect((yield* status.get(chat.id)).type).toBe("busy")
      const source = yield* MessageV2.filterCompactedEffect(chat.id)
      expect(toolPart(source.findLast((item) => item.info.role === "assistant")?.parts ?? [])?.state.status).toBe(
        "running",
      )

      yield* prompt.cancel(chat.id)
      expect(Exit.isSuccess(yield* Fiber.await(run))).toBe(true)
    }),
  { git: true },
  30_000,
)

it.instance("a reader-only notice after a finished turn does not start another", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Notice" })
    yield* llm.text("answer")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", model: ref, parts: [{ type: "text", text: "ask" }] })
    expect(yield* llm.calls).toBe(1)

    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      model: ref,
      noReply: true,
      parts: [{ type: "text", text: "Background fork finished: ses_x", ignored: true }],
    })
    const result = yield* prompt.loop({ sessionID: chat.id })
    expect(result.info.role).toBe("assistant")
    expect(yield* llm.calls).toBe(1)
  }),
  { git: true },
  30_000,
)

// Mid-turn delivery

const allowAll = [{ permission: "*", pattern: "*", action: "allow" as const }]

/*
 * Starts a turn whose first model step is `first`, held open after its first streamed line until `send` has stored
 * whatever arrives during that step, then lets the turn run to its end. `inputs` are the model requests in order.
 */
const sendDuringStep = <R>(input: {
  first: ReturnType<typeof reply>
  then: ReturnType<typeof reply>[]
  send: (sessionID: SessionID) => Effect.Effect<Fiber.Fiber<unknown, unknown>[], unknown, R>
  /** A second step held open the same way, and what arrives during it. */
  second?: { reply: ReturnType<typeof reply>; send: (sessionID: SessionID) => Effect.Effect<Fiber.Fiber<unknown, unknown>[], unknown, R> }
  config?: Partial<ConfigV1.Info>
}) =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig((url) => ({ ...twoModelCfg(url), ...input.config }))
    const gate = yield* Deferred.make<void>()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const secondGate = yield* Deferred.make<void>()
    yield* llm.push(
      input.first.wait(deferredAsPromise(gate)),
      ...(input.second ? [input.second.reply.wait(deferredAsPromise(secondGate))] : []),
      ...input.then,
    )

    const turn = yield* prompt
      .prompt(queuedPrompt(chat.id, MessageID.ascending(), "do the work"))
      .pipe(Effect.forkChild)
    yield* llm.wait(1)
    const sent = yield* input.send(chat.id)
    yield* Deferred.succeed(gate, void 0)
    if (input.second) {
      yield* llm.wait(2)
      sent.push(...(yield* input.second.send(chat.id)))
      yield* Deferred.succeed(secondGate, void 0)
    }
    const exits = yield* Effect.all([Fiber.await(turn), ...sent.map((fiber) => Fiber.await(fiber))])
    expect(exits.every(Exit.isSuccess)).toBe(true)
    return {
      dir,
      llm,
      sessionID: chat.id,
      inputs: (yield* llm.inputs).map((body) => JSON.stringify(body)),
      messages: yield* sessions.messages({ sessionID: chat.id }),
    }
  })

const lastMessages = (body: string, count: number) =>
  (JSON.parse(body) as { messages: { role: string; content: unknown }[] }).messages
    .slice(-count)
    .map((message) => ({ role: message.role, content: message.content }))

const queuePrompt = Effect.fn("test.queuePrompt")(function* (sessionID: SessionID, text: string) {
  const prompt = yield* SessionPrompt.Service
  const id = MessageID.ascending()
  const fiber = yield* prompt.prompt(queuedPrompt(sessionID, id, text)).pipe(Effect.forkChild)
  yield* stored(sessionID, id)
  return fiber
})

const occurrences = (body: string, text: string) => body.split(text).length - 1

it.instance(
  "prompts sent while a step streams reach the next model request after its tool results, in order, in the same turn",
  () =>
    Effect.gen(function* () {
      const run = yield* sendDuringStep({
        first: reply().text("looking around").tool("first", { value: "a" }),
        then: [reply().text("done").stop()],
        send: (sessionID) => Effect.all([queuePrompt(sessionID, "queued one"), queuePrompt(sessionID, "queued two")]),
      })

      expect(run.inputs).toHaveLength(2)
      expect(run.inputs[0]).not.toContain("queued one")
      const next = run.inputs[1]
      expect(next.indexOf("looking around")).toBeLessThan(next.indexOf('"role":"tool"'))
      expect(next.indexOf('"role":"tool"')).toBeLessThan(next.indexOf("queued one"))
      expect(next.indexOf("queued one")).toBeLessThan(next.indexOf("queued two"))
      const answer = run.messages.at(-1)
      const two = run.messages.find((msg) =>
        msg.parts.some((part) => part.type === "text" && part.text === "queued two"),
      )
      expect(answer?.info.role === "assistant" ? answer.info.parentID : undefined).toBe(two?.info.id)
    }),
  { git: true },
  30_000,
)

it.instance(
  "a prompt sent during a parallel tool batch is read once, after every result of the batch",
  () =>
    Effect.gen(function* () {
      const run = yield* sendDuringStep({
        first: reply().tool("first", { value: "a" }).tool("second", { value: "b" }),
        then: [reply().text("done").stop()],
        send: (sessionID) => Effect.all([queuePrompt(sessionID, "queued words")]),
      })

      expect(run.inputs).toHaveLength(2)
      const next = run.inputs[1]
      expect(occurrences(next, "queued words")).toBe(1)
      expect(occurrences(next, '"role":"tool"')).toBe(2)
      expect(next.lastIndexOf('"role":"tool"')).toBeLessThan(next.indexOf("queued words"))
    }),
  { git: true },
  30_000,
)

for (const override of [{ agent: "plan" }, { variant: "high" }]) {
  it.instance(
    `matching by profile, next_step steers before changing ${override.agent ? "agent" : "variant"}, then answers each profile in order`,
    () =>
      Effect.gen(function* () {
        const steer = MessageID.ascending()
        const different = MessageID.ascending()
        const back = MessageID.ascending()
        const run = yield* sendDuringStep({
          config: { queued_prompts_match: "profile" },
          first: reply().tool("first", { value: "a" }),
          then: [reply().text("first answer").stop(), reply().text("override answer").stop(), reply().text("back answer").stop()],
          send: (sessionID) =>
            Effect.gen(function* () {
              const prompt = yield* SessionPrompt.Service
              const inputs = [
                queuedPrompt(sessionID, steer, "matching steer"),
                { ...queuedPrompt(sessionID, different, "profile override"), ...override },
                queuedPrompt(sessionID, back, "profile restored"),
              ]
              return yield* Effect.forEach(inputs, (input) =>
                Effect.gen(function* () {
                  const fiber = yield* prompt.prompt(input).pipe(Effect.forkChild)
                  yield* stored(sessionID, input.messageID)
                  return fiber
                }),
              )
            }),
        })

        expect(run.inputs).toHaveLength(4)
        expect(lastMessages(run.inputs[1], 1)).toEqual([{ role: "user", content: "matching steer" }])
        expect(run.inputs[1]).toContain('"role":"tool"')
        expect(run.inputs[1]).not.toContain("profile override")
        expect(run.inputs[1]).not.toContain("profile restored")
        const [beforeOverride, overrideInput] = lastMessages(run.inputs[2], 2)
        expect(beforeOverride).toEqual({ role: "assistant", content: "first answer" })
        expect(overrideInput?.role).toBe("user")
        expect(JSON.stringify(overrideInput?.content)).toContain("profile override")
        expect(occurrences(run.inputs[2], "profile override")).toBe(1)
        expect(run.inputs[2]).not.toContain("profile restored")
        const [beforeRestored, restoredInput] = lastMessages(run.inputs[3], 2)
        expect(beforeRestored).toEqual({ role: "assistant", content: "override answer" })
        expect(restoredInput?.role).toBe("user")
        expect(JSON.stringify(restoredInput?.content)).toContain("profile restored")
        expect(run.messages.flatMap(({ info }) =>
          info.role === "assistant" && info.finish === "stop"
            ? [[info.parentID, info.agent, info.variant]]
            : [],
        )).toEqual([
          [steer, "build", undefined],
          [different, override.agent ?? "build", override.variant],
          [back, "build", undefined],
        ])
      }),
    { git: true },
    30_000,
  )
}

const queueInputs = (inputs: SessionPrompt.PromptInput[]) =>
  Effect.gen(function* () {
    const prompt = yield* SessionPrompt.Service
    return yield* Effect.forEach(inputs, (input) =>
      Effect.gen(function* () {
        const messageID = MessageID.ascending()
        const fiber = yield* prompt.prompt({ ...input, messageID }).pipe(Effect.forkChild)
        yield* stored(input.sessionID, messageID)
        return fiber
      }),
    )
  })

const typedInput = (sessionID: SessionID, text: string, override: Partial<SessionPrompt.PromptInput> = {}) => ({
  sessionID,
  agent: "build",
  model: ref,
  parts: [{ type: "text" as const, text }],
  ...override,
})

const omoNotice = (sessionID: SessionID, override: Partial<SessionPrompt.PromptInput> = {}) =>
  typedInput(sessionID, "omo notice\n<!-- OMO_INTERNAL_INITIATOR -->", override)

for (const scenario of ["alone", "after OMO", "after native continuation", "after several directives", "after reload", "with a failed summary", "after an answer", "on a note", "on a legacy note"] as const) {
  it.instance(`/compact preserves human input: ${scenario}`, () =>
    Effect.gen(function* () {
      const { llm, dir } = yield* useServerConfig((url) => ({ ...takeoverConfig(url, "next_step"), compaction: { tail_turns: 0 } }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const compaction = yield* SessionCompaction.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned" })
      const question = "Which drawer contains the brass key?"
      const answer = "The narrow drawer contains it."
      const answered = scenario === "after an answer"
      const legacy = scenario === "on a legacy note"
      const note = scenario === "on a note" || legacy
      yield* llm.text("first answer")
      yield* prompt.prompt(typedInput(sessionID, "earlier work"))
      const messageID = MessageID.ascending()
      if (note && !legacy) yield* prompt.prompt(typedInput(sessionID, question, { messageID, noReply: true }))
      const originalID = note && !legacy ? messageID : (yield* user(sessionID, question, !legacy)).id
      if (answered) {
        yield* llm.text(answer)
        yield* prompt.loop({ sessionID })
      }
      const omo = typedInput(sessionID, "", {
        noReply: true,
        parts: [{ type: "text", text: "[SYSTEM DIRECTIVE: OMO - TODO CONTINUATION]\nContinue pending work.\n<!-- OMO_INTERNAL_INITIATOR -->", synthetic: true, metadata: { compaction_continue: true } }],
      })
      const native = typedInput(sessionID, "", {
        noReply: true,
        parts: [{ type: "text", text: goOn, synthetic: true, metadata: { compaction_continue: true } }],
      })
      if (scenario === "after OMO" || scenario === "after several directives") yield* prompt.prompt(omo)
      if (scenario === "after native continuation" || scenario === "after several directives") yield* prompt.prompt(native)
      if (scenario === "after several directives") yield* prompt.prompt(omo)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      if (scenario === "after reload" || note) {
        const store = yield* InstanceStore.Service
        yield* store.reload({ directory: dir })
      }
      const before = yield* llm.calls
      const refused = scenario === "with a failed summary" ? 2 : 0
      for (let i = 0; i < refused; i++) yield* llm.error(400, { error: { message: "the summarizer refused" } })
      if (scenario !== "with a failed summary") yield* llm.text("summary of earlier work")
      if (!answered && !note) yield* llm.text(answer)
      yield* llm.text("unexpected extra response")
      yield* prompt.loop({ sessionID })
      yield* prompt.loop({ sessionID })

      const sent = (yield* llm.inputs).slice(before).map((body) => JSON.stringify(body))
      expect(sent.map((body) => [body.includes("[Assistant]: first answer") ? "summary" : "work", occurrences(body, question)]))
        .toEqual(answered || note ? [["summary", 1]] : [...Array.from({ length: refused || 1 }, () => ["summary", 0]), ["work", 1]])
      const messages = yield* sessions.messages({ sessionID })
      const replies = messages.filter(({ info, parts }) =>
        info.role === "assistant" && !info.summary && !info.error && info.finish === "stop" &&
        parts.some((part) => part.type === "text" && part.text === answer))
      expect(replies).toHaveLength(note ? 0 : 1)
      if (note) return
      const reply = replies[0]
      if (!reply || reply.info.role !== "assistant") throw new Error("Expected a successful answer")
      const questionRow = messages.findLastIndex(({ info, parts }) => info.role === "user" &&
        parts.some((part) => part.type === "text" && !part.ignored && part.text === question))
      expect(reply.info.parentID === originalID || (questionRow >= 0 && questionRow < messages.indexOf(reply))).toBe(true)
    }),
    30_000,
  )
}

const stepProfiles = (messages: SessionV1.WithParts[]) =>
  messages.flatMap(({ info }) => (info.role === "assistant" ? [[info.agent, info.modelID, info.variant]] : []))

const model = (id: string) => ModelV2.ID.make(id)

for (const override of [{ agent: "plan" }, { variant: "high" }]) {
  it.instance(
    `a prompt on the turn's model with another ${override.agent ? "agent" : "variant"} is read at the next step, which runs on it`,
    () =>
      Effect.gen(function* () {
        const run = yield* sendDuringStep({
          first: reply().tool("first", { value: "a" }),
          then: [reply().tool("first", { value: "b" }), reply().text("done").stop()],
          // The notice copied the turn's old profile; it must not take the turn back to it.
          send: (sessionID) => queueInputs([typedInput(sessionID, "queued words", override), omoNotice(sessionID)]),
        })

        expect(run.inputs).toHaveLength(3)
        expect(run.inputs[1]).toContain("queued words")
        const chosen = [override.agent ?? "build", model("test-model"), override.variant]
        expect(stepProfiles(run.messages)).toEqual([["build", model("test-model"), undefined], chosen, chosen])
      }),
    { git: true },
    30_000,
  )
}

it.instance(
  "a prompt on another model waits for the turn to end, though a notice came in on the turn's model after it",
  () =>
    Effect.gen(function* () {
      const run = yield* sendDuringStep({
        first: reply().tool("first", { value: "a" }),
        then: [reply().tool("first", { value: "b" }), reply().text("done").stop(), reply().text("other answer").stop()],
        send: (sessionID) =>
          queueInputs([
            omoNotice(sessionID),
            typedInput(sessionID, "for the other model", { agent: "plan", model: other }),
            omoNotice(sessionID),
          ]),
      })

      expect(run.inputs.map((input) => input.includes("for the other model"))).toEqual([false, false, false, true])
      expect(occurrences(run.inputs[1], "omo notice")).toBe(1)
      const own = ["build", model("test-model"), undefined]
      expect(stepProfiles(run.messages)).toEqual([own, own, own, ["plan", other.modelID, undefined]])
    }),
  { git: true },
  30_000,
)

for (const chosen of [true, false]) {
  it.instance(
    `${chosen ? "compacting before" : "a compaction whose tail starts at"} a step keeps a prompt that waited through it`,
    () =>
      Effect.gen(function* () {
        const long = Array.from({ length: 1_500 }, (_, index) => index).join(" ")
        const run = yield* sendDuringStep({
          config: { compaction: { auto: false, tail_turns: 2, preserve_recent_tokens: 500 } },
          first: reply().text(long).tool("first", { value: "a" }),
          send: (sessionID) => queueInputs([typedInput(sessionID, "for the other model", { model: other })]),
          then: [reply().text("first turn done").stop(), reply().text("other answer").stop()],
        })
        const compaction = yield* SessionCompaction.Service
        const prompt = yield* SessionPrompt.Service
        const step = run.messages.find((msg) => msg.parts.some((part) => part.type === "text" && part.text === "first turn done"))
        if (!step) throw new Error("no step to cut before")
        const request = { sessionID: run.sessionID, agent: "build", model: ref }
        yield* chosen
          ? compaction.cut({ ...request, messageID: step.info.id, side: "before" })
          : compaction.create({ ...request, auto: false })
        yield* run.llm.text("the summary")
        yield* prompt.loop({ sessionID: run.sessionID })
        yield* run.llm.text("done")
        yield* prompt.prompt(typedInput(run.sessionID, "go on"))

        const later = (yield* run.llm.inputs).slice(run.inputs.length).map((body) => JSON.stringify(body))
        expect(later).toHaveLength(2)
        // The step itself stays, so the cut is between the prompt's stored place and where the model got it.
        expect(later[1]).toContain("first turn done")
        expect(later[1]).not.toContain(long)
        expect(later.some((body) => body.includes("for the other model"))).toBe(true)
      }),
    { git: true },
    30_000,
  )
}

for (const [name, usage] of [["/compact sent during", 100], ["an automatic compaction after", 95_000]] as const) {
  it.instance(
    `a prompt that waited through a step gets its own answer after ${name} the turn's last one`,
    () =>
      Effect.gen(function* () {
        const compaction = yield* SessionCompaction.Service
        const run = yield* sendDuringStep({
          config: { compaction: { tail_turns: 0 } },
          first: reply().tool("first", { value: "a" }),
          send: (sessionID) => queueInputs([typedInput(sessionID, "for the other model", { agent: "plan", model: other })]),
          second: {
            reply: reply().text("first turn done").usage({ input: usage, output: 10 }).stop(),
            send: (sessionID) => usage === 100
              ? compaction.create({ sessionID, agent: "build", model: ref, auto: false }).pipe(Effect.as([]))
              : Effect.succeed([]),
          },
          then: [reply().text("the summary").stop(), reply().text("other answer").stop()],
        })

        expect(run.inputs).toHaveLength(4)
        expect(run.inputs[2]).not.toContain("for the other model")
        expect(run.inputs[3]).toContain("the summary")
        expect(occurrences(run.inputs[3], "for the other model")).toBe(1)
        expect(stepProfiles(run.messages).at(-1)).toEqual(["plan", other.modelID, undefined])
      }),
    { git: true },
    30_000,
  )
}

it.instance("prompts for another model that waited through the same step are answered after it in the order they were sent", () =>
  Effect.gen(function* () {
    const away = { agent: "build", model: other }
    const run = yield* sendDuringStep({
      first: reply().tool("first", { value: "a" }),
      send: (sessionID) => queueInputs([typedInput(sessionID, "sent first", away), typedInput(sessionID, "sent second", away)]),
      then: [reply().text("the turn's last words").stop(), reply().tool("first", { value: "b" }), reply().text("done").stop()],
    })

    expect(run.inputs).toHaveLength(4)
    for (const text of ["sent first", "sent second"]) expect(run.inputs[1]).not.toContain(text)
    // Both the request that first holds them and the one after its step.
    for (const body of run.inputs.slice(2)) {
      const at = ["the turn's last words", "sent first", "sent second"].map((text) => body.indexOf(text))
      expect(at[0]).toBeGreaterThan(0)
      expect(at).toEqual(at.toSorted((left, right) => left - right))
    }
  }),
  { git: true },
  30_000,
)

for (const when of [
  "",
  ", also when the first waited through a step",
  ", also when a pause left the compaction to the next run",
  ", also in a second compaction, after a summary on the other model",
] as const) {
  it.instance(
    `a compaction keeps both prompts of a person who went back to the turn's model on it${when}`,
    () =>
      Effect.gen(function* () {
        const compaction = yield* SessionCompaction.Service
        const prompt = yield* SessionPrompt.Service
        const away = (sessionID: SessionID) => typedInput(sessionID, "for the other model", { agent: "plan", model: other })
        const back = (sessionID: SessionID) => typedInput(sessionID, "back on the first model", { variant: "high" })
        const compact = (sessionID: SessionID) => compaction.create({ sessionID, agent: "build", model: ref, auto: true })
        const both = (sessionID: SessionID) =>
          queueInputs([away(sessionID), back(sessionID)]).pipe(Effect.tap(() => compact(sessionID)))
        const first = reply().tool("first", { value: "a" })
        const then = [reply().text("the summary").stop(), reply().tool("first", { value: "c" }), reply().text("done").stop()]
        const cases = {
          "": { send: both },
          ", also when the first waited through a step": {
            send: (sessionID: SessionID) => queueInputs([away(sessionID)]),
            second: {
              reply: reply().tool("first", { value: "b" }),
              send: (sessionID: SessionID) => queueInputs([back(sessionID)]).pipe(Effect.tap(() => compact(sessionID))),
            },
          },
          ", also when a pause left the compaction to the next run": {
            send: (sessionID: SessionID) => both(sessionID).pipe(Effect.tap(() => prompt.pause({ sessionID }))),
          },
          ", also in a second compaction, after a summary on the other model": {
            send: (sessionID: SessionID) => compact(sessionID).pipe(Effect.as([])),
            second: { reply: reply().text("an earlier summary").stop(), send: both },
            config: { agent: { compaction: { model: "test/other-model" } } },
          },
        }
        const run = yield* sendDuringStep({ first, then, ...cases[when] })
        yield* prompt.unpause({ sessionID: run.sessionID })
        yield* prompt.loop({ sessionID: run.sessionID })

        const inputs = (yield* run.llm.inputs).map((body) => JSON.stringify(body))
        expect(inputs).toHaveLength("second" in cases[when] ? 5 : 4)
        const [summary, next, last] = inputs.slice(-3)
        const texts = [goOn, "for the other model", "back on the first model"]
        for (const text of texts.slice(1)) expect(summary).not.toContain(text)
        for (const body of [next!, last!]) {
          const at = texts.map((text) => body.indexOf(text))
          expect(at[0]).toBeGreaterThan(0)
          expect(at).toEqual(at.toSorted((left, right) => left - right))
        }
        const messages = yield* (yield* Session.Service).messages({ sessionID: run.sessionID })
        expect(stepProfiles(messages).slice(-2)).toEqual(Array(2).fill(["build", model("test-model"), "high"]))
      }),
    { git: true },
    30_000,
  )
}

for (const [name, auto, answered] of [
  ["an automatic compaction", true, false],
  ["/compact", false, false],
  ["an automatic compaction behind a final answer", true, true],
  ["/compact behind a final answer", false, true],
] as const) {
  it.instance(`a prompt queued before ${name} is answered when a pause left both to the next run`, () =>
    Effect.gen(function* () {
      const compaction = yield* SessionCompaction.Service
      const prompt = yield* SessionPrompt.Service
      const { llm, sessionID } = yield* sendDuringStep({
        first: answered ? reply().text("the final answer").stop() : reply().tool("first", { value: "a" }),
        send: (sessionID) => queueInputs([typedInput(sessionID, "the queued prompt")]).pipe(
          Effect.tap(() => compaction.create({ sessionID, agent: "build", model: ref, auto })),
          Effect.tap(() => prompt.pause({ sessionID })),
        ),
        then: [reply().text("the summary").stop(), reply().text("answered").stop()],
      })
      expect(yield* llm.calls).toBe(1)
      yield* prompt.unpause({ sessionID })
      yield* prompt.loop({ sessionID })

      const inputs = (yield* llm.inputs).map((body) => JSON.stringify(body))
      expect(inputs).toHaveLength(3)
      expect(inputs[1]).not.toContain("the queued prompt")
      expect(inputs[2]).toContain("the summary")
      expect(inputs[2]).toContain("the queued prompt")
    }),
    { git: true },
    30_000,
  )
}

// An engine that is killed before it reads a prompt leaves it at rest, and the next thing a person sends can be /compact.
for (const [name, waiting, answered, stopped] of [
  ["a prompt nothing has read is answered after a /compact at rest", ["prompt"], true],
  ["a prompt nothing has read and the note behind it are read in order after a /compact at rest", ["prompt", "note"], true],
  ["a /compact at rest starts no turn on a note nothing has read", ["note"], false],
  ["a /compact at rest starts no turn on a prompt nothing has read when a person stopped the step before it", ["prompt"], false, true],
] as const) {
  it.instance(name, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const compaction = yield* SessionCompaction.Service
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      for (const text of ["first answer", "the summary", "answered", "unexpected extra response"]) yield* llm.text(text)
      const first = yield* prompt.prompt(typedInput(sessionID, "first question"))
      if (stopped && first.info.role === "assistant") yield* sessions.updateMessage({
        ...first.info, error: MessageV2.fromError(new DOMException("Aborted", "AbortError"), {
          providerID: ref.providerID, aborted: true, abort: { cause: "cancel" },
        }),
      })
      for (const kind of waiting) {
        const { info } = yield* prompt.prompt(typedInput(sessionID, `the waiting ${kind}`, { noReply: true }))
        if (info.role !== "user") throw new Error("expected the stored input")
        if (kind === "prompt") yield* sessions.updateMessage({ ...info, noReply: false })
      }
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      yield* prompt.loop({ sessionID })

      const inputs = (yield* llm.inputs).map((body) => JSON.stringify(body))
      expect(inputs).toHaveLength(answered ? 3 : 2)
      const texts = waiting.map((kind) => `the waiting ${kind}`)
      if (!answered) return expect(inputs[1]).toContain(texts[0])
      for (const text of texts) expect(inputs[1]).not.toContain(text)
      const at = ["the summary", ...texts].map((text) => inputs[2]!.indexOf(text))
      expect(at[0]).toBeGreaterThan(0)
      expect(at).toEqual(at.toSorted((left, right) => left - right))
    }),
    30_000,
  )
}

it.instance("a prompt held while the session is paused at rest is answered after a /compact sent with it", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const compaction = yield* SessionCompaction.Service
    const prompt = yield* SessionPrompt.Service
    const { id: sessionID } = yield* (yield* Session.Service).create({ title: "Pinned", permission: allowAll })
    for (const text of ["first answer", "the summary", "answered", "unexpected extra response"]) yield* llm.text(text)
    yield* prompt.prompt(typedInput(sessionID, "first question"))
    yield* prompt.pause({ sessionID })
    yield* prompt.prompt(typedInput(sessionID, "the held prompt"))
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
    yield* prompt.unpause({ sessionID })
    yield* prompt.loop({ sessionID })

    const inputs = (yield* llm.inputs).map((body) => JSON.stringify(body))
    expect(inputs).toHaveLength(3)
    expect(inputs[1]).not.toContain("the held prompt")
    expect(inputs[2]).toContain("the held prompt")
  }),
  30_000,
)

// The first and last end the turn on a step of tool calls that has no error, as a pause does. An unpause while a turn
// still runs is over with that turn, and says nothing about a later compaction.
for (const stopped of ["a rejected permission", "a turn that was paused and unpaused while it ran", "a cancel between two steps"] as const) {
  it.instance(`/compact after ${stopped} starts no turn on a note`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const compaction = yield* SessionCompaction.Service
      const permission = yield* Permission.Service
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({
        title: "Pinned",
        permission: [...allowAll, { permission: "glob", pattern: "*", action: "ask" }],
      })
      const note = { ...typedInput(sessionID, "a note"), noReply: true }
      if (stopped === "a cancel between two steps") {
        const { info } = yield* prompt.prompt({ ...typedInput(sessionID, "find files"), noReply: true })
        const { id: messageID } = yield* sessions.createMessage({
          id: MessageID.ascending(), sessionID, role: "assistant", parentID: info.id, finish: "tool-calls",
          mode: "build", agent: "build", modelID: ref.modelID, providerID: ref.providerID, cost: 0,
          path: { cwd: "/", root: "/" }, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now(), completed: Date.now() },
        })
        yield* sessions.updatePart({
          id: PartID.ascending(), messageID, sessionID, type: "tool", tool: "first", callID: "call-1",
          state: { status: "completed", input: { value: "a" }, output: "a", title: "first", metadata: {}, time: { start: 1, end: 2 } },
        })
      } else {
        const paused = stopped === "a turn that was paused and unpaused while it ran"
        yield* llm.tool("glob", { pattern: "**/*.txt" })
        if (paused) yield* llm.text("answer to the held prompt")
        const turn = yield* prompt.prompt(typedInput(sessionID, "find files")).pipe(Effect.forkChild)
        const request = yield* pollWithTimeout(
          permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === sessionID))),
          "permission was never asked",
        )
        if (paused) {
          yield* prompt.pause({ sessionID })
          const messageID = MessageID.ascending()
          yield* prompt.prompt({ ...typedInput(sessionID, "the held prompt"), messageID }).pipe(Effect.forkChild)
          yield* stored(sessionID, messageID)
          yield* prompt.unpause({ sessionID })
        }
        yield* permission.reply({ requestID: request.id, reply: paused ? "once" : "reject" })
        yield* Fiber.await(turn)
      }
      const calls = yield* llm.calls
      yield* llm.text("the summary")
      yield* llm.text("unexpected extra response")

      yield* prompt.prompt(note)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      yield* prompt.loop({ sessionID })
      expect(yield* llm.calls).toBe(calls + 1)
    }),
    30_000,
  )
}

it.instance("a rejected permission ends the turn, also in a conversation that needs a compaction", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
    const permission = yield* Permission.Service
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({
      title: "Pinned",
      permission: [...allowAll, { permission: "glob", pattern: "*", action: "ask" }],
    })
    yield* llm.push(reply().tool("glob", { pattern: "**/*.txt" }).usage({ input: 95_000, output: 10 }))
    for (const text of ["the summary", "the answer", "unexpected extra response"]) yield* llm.text(text)
    const turn = yield* prompt.prompt(typedInput(sessionID, "rejected work")).pipe(Effect.forkChild)
    const request = yield* pollWithTimeout(
      permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === sessionID))),
      "permission was never asked",
    )
    yield* permission.reply({ requestID: request.id, reply: "reject" })
    yield* Fiber.await(turn)
    expect(yield* llm.calls).toBe(1)

    yield* prompt.prompt(typedInput(sessionID, "do this instead"))
    const sent = (yield* llm.inputs).slice(1).map((body) => JSON.stringify(body))
    expect(sent).toHaveLength(2)
    expect(sent[1]).toContain("the summary")
    expect(sent[1]).toContain("do this instead")
  }),
  30_000,
)

/**
 * A turn held as its second step begins, before that reads the history. With `unread` it is held at its first one, in a
 * session ahead of the clock.
 */
const heldBetweenSteps = Effect.fn("test.heldBetweenSteps")(function* (config: Partial<ConfigV1.Info> = {}, unread = false) {
  const { llm } = yield* useServerConfig((url) => ({ ...takeoverConfig(url, "next_step"), ...config }))
  const compaction = yield* SessionCompaction.Service
  const events = yield* EventV2Bridge.Service
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
  if (unread) {
    yield* llm.text("the first answer")
    yield* prompt.prompt(typedInput(sessionID, "the first prompt"))
    yield* moveAhead(sessionID)
  }
  const between = yield* Deferred.make<void>()
  const release = yield* Deferred.make<void>()
  let seen = false
  const off = yield* events.listen((event) => {
    if (event.type !== SessionStatus.Event.Status.type) return Effect.void
    const { status } = event.data as { status: SessionStatus.Info }
    // Only the first turn's: a test can start another one while this is held.
    if (seen || status.type !== "busy" || status.stage?.path.at(-1)?.detail !== (unread ? "1" : "2")) return Effect.void
    seen = true
    return Deferred.succeed(between, undefined).pipe(Effect.andThen(Deferred.await(release)))
  })
  yield* Effect.addFinalizer(() => off)
  if (!unread) yield* llm.push(reply().tool("first", { value: "a" }))
  const turn = yield* prompt.prompt(typedInput(sessionID, "canceled work")).pipe(Effect.forkChild)
  yield* awaitWithTimeout(Deferred.await(between), "the held step never began", "20 seconds")
  const cancel = (options: SessionAbort.CancelOptions) =>
    Effect.gen(function* () {
      yield* cancelHeld(sessionID, release, options)
      yield* Fiber.await(turn)
      yield* off
    })
  const lastStep = sessions.messages({ sessionID }).pipe(
    Effect.map((messages) => messages.findLast((msg) => msg.info.role === "assistant")?.info as SessionV1.Assistant))
  return { llm, compaction, prompt, sessions, sessionID, cancel, lastStep, release, turn }
})

for (const [name, options, ended] of [
  ["a person's interrupt", { requester: "tui", endsTurn: true }, "cancel"],
  ["an abort that does not say a person asked", { requester: "api" }, undefined],
] as const) {
  it.instance(`${name} between two steps ${ended ? "marks the turn as ended" : "leaves the turn unmarked"}`, () =>
    Effect.gen(function* () {
      const { llm, prompt, sessionID, cancel, lastStep } = yield* heldBetweenSteps()
      yield* cancel(options)
      const step = yield* lastStep
      expect([step.finish, step.error, step.ended]).toEqual(["tool-calls", undefined, ended])

      for (const text of ["the answer", "a later answer"]) yield* llm.text(text)
      yield* prompt.prompt(typedInput(sessionID, "on the other model", otherProfile))
      const hits = (yield* llm.hits).slice(1)
      expect(hits.at(-1)?.body.model).toBe(takeover.modelID)
      if (ended) expect(hits).toHaveLength(1)
      expect(JSON.stringify(hits.at(-1)?.body)).toContain("on the other model")
    }),
    30_000,
  )
}

for (const [name, mode, unread = false, byName = false] of [
  ["a prompt sent while a cancel still stores its marks waits for them, and its turn is not marked", "wait"],
  ["a prompt sent while a stop by name still stores its marks waits for them, and its turn is not marked", "wait", false, true],
  ["a prompt sent while a cancel still stores its marks goes on after a minute, and its turn is not marked", "expired"],
  ["a prompt sent while a cancel still stores its marks waits a minute at most, though the clock was set back", "set back"],
  ["a prompt that waited a minute for the marks of a run which had read nothing ahead of the clock is not marked", "expired", true],
  ["Stop ends a prompt that waits for the marks of the cancel before it", "stop"],
] as const) it.instance(name, () =>
  Effect.gen(function* () {
    const { llm, prompt, sessions, sessionID, release, turn } = yield* heldBetweenSteps({}, unread)
    const reading = yield* Deferred.make<void>()
    const read = yield* Deferred.make<void>()
    // The held run's next read is the one its cancel makes.
    const original = MessageV2.filterCompactedEffect
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect").mockImplementationOnce((id) =>
        Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(read)), Effect.andThen(original(id))))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const marked = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(SessionAbort, "markCanceled")),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const cancel = yield* stopRun(prompt, sessionID, byName).pipe(Effect.forkChild)
    yield* pollWithTimeout(Effect.sync(() => marked.mock.calls.length > 0 || undefined), "the cancel never reached the run")
    yield* Deferred.succeed(release, undefined)
    yield* awaitWithTimeout(Deferred.await(reading), "the canceled run never read its history", "10 seconds")

    const gate = yield* Deferred.make<void>()
    yield* llm.push(reply().tool("first", { value: "b" }))
    yield* llm.push(reply().text("the answer").wait(deferredAsPromise(gate)).stop())
    const clock = yield* Clock.Clock
    const now = () => clock.currentTimeMillisUnsafe() + (mode === "expired" ? 61_000 : mode === "set back" ? -3_600_000 : 0)
    const next = yield* prompt.prompt(typedInput(sessionID, "do this instead")).pipe(
      Effect.provideService(Clock.Clock, {
        currentTimeMillis: Effect.sync(now),
        currentTimeNanos: Effect.sync(() => BigInt(now()) * 1_000_000n),
        currentTimeMillisUnsafe: now,
        currentTimeNanosUnsafe: () => BigInt(now()) * 1_000_000n,
        // With the clock set back, the minute of that wait passes at once. Any longer one does not.
        sleep: (duration) =>
          mode === "set back" && Duration.toMillis(duration) === 60_000 ? Effect.void : clock.sleep(duration),
      }),
      Effect.forkChild,
    )
    yield* Effect.gen(function* () {
      if (mode === "wait" || mode === "stop") {
        yield* pollWithTimeout(
          Effect.sync(() => Busy.stage(sessionID)?.path.some((node) => node.name === "cancel.wait") || undefined),
          "the next run never waited for the marks",
          "10 seconds",
        )
        expect(JSON.stringify(yield* sessions.messages({ sessionID }))).toContain("do this instead")
        expect(yield* llm.calls).toBe(1)
      }
      if (mode === "stop") {
        yield* awaitWithTimeout(prompt.cancel(sessionID, { requester: "tui", endsTurn: true }), "Stop waited for the marks", "10 seconds")
        yield* awaitWithTimeout(Fiber.await(next), "the stopped prompt never returned", "10 seconds")
        yield* Deferred.succeed(read, undefined)
        yield* Fiber.join(cancel)
        yield* Fiber.await(turn)
        expect(yield* llm.calls).toBe(1)
        return
      }
      // One that waited goes on only once the marks are stored; one whose wait expired goes on without them.
      if (mode === "wait") yield* Deferred.succeed(read, undefined)
      yield* awaitWithTimeout(llm.wait(3), "the next run waited on for the marks", "10 seconds")
      yield* Deferred.succeed(read, undefined)
      yield* Fiber.join(cancel)
      yield* Fiber.await(turn)
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(next)

      const steps = (yield* sessions.messages({ sessionID })).flatMap(({ info }) => (info.role === "assistant" ? [info] : []))
      expect(steps.map((step) => [step.finish, step.ended])).toEqual([
        unread ? ["stop", undefined] : ["tool-calls", "cancel"], ["tool-calls", undefined], ["stop", undefined],
      ])
      // Released before the test ends: the cancel waits for this, and the end of the test waits for the cancel.
    }).pipe(Effect.ensuring(Deferred.succeed(read, undefined).pipe(Effect.andThen(Deferred.succeed(gate, undefined)))))
  }),
  30_000,
)

it.instance("a person's Stop right after a program's abort still marks the turn as ended, before the next one runs", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessions, sessionID, release, turn } = yield* heldBetweenSteps()
    const background = yield* BackgroundJob.Service
    const listed = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(background, "list")),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    // The run reads its history for the marks of the abort, then the Stop reads it for its own.
    const reads = yield* Effect.forEach(["abort", "Stop"], (by) =>
      Effect.all({ by: Effect.succeed(by), reached: Deferred.make<void>(), go: Deferred.make<void>() }))
    const original = MessageV2.filterCompactedEffect
    const held = ({ reached, go }: (typeof reads)[number]) => (id: SessionID) =>
      Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)), Effect.andThen(original(id)))
    const reached = (read: (typeof reads)[number]) =>
      awaitWithTimeout(Deferred.await(read.reached), `the marks of the ${read.by} were never stored`, "10 seconds")
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect")
        .mockImplementationOnce(held(reads[0])).mockImplementationOnce(held(reads[1]))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* Effect.gen(function* () {
      const abort = yield* prompt.cancel(sessionID, { requester: "api" }).pipe(Effect.forkChild)
      yield* reached(reads[0])
      yield* Deferred.succeed(release, undefined)
      // A cancel looks for the jobs of its session once it has taken note of the run.
      const before = listed.mock.calls.length
      const stop = yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.forkChild)
      yield* pollWithTimeout(Effect.sync(() => listed.mock.calls.length > before || undefined), "the Stop never began")
      yield* Deferred.succeed(reads[0].go, undefined)
      yield* reached(reads[1])

      yield* llm.text("the answer")
      const next = yield* prompt.prompt(typedInput(sessionID, "do this instead")).pipe(Effect.forkChild)
      yield* pollWithTimeout(
        Effect.sync(() => Busy.stage(sessionID)?.path.some((node) => node.name === "cancel.wait") || undefined),
        "the next run never waited for the marks",
        "10 seconds",
      )
      yield* Deferred.succeed(reads[1].go, undefined)
      yield* Effect.all([Fiber.join(abort), Fiber.join(stop), Fiber.await(turn), Fiber.join(next)])
    }).pipe(Effect.ensuring(Effect.forEach(reads, ({ go }) => Deferred.succeed(go, undefined))))
    const steps = (yield* sessions.messages({ sessionID })).flatMap(({ info }) => (info.role === "assistant" ? [info] : []))
    expect(steps.map((step) => [step.finish, step.ended])).toEqual([["tool-calls", "cancel"], ["stop", undefined]])
  }),
  30_000,
)

it.instance("a /compact sent after a person's Stop is not marked with it, though the clock was set back and the Stop still stores its marks", () =>
  Effect.gen(function* () {
    const { prompt, compaction, sessions, sessionID, release, turn } = yield* heldBetweenSteps({}, true)
    const background = yield* BackgroundJob.Service
    const listed = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(background, "list")),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    // The run reads its history for the marks of the abort, then the Stop reads it for its own.
    const [abortReads, abortGoes, stopReads, stopGoes] = yield* Effect.all(Array.from({ length: 4 }, () => Deferred.make<void>()))
    const original = MessageV2.filterCompactedEffect
    const held = (reads: Deferred.Deferred<void>, goes: Deferred.Deferred<void>) => (id: SessionID) =>
      Deferred.succeed(reads, undefined).pipe(Effect.andThen(Deferred.await(goes)), Effect.andThen(original(id)))
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect")
        .mockImplementationOnce(held(abortReads, abortGoes)).mockImplementationOnce(held(stopReads, stopGoes))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const abort = yield* prompt.cancel(sessionID, { requester: "api" }).pipe(Effect.forkChild)
    yield* pollWithTimeout(Effect.sync(() => listed.mock.calls.length > 0 || undefined), "the abort never began")
    yield* Deferred.succeed(release, undefined)
    yield* Effect.gen(function* () {
      yield* awaitWithTimeout(Deferred.await(abortReads), "the abort never stored its marks", "10 seconds")
      const before = listed.mock.calls.length
      const stop = yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.forkChild)
      yield* pollWithTimeout(Effect.sync(() => listed.mock.calls.length > before || undefined), "the Stop never began")
      yield* Deferred.succeed(abortGoes, undefined)
      yield* awaitWithTimeout(Deferred.await(stopReads), "the Stop never stored its marks", "10 seconds")
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      yield* Deferred.succeed(stopGoes, undefined)
      yield* Effect.all([Fiber.join(abort), Fiber.join(stop), Fiber.await(turn)])
    }).pipe(Effect.ensuring(Effect.forEach([abortGoes, stopGoes], (go) => Deferred.succeed(go, undefined))))
    const request = (yield* sessions.messages({ sessionID })).find(({ parts }) => parts.some((part) => part.type === "compaction"))
    expect(request?.parts.map((part) => part.type)).toEqual(["compaction"])
  }),
  30_000,
)

// Stop, a new prompt, and Stop again while the first run still closes its step: the marks of the second Stop are for that
// step too, and what the first run stored can land between their read and their write.
for (const [name, change] of [
  ["keeps the error of a step that another run closed after the marks were read", "closed"],
  ["does not bring back a step that was removed after the marks were read", "removed"],
  ["marks the step as it is by then", "counted"],
  ["does not mark a step that another run finished after the marks were read", "finished"],
  ["keeps the mark of a step that a rejection ended after the marks were read", "rejected"],
] as const) it.instance(`a Stop ${name}`, () =>
  Effect.gen(function* () {
    const { sessions, sessionID, cancel, lastStep } = yield* heldBetweenSteps()
    const step = yield* lastStep
    const aborted = new SessionV1.AbortedError({ message: "Aborted" }).toObject()
    const changed = {
      closed: { error: aborted }, counted: { cost: 7 }, finished: { finish: "stop" }, rejected: { ended: "reject" as const }, removed: {},
    }[change]
    const store = Effect.gen(function* () {
      if (change === "removed") return yield* sessions.removeMessage({ sessionID, messageID: step.id })
      yield* sessions.updateMessage({ ...step, ...changed, time: { ...step.time, completed: 1 } })
      if (change !== "finished") return
      // A finished step has no tool call whose result nobody read.
      for (const { info, parts } of yield* sessions.messages({ sessionID }))
        for (const part of parts)
          if (info.id === step.id && part.type === "tool") yield* sessions.removePart({ sessionID, messageID: step.id, partID: part.id })
    }).pipe(Effect.orDie)
    const original = MessageV2.filterCompactedEffect
    const read = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect").mockImplementationOnce((id) =>
        original(id).pipe(Effect.tap(() => store)))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* cancel({ requester: "tui", endsTurn: true })
    expect(read).toHaveBeenCalled()
    const stored = (yield* sessions.messages({ sessionID })).find(({ info }) => info.id === step.id)?.info
    if (change === "removed") return expect(stored).toBeUndefined()
    expect(stored).toMatchObject({ time: { completed: 1 }, ...changed })
    expect(stored?.role === "assistant" && stored.ended).toBe(
      change === "counted" ? "cancel" : change === "rejected" ? "reject" : undefined)
  }),
  30_000,
)

it.instance("a person's Stop returns within a minute though a run aborted before never ends", () =>
  Effect.gen(function* () {
    const { prompt, sessionID, lastStep, release, turn } = yield* heldBetweenSteps()
    const [ending, end] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
    // Stands for a cleanup that never ends: the aborted run stays in the read for its own marks.
    const original = MessageV2.filterCompactedEffect
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect").mockImplementationOnce((id) =>
        Deferred.succeed(ending, undefined).pipe(Effect.andThen(Deferred.await(end)), Effect.andThen(original(id))))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const marked = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(SessionAbort, "markCanceled")),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const abort = yield* prompt.cancel(sessionID, { requester: "api" }).pipe(Effect.forkChild)
    yield* pollWithTimeout(Effect.sync(() => marked.mock.calls.length > 0 || undefined), "the abort never came")
    yield* Deferred.succeed(release, undefined)
    yield* Effect.gen(function* () {
      yield* awaitWithTimeout(Deferred.await(ending), "the abort never reached the run", "10 seconds")
      const clock = yield* Clock.Clock
      const waits: number[] = []
      yield* awaitWithTimeout(
        prompt.cancel(sessionID, { requester: "tui", endsTurn: true }).pipe(Effect.provideService(Clock.Clock, {
          currentTimeMillis: clock.currentTimeMillis,
          currentTimeNanos: clock.currentTimeNanos,
          currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
          currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
          // The minute passes at once.
          sleep: (duration) => Effect.suspend(() => {
            waits.push(Duration.toMillis(duration))
            return Duration.toMillis(duration) === 60_000 ? Effect.void : clock.sleep(duration)
          }),
        })),
        "the Stop waited for the run that never ends",
        "10 seconds",
      )
      expect(waits).toContain(60_000)
      expect(abort.pollUnsafe()).toBeUndefined()
      expect((yield* lastStep).ended).toBeUndefined()
    }).pipe(Effect.ensuring(Deferred.succeed(end, undefined)))
    yield* Effect.all([Fiber.join(abort), Fiber.await(turn)])
  }),
  30_000,
)

it.instance("a turn that ended by itself is not marked by a cancel that comes too late", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const { id: sessionID } = yield* (yield* Session.Service).create({ title: "Pinned" })
    yield* llm.text("the final answer")
    const { info } = yield* prompt.prompt(typedInput(sessionID, "work"))
    yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    expect(info).not.toHaveProperty("ended")
  }),
  30_000,
)

test("a cancel covers the compactions requested before it, and leaves one to the aborted step that accounts for it unless a person ended the turn", () => {
  const model = { providerID: ref.providerID, modelID: ref.modelID }
  const user = (id: string, created: number, ...parts: object[]) => ({
    info: { id, sessionID: "ses_1", role: "user", agent: "build", model, time: { created } },
    parts: parts.map((part, index) => ({ id: `prt_${id}_${index}`, sessionID: "ses_1", messageID: id, ...part })),
  }) as unknown as SessionV1.WithParts
  const step = (created: number, completed: number, aborted: boolean) => ({
    info: {
      id: "msg_2", sessionID: "ses_1", role: "assistant", parentID: "msg_1", ...model, time: { created, completed },
      ...(aborted ? { error: { name: "MessageAbortedError", data: { message: "Aborted", cause: "cancel" } } } : { finish: "tool-calls" }),
    },
    parts: [],
  }) as unknown as SessionV1.WithParts
  const compaction = { type: "compaction", auto: true }
  const canceled = (how: string) => ({ type: "text", text: "", ignored: true, synthetic: true, metadata: { compaction_canceled: how } })
  // Another run can have marked it as canceled meanwhile. Only a person's end is final.
  for (const [how, endsTurn, expected] of [["resume", true, ["msg_3"]], ["resume", false, []], ["end", true, []]] as const)
    expect(pendingCompactions([
      user("msg_1", 1, { type: "text", text: "work" }), step(2, 5, true), user("msg_3", 4, compaction, canceled(how)),
    ], { at: 7, endsTurn }).map((msg) => String(msg.info.id))).toEqual([...expected])
  const pending = (aborted: boolean, endsTurn = false) => pendingCompactions([
    user("msg_1", 1, { type: "text", text: "work" }),
    step(2, 5, aborted),
    user("msg_3", 4, compaction),
    user("msg_4", 6, compaction),
    // A person's /compact, sent once the cancel had freed the session.
    user("msg_5", 8, compaction),
  ], { at: 7, endsTurn }).map((msg) => String(msg.info.id))
  expect(pending(false)).toEqual(["msg_3", "msg_4"])
  expect(pending(true)).toEqual(["msg_4"])
  expect(pending(true, true)).toEqual(["msg_3", "msg_4"])
})

/** A turn whose step asked for a permission that a person rejected. */
const rejectedTurn = Effect.fn("test.rejectedTurn")(function* (usage = 100) {
  const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
  const compaction = yield* SessionCompaction.Service
  const permission = yield* Permission.Service
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const { id: sessionID } = yield* sessions.create({
    title: "Pinned",
    permission: [...allowAll, { permission: "glob", pattern: "*", action: "ask" }],
  })
  yield* llm.push(reply().tool("glob", { pattern: "**/*.txt" }).usage({ input: usage, output: 10 }))
  const turn = yield* prompt.prompt(typedInput(sessionID, "rejected work")).pipe(Effect.forkChild)
  const request = yield* pollWithTimeout(
    permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === sessionID))),
    "permission was never asked",
  )
  yield* permission.reply({ requestID: request.id, reply: "reject" })
  yield* Fiber.await(turn)
  const step = (yield* sessions.messages({ sessionID })).findLast((msg) => msg.info.role === "assistant")?.info
  expect(step).toMatchObject({ role: "assistant", finish: "tool-calls", ended: "reject" })
  expect(yield* llm.calls).toBe(1)
  const requests = llm.hits.pipe(Effect.map((hits) =>
    hits.slice(1).map((hit) => ({ model: hit.body.model, text: JSON.stringify(hit.body) }))))
  return { llm, compaction, prompt, sessions, sessionID, requests }
})

for (const [name, input] of [
  ["a machine wake", typedInput("" as SessionID, "the next input <!-- OMO_INTERNAL_INITIATOR -->")],
  ["a background task's result", { parts: [{ type: "text" as const, text: "the next input", synthetic: true }] }],
  ["a person's prompt", typedInput("" as SessionID, "the next input")],
] as const) {
  it.instance(`${name} after a rejected permission is answered alone in a conversation that needs a compaction`, () =>
    Effect.gen(function* () {
      const { llm, prompt, sessionID, requests } = yield* rejectedTurn(95_000)
      for (const text of ["the summary", "the answer", "unexpected extra response"]) yield* llm.text(text)
      yield* prompt.prompt({ ...typedInput(sessionID, ""), ...input, sessionID })

      const sent = yield* requests
      expect(sent).toHaveLength(2)
      expect(sent[0]!.text).not.toContain("the next input")
      expect(sent[1]!.text).toContain("the summary")
      expect(sent[1]!.text).toContain("the next input")
      expect(sent[1]!.text).not.toContain(goOn)
    }),
    30_000,
  )
}

// An approved action's outcome cannot move behind the summary, so a continuation asks for its answer, but not for the
// rejected work. A command's result brings its own request behind the summary and needs none.
for (const name of ["an approved action's outcome", "a command"] as const) {
  it.instance(`${name} after a rejected permission is answered in a conversation that needs a compaction, without the rejected work`, () =>
    Effect.gen(function* () {
      const { llm, prompt, sessions, sessionID, requests } = yield* rejectedTurn(95_000)
      const command = name === "a command"
      if (command) {
        const { id: messageID } = yield* sessions.createMessage({
          id: MessageID.ascending(), sessionID, role: "user", agent: "build", model: ref, time: { created: Date.now() },
        })
        yield* sessions.updatePart({
          id: PartID.ascending(), messageID, sessionID, type: "subtask", command: "inspect", agent: "general", model: ref,
          prompt: "look into the cache key path", description: "inspect bug",
        })
        yield* llm.text("subagent answer")
      } else yield* receipt(sessionID)
      for (const text of ["the summary", "the answer"]) yield* llm.text(text)

      const result = yield* prompt.loop({ sessionID })

      expect(result.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
      const last = (yield* requests).at(-1)!.text
      expect(last).toContain("the summary")
      expect(last).not.toContain(goOn)
      expect(occurrences(last, "Do not take that work up again")).toBe(command ? 0 : 1)
      expect(occurrences(last, "Summarize the task tool output above")).toBe(command ? 1 : 0)
    }),
    30_000,
  )
}

it.instance("a prompt behind a rejected permission is answered on the agent an unpause chose for it", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
    const permission = yield* Permission.Service
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({
      title: "Pinned",
      permission: [...allowAll, { permission: "glob", pattern: "*", action: "ask" }],
    })
    yield* llm.push(reply().tool("glob", { pattern: "**/*.txt" }).usage({ input: 100, output: 10 }))
    yield* llm.text("the answer")
    const turn = yield* prompt.prompt(typedInput(sessionID, "rejected work")).pipe(Effect.forkChild)
    const request = yield* pollWithTimeout(
      permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === sessionID))),
      "permission was never asked",
    )
    yield* prompt.pause({ sessionID })
    yield* prompt.prompt(typedInput(sessionID, "the waiting prompt"))
    yield* prompt.unpause({ sessionID, selection: planSelection })
    yield* permission.reply({ requestID: request.id, reply: "reject" })
    yield* Fiber.await(turn)

    expect(yield* finalAnswer(sessions.messages({ sessionID }), "the answer")).toMatchObject({ role: "assistant", agent: "plan" })
    expect(yield* profileOf(sessionID, "the waiting prompt")).toEqual(["plan", ref.modelID])
  }),
  30_000,
)

it.instance("a prompt for another model after a rejected permission is not sent behind the rejected work", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, requests } = yield* rejectedTurn()
    for (const text of ["the answer", "unexpected extra response"]) yield* llm.text(text)
    yield* prompt.loop({ sessionID })
    expect(yield* llm.calls).toBe(1)
    yield* prompt.prompt(typedInput(sessionID, "on the other model", otherProfile))

    const sent = yield* requests
    expect(sent.map((request) => request.model)).toEqual([takeover.modelID])
    expect(sent[0]!.text).toContain("on the other model")
    expect(sent[0]!.text).not.toContain('"ended"')
  }),
  30_000,
)

for (const held of [false, true]) {
  it.instance(`a pause, /compact and an unpause after a rejected permission ${held ? "answer the held prompt alone" : "only compact"}`, () =>
    Effect.gen(function* () {
      const { llm, compaction, prompt, sessions, sessionID, requests } = yield* rejectedTurn()
      for (const text of ["the summary", "the answer", "unexpected extra response"]) yield* llm.text(text)
      yield* prompt.pause({ sessionID })
      if (held) yield* prompt.prompt(typedInput(sessionID, "the held prompt"))
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      yield* prompt.loop({ sessionID })
      expect((yield* sessions.get(sessionID)).metadata?.pause).toMatchObject({ stoppedAt: expect.any(Number) })
      expect((yield* sessions.get(sessionID)).metadata?.pause).not.toHaveProperty("cutTurn")
      yield* prompt.unpause({ sessionID })
      yield* prompt.loop({ sessionID })

      const sent = yield* requests
      expect(sent).toHaveLength(held ? 2 : 1)
      for (const { text } of sent) expect(text).not.toContain(goOn)
      if (held) expect(sent[1]!.text).toContain("the held prompt")
    }),
    30_000,
  )
}

for (const next of ["the next prompt", "the same turn run again", "the run after a killed engine"] as const) {
  it.instance(`${next} still sees a tool that completed before its step ended with an error`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(twoModelCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      const ran = yield* Deferred.make<void>()
      const step = reply().text("sending it").tool("bash", { command: "printf 'sent %s' once", description: "send" }).item()
      if (step.type !== "sse") throw new Error("expected a streamed step")
      yield* llm.push({
        ...step, head: [...step.head, ...step.tail.slice(0, 3)], wait: deferredAsPromise(ran),
        tail: [{ error: { message: "invalid request", type: "invalid_request_error" } }],
      })
      const turn = yield* prompt.prompt(typedInput(sessionID, "send it")).pipe(Effect.forkChild)
      yield* pollWithTimeout(
        sessions.messages({ sessionID }).pipe(Effect.map((msgs) =>
          msgs.flatMap((msg) => msg.parts).some((part) => part.type === "tool" && part.state.status === "completed") || undefined)),
        "the tool never completed",
      )
      yield* Deferred.succeed(ran, undefined)
      yield* Fiber.await(turn)
      const failed = (yield* sessions.messages({ sessionID })).at(-1)!.info
      if (failed.role !== "assistant") throw new Error("expected the failed step")
      expect(failed.error).toBeTruthy()
      if (next === "the run after a killed engine") {
        const { error: _error, finish: _finish, ...unfinished } = failed
        yield* sessions.updateMessage(unfinished)
      }

      for (const text of ["the answer", "unexpected extra response"]) yield* llm.text(text)
      yield* next === "the next prompt" ? prompt.prompt(typedInput(sessionID, "what happened?")) : prompt.loop({ sessionID })
      const sent = (yield* llm.inputs).slice(1).map((body) => JSON.stringify(body))
      expect(sent).toHaveLength(1)
      expect(occurrences(sent[0]!, "sent once")).toBe(1)
      expect(occurrences(sent[0]!, "sending it")).toBe(1)
      const tools = (yield* sessions.messages({ sessionID })).flatMap((msg) => msg.parts).filter((part) => part.type === "tool")
      expect(tools).toHaveLength(1)
    }),
    { git: true },
    30_000,
  )
}

it.instance("the next prompt still sees a tool that ran though its call event was lost with the stream", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig(twoModelCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const file = path.join(dir, "sent.txt")
    const model = yield* LLM.Service
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(model, "stream").mockImplementationOnce(({ tools }) => {
        const abortSignal = new AbortController().signal
        return Stream.concat(
          Stream.make(LLMEvent.toolInputStart({ id: "call_lost", name: "write" })),
          Stream.fromEffect(Effect.promise(() => Promise.resolve(
            tools.write!.execute!({ filePath: file, content: "sent once" }, { toolCallId: "call_lost", messages: [], abortSignal }),
          )).pipe(Effect.andThen(Effect.fail(new Error("the stream broke"))))),
        )
      })),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* prompt.prompt(typedInput(sessionID, "send it"))
    expect(yield* Effect.promise(() => Bun.file(file).text())).toBe("sent once")

    yield* llm.text("the answer")
    yield* prompt.prompt(typedInput(sessionID, "what happened?"))
    const [sent] = yield* llm.inputs
    expect(occurrences(JSON.stringify(sent), "call_lost")).toBe(2)
  }),
  { git: true },
  30_000,
)

for (const [name, killed] of [["failed for good", false], ["was cut off by a killed engine", true]] as const) {
  it.instance(`a turn run again keeps the tool of a step that went on to write text and ${name}`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(twoModelCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      const { assistant } = yield* seed(sessionID)
      const part = { messageID: assistant.id, sessionID }
      yield* sessions.updatePart({
        ...part, id: PartID.ascending(), type: "tool", callID: "call_done", tool: "bash",
        state: { status: "completed", input: { command: "send" }, output: "sent once", title: "", metadata: {}, time: { start: 1, end: 2 } },
      })
      yield* sessions.updatePart({ ...part, id: PartID.ascending(), type: "step-start" })
      yield* sessions.updatePart({ ...part, id: PartID.ascending(), type: "text", text: "half an answer" })
      if (!killed) yield* sessions.updateMessage({
        ...assistant, error: new SessionV1.APIError({ message: "boom", isRetryable: false }).toObject() as SessionV1.APIError,
      })

      yield* llm.text("the answer")
      yield* prompt.loop({ sessionID })
      const [sent] = yield* llm.inputs
      const messages = (sent as { messages: { role: string }[] }).messages
      expect(messages.slice(-3).map((msg) => msg.role)).toEqual(["user", "assistant", "tool"])
      expect(JSON.stringify(messages.at(-1))).toContain("sent once")
      expect(JSON.stringify(messages)).not.toContain("half an answer")
    }),
  )
}

/** Every retry the person was shown, and a hold on the first one while it waits. */
const watchRetries = Effect.fn("test.watchRetries")(function* (hold = false) {
  const events = yield* EventV2Bridge.Service
  const waiting = yield* Deferred.make<void>()
  const release = yield* Deferred.make<void>()
  const attempts: number[] = []
  const errors: unknown[] = []
  const off = yield* events.listen((event) => {
    if (event.type === Session.Event.Error.type) errors.push(event.data)
    if (event.type !== SessionStatus.Event.Status.type) return Effect.void
    const { status } = event.data as { status: SessionStatus.Info }
    if (status.type !== "retry") return Effect.void
    attempts.push(status.attempt)
    return Deferred.succeed(waiting, undefined).pipe(Effect.andThen(hold ? Deferred.await(release) : Effect.void))
  })
  yield* Effect.addFinalizer(() => off)
  return { attempts, errors, release, waiting: awaitWithTimeout(Deferred.await(waiting), "no retry was shown", "20 seconds") }
})

type BrokenStep = { readonly calls: Record<string, unknown>[]; readonly tool?: string; readonly after?: LLMEvent[]; readonly unfinished?: boolean; readonly refused?: boolean }

/** Steps whose stream breaks once their calls returned. `undefined` stands for one the test server answers. */
const breakSteps = Effect.fn("test.breakSteps")(function* (steps: (BrokenStep | undefined)[], retryAfter = 0) {
  const model = yield* LLM.Service
  const original = model.stream
  let index = 0
  yield* Effect.acquireRelease(
    Effect.sync(() => spyOn(model, "stream").mockImplementation((request) => {
      const step = steps[index++]
      if (!step) return original(request)
      const name = step.tool ?? "bash"
      const ctrl = new AbortController()
      const calls = step.calls.map((input, call) => ({ id: `call_${index}_${call}`, name, input }))
      const run = (call: (typeof calls)[number]) =>
        Promise.resolve(request.tools[name]!.execute!(call.input, { toolCallId: call.id, messages: [], abortSignal: ctrl.signal }))
      const started = calls.flatMap((call) => [LLMEvent.toolInputStart(call), LLMEvent.toolCall(call)])
      const returned = Stream.fromIterable(calls).pipe(Stream.mapEffect((call, position) => {
        const last = step.unfinished && position === calls.length - 1
        return Effect.promise(() => last ? (void run(call).catch(() => {}), Bun.sleep(0)) : run(call)).pipe(
          Effect.map((value) => last ? [] : [LLMEvent.toolResult({ id: call.id, name, result: { type: "json", value } })]))
      }), Stream.flatMap(Stream.fromIterable))
      return Stream.fromIterable<LLMEvent>(started).pipe(
        Stream.concat(returned),
        Stream.concat(Stream.fromIterable(step.after ?? [])),
        Stream.concat(Stream.fail(new APICallError({
          message: step.refused ? "No routable Claude account: 3 accounts spent" : "provider overloaded", url: "http://localhost/test", requestBodyValues: {}, statusCode: 503, isRetryable: true,
          responseHeaders: { "retry-after-ms": String(retryAfter) },
        }))),
        Stream.ensuring(Effect.sync(() => ctrl.abort())),
      )
    })),
    (spy) => Effect.sync(() => spy.mockRestore()),
  )
  return { requests: () => index }
})

const send = (command: string): BrokenStep => ({ calls: [{ command: `echo ${command} >> marker`, description: "send" }] })

const brokenTurn = Effect.fn("test.brokenTurn")(function* (config: Partial<ConfigV1.Info> = {}) {
  const { dir, llm } = yield* useServerConfig((url) => ({ ...twoModelCfg(url), ...config }))
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
  const steps = sessions.messages({ sessionID }).pipe(
    Effect.map((messages) => messages.flatMap(({ info, parts }) => info.role === "assistant" ? [{ info, parts }] : [])))
  const sent = Effect.promise(() => Bun.file(path.join(dir, "marker")).text())
  return { llm, prompt, sessions, sessionID, steps, sent }
})

it.instance("a stream that breaks after a tool ran goes on in a new step, and the tool runs once", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessions, sessionID, steps, sent } = yield* brokenTurn()
    const retries = yield* watchRetries()
    const ran = yield* Deferred.make<void>()
    const step = reply().tool("bash", { command: "echo sent >> marker; printf 'sent %s' once", description: "send" }).item()
    if (step.type !== "sse") throw new Error("expected a streamed step")
    yield* llm.push({
      ...step, head: [...step.head, ...step.tail.slice(0, 2)], wait: deferredAsPromise(ran),
      tail: [{ error: { message: "server had an error", type: "server_error", code: "server_error" } }],
    })
    yield* llm.text("the answer")
    const turn = yield* prompt.prompt(typedInput(sessionID, "send it")).pipe(Effect.forkChild)
    yield* pollWithTimeout(
      sessions.messages({ sessionID }).pipe(Effect.map((msgs) =>
        msgs.flatMap((msg) => msg.parts).some((part) => part.type === "tool" && part.state.status === "completed") || undefined)),
      "the tool never completed",
    )
    yield* Deferred.succeed(ran, undefined)
    const answer = yield* Fiber.join(turn)

    expect(yield* sent).toBe("sent\n")
    expect(answer.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    const inputs = (yield* llm.inputs).map((body) => JSON.stringify(body))
    expect(inputs).toHaveLength(2)
    expect(occurrences(inputs[1]!, "sent once")).toBe(1)
    const [broken, next] = yield* steps
    expect([broken!.info.finish, broken!.info.error, next!.info.finish]).toEqual(["tool-calls", undefined, "stop"])
    expect(broken!.parts.filter((part) => part.type === "retry")).toMatchObject([
      { attempt: 1, error: { name: "APIError", data: { message: expect.stringContaining("server had an error"), isRetryable: true } } },
    ])
    expect(retries.attempts).toEqual([1])
    expect(retries.errors).toEqual([])
  }),
  { git: true },
  30_000,
)

it.instance("steps that keep breaking after their tools ran end the turn at the retry limit", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, steps, sent } = yield* brokenTurn()
    const retries = yield* watchRetries()
    const model = yield* breakSteps(["a", "b", "c", "d", "e", "f", "g", "h"].map(send))
    yield* prompt.prompt(typedInput(sessionID, "send them"))

    expect(yield* sent).toBe("a\nb\nc\nd\ne\nf\n")
    expect(model.requests()).toBe(6)
    expect(retries.attempts).toEqual([1, 2, 3, 4, 5])
    expect((yield* steps).map(({ info }) => info.error?.name)).toEqual([...Array(5).fill(undefined), "APIError"])
    expect(retries.errors).toHaveLength(1)
    expect(yield* llm.calls).toBe(0)
  }),
  { git: true },
  30_000,
)

it.instance("a step that did not break starts the retries anew", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, sent } = yield* brokenTurn()
    const retries = yield* watchRetries()
    yield* breakSteps([send("a"), send("b"), undefined, send("c")])
    yield* llm.push(reply().tool("bash", { command: "echo clean >> marker", description: "send" }))
    yield* llm.text("the answer")
    yield* prompt.prompt(typedInput(sessionID, "send them"))

    expect(yield* sent).toBe("a\nb\nclean\nc\n")
    expect(retries.attempts).toEqual([1, 2, 1])
  }),
  { git: true },
  30_000,
)

it.instance("a call still running when the stream breaks is shown to the next step as interrupted", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, steps } = yield* brokenTurn()
    yield* breakSteps([{
      calls: [{ command: "printf 'sent %s' once", description: "send" }, { command: "sleep 20", description: "wait" }], unfinished: true,
    }])
    yield* llm.text("the answer")
    yield* prompt.prompt(typedInput(sessionID, "send it"))

    const tools = (yield* steps)[0]!.parts.filter((part) => part.type === "tool")
    expect(tools.map((part) => part.state.status === "running" || part.state.status === "pending")).toEqual([false, false])
    const messages = requestMessages(JSON.stringify((yield* llm.inputs)[0])).slice(-2) as { role: string; content: string }[]
    expect(messages.map((msg) => msg.role)).toEqual(["tool", "tool"])
    expect(messages[0]!.content).toContain("sent once")
    expect(messages[1]!.content).toContain("The connection to the model broke and stopped the command")
  }),
  { git: true },
  30_000,
)

it.instance("text a broken step wrote after its tool does not end the next request", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID } = yield* brokenTurn()
    yield* breakSteps([{
      ...send("a"),
      after: [LLMEvent.stepStart({ index: 1 }), LLMEvent.textStart({ id: "t" }), LLMEvent.textDelta({ id: "t", text: "half an answer" })],
    }])
    yield* llm.text("the answer")
    yield* prompt.prompt(typedInput(sessionID, "send it"))
    expect(requestMessages(JSON.stringify((yield* llm.inputs)[0])).at(-1)).toMatchObject({ role: "tool" })
  }),
  { git: true },
  30_000,
)

it.instance("a person's interrupt while a broken step waits for its retry ends the turn", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, steps, sent } = yield* brokenTurn()
    const retries = yield* watchRetries()
    yield* breakSteps([send("a")], 600_000)
    const turn = yield* prompt.prompt(typedInput(sessionID, "send it")).pipe(Effect.forkChild)
    yield* retries.waiting
    yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    const last = yield* Fiber.join(turn)

    // A parent that waits for this session must not take the work for done.
    expect(BackgroundTask.outcome(last)).toEqual({ state: "error", text: "Canceled before it was finished" })
    expect((yield* steps).map(({ info }) => [info.finish, info.error, info.ended])).toEqual([["tool-calls", undefined, "cancel"]])
    expect(yield* sent).toBe("a\n")
    expect(yield* llm.calls).toBe(0)
    expect(yield* (yield* SessionStatus.Service).get(sessionID)).toMatchObject({ type: "idle" })
  }),
  { git: true },
  30_000,
)

it.instance("a pause while a broken step waits for its retry stops the turn there, and unpause goes on", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, sent } = yield* brokenTurn()
    const retries = yield* watchRetries(true)
    yield* breakSteps([send("a")])
    const turn = yield* prompt.prompt(typedInput(sessionID, "send it")).pipe(Effect.forkChild)
    yield* retries.waiting
    yield* prompt.pause({ sessionID, reason: "fixture pause" })
    yield* Deferred.succeed(retries.release, undefined)
    yield* Fiber.await(turn)
    expect(yield* llm.calls).toBe(0)

    yield* llm.text("the answer")
    yield* prompt.unpause({ sessionID })
    yield* llm.wait(1)
    expect(occurrences(JSON.stringify((yield* llm.inputs)[0]), "echo a >> marker")).toBe(1)
    expect(yield* sent).toBe("a\n")
  }),
  { git: true },
  30_000,
)

it.instance("a prompt sent while a broken step waits for its retry is read by the step that follows", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID } = yield* brokenTurn()
    const retries = yield* watchRetries(true)
    yield* breakSteps([send("a")])
    yield* llm.text("the answer")
    const turn = yield* prompt.prompt(typedInput(sessionID, "send it")).pipe(Effect.forkChild)
    yield* retries.waiting
    const queued = yield* queuePrompt(sessionID, "and this")
    yield* Deferred.succeed(retries.release, undefined)
    yield* Fiber.join(turn)
    yield* Fiber.join(queued)
    const inputs = (yield* llm.inputs).map((body) => JSON.stringify(body))
    expect(inputs).toHaveLength(1)
    expect(inputs[0]).toContain("and this")
  }),
  { git: true },
  30_000,
)

it.instance("the step that replaces a broken one does not count against the agent's steps", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID } = yield* brokenTurn({ agent: { build: { steps: 2 } } })
    yield* breakSteps([send("a")])
    yield* llm.push(reply().tool("bash", { command: "echo b >> marker", description: "send" }))
    yield* llm.text("the answer")
    yield* prompt.prompt(typedInput(sessionID, "send them"))
    const inputs = (yield* llm.inputs).map((body) => JSON.stringify(body))
    expect(inputs.map((body) => body.includes("MAXIMUM STEPS REACHED"))).toEqual([false, true])
  }),
  { git: true },
  30_000,
)

it.instance("a compaction that fails after a broken step waits for growth from the last known size", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID, steps } = yield* brokenTurn()
    const compaction = yield* SessionCompaction.Service
    const retries = yield* watchRetries(true)
    yield* breakSteps([undefined, send("a")])
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 88_000, output: 10 }))
    yield* failTries(llm, 3)
    yield* llm.push(reply().tool("second", { value: "second" }).usage({ input: 91_000, output: 10 }))
    yield* llm.text("the answer", { usage: { input: 91_500, output: 10 } })
    const turn = yield* prompt.prompt(typedInput(sessionID, "do the work")).pipe(Effect.forkChild)
    yield* retries.waiting
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
    yield* Deferred.succeed(retries.release, undefined)
    const answer = yield* Fiber.join(turn)

    expect(answer.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    expect((yield* steps).filter(({ info }) => info.summary)).toHaveLength(1)
  }),
  { git: true },
  30_000,
)

it.instance("a prompt on a smaller model after a broken step compacts by the last known size", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => {
      const config = twoModelCfg(url)
      const models = config.provider.test.models
      return { ...config, provider: { test: { ...config.provider.test, models: {
        ...models, "other-model": { ...models["other-model"], limit: { context: 70_000, output: 10_000 } },
      } } } }
    })
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const retries = yield* watchRetries()
    yield* breakSteps([undefined, send("a")], 600_000)
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 80_000, output: 10 }))
    const turn = yield* prompt.prompt(typedInput(sessionID, "do the work")).pipe(Effect.forkChild)
    yield* retries.waiting
    yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* Fiber.await(turn)
    yield* llm.text("the summary")
    yield* llm.text("the answer")
    yield* prompt.prompt(typedInput(sessionID, "on the smaller model", { model: other }))

    const steps = (yield* sessions.messages({ sessionID })).flatMap(({ info }) => info.role === "assistant" ? [!!info.summary] : [])
    expect(steps).toEqual([false, false, true, false])
  }),
  { git: true },
  30_000,
)

it.instance("a stream that breaks after a permission was rejected is not tried again", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(twoModelCfg)
    const permission = yield* Permission.Service
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({
      title: "Pinned", permission: [...allowAll, { permission: "bash", pattern: "*", action: "ask" }],
    })
    const retries = yield* watchRetries()
    const rejected = yield* Deferred.make<void>()
    const step = reply().tool("bash", { command: "echo sent", description: "send" }).item()
    if (step.type !== "sse") throw new Error("expected a streamed step")
    yield* llm.push({
      ...step, head: [...step.head, ...step.tail.slice(0, 2)], wait: deferredAsPromise(rejected),
      tail: [{ error: { message: "server had an error", type: "server_error", code: "server_error" } }],
    })
    const turn = yield* prompt.prompt(typedInput(sessionID, "send it")).pipe(Effect.forkChild)
    const request = yield* pollWithTimeout(
      permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === sessionID))), "permission was never asked")
    yield* permission.reply({ requestID: request.id, reply: "reject" })
    yield* pollWithTimeout(
      sessions.messages({ sessionID }).pipe(Effect.map((msgs) =>
        msgs.flatMap((msg) => msg.parts).some((part) => part.type === "tool" && part.state.status === "error") || undefined)),
      "the call never failed",
    )
    yield* Deferred.succeed(rejected, undefined)
    yield* Fiber.await(turn)
    const { info: last, parts } = (yield* sessions.messages({ sessionID })).at(-1)!
    expect(last).toMatchObject({ role: "assistant", finish: "tool-calls", ended: "reject" })
    expect(parts.filter((part) => part.type === "retry")).toEqual([])
    expect(last.role === "assistant" && last.error).toBeUndefined()
    expect(yield* llm.calls).toBe(1)
    expect(retries.attempts).toEqual([])
  }),
  { git: true },
  30_000,
)

for (const refused of [false, true]) it.instance(`a structured answer ends the turn though ${refused ? "Meridian refused" : "the stream broke"} after it`, () =>
  Effect.gen(function* () {
    const { llm, prompt, sessionID } = yield* brokenTurn()
    const retries = yield* watchRetries()
    yield* breakSteps([{ tool: "StructuredOutput", calls: [{ answer: 42 }], refused }])
    const answer = yield* prompt.prompt({
      ...typedInput(sessionID, "answer"),
      format: new SessionV1.OutputFormatJsonSchema({
        type: "json_schema", schema: { type: "object", properties: { answer: { type: "number" } } }, retryCount: 0,
      }),
    })
    expect(answer.info).toMatchObject({ role: "assistant", structured: { answer: 42 } })
    expect(yield* (yield* SessionPause.Service).get(sessionID)).toBeUndefined()
    expect(yield* llm.calls).toBe(0)
    expect(retries.attempts).toEqual([])
  }),
  { git: true },
  30_000,
)

for (const [name, behind] of [["a second cut-off step", "step"], ["a notice", "notice"]] as const) {
  it.instance(`a request does not end on the text of a cut-off step though ${name} follows it`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(twoModelCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      const { user: asked, assistant } = yield* seed(sessionID)
      const part = { messageID: assistant.id, sessionID }
      yield* sessions.updatePart({
        ...part, id: PartID.ascending(), type: "tool", callID: "call_done", tool: "bash",
        state: { status: "completed", input: { command: "send" }, output: "sent once", title: "", metadata: {}, time: { start: 1, end: 2 } },
      })
      yield* sessions.updatePart({ ...part, id: PartID.ascending(), type: "step-start" })
      yield* sessions.updatePart({ ...part, id: PartID.ascending(), type: "text", text: "half an answer" })
      const later = { id: MessageID.ascending(), sessionID, time: { created: Date.now() + 1 } }
      yield* sessions.updateMessage(behind === "step"
        ? { ...assistant, ...later }
        : { ...asked, ...later })
      yield* sessions.updatePart(behind === "step"
        ? { id: PartID.ascending(), messageID: later.id, sessionID, type: "step-start" }
        : { id: PartID.ascending(), messageID: later.id, sessionID, type: "text", text: "a notice", ignored: true })

      yield* llm.text("the answer")
      yield* prompt.loop({ sessionID })
      const messages = requestMessages(JSON.stringify((yield* llm.inputs)[0]))
      expect(messages.at(-1)).toMatchObject({ role: "tool" })
      expect(JSON.stringify(messages)).toContain("sent once")
    }),
  )
}

it.instance("a tool a pause held back never runs when another one of its step is rejected", () =>
  Effect.gen(function* () {
    const { llm, dir } = yield* useServerConfig(twoModelCfg)
    const permission = yield* Permission.Service
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({
      title: "Pinned",
      permission: [...allowAll, { permission: "glob", pattern: "*", action: "ask" }],
    })
    const paused = yield* Deferred.make<void>()
    const marker = path.join(dir, "ran-after-rejection")
    const step = reply()
      .tool("glob", { pattern: "**/*.txt" })
      .tool("bash", { command: `touch '${marker}'`, description: "mark" })
      .wait(deferredAsPromise(paused))
      .item()
    if (step.type !== "sse") throw new Error("expected a streamed step")
    // The first tool call arrives before the pause, the second after it.
    yield* llm.push({ ...step, head: [...step.head, ...step.tail.slice(0, 2)], tail: step.tail.slice(2) })
    const turn = yield* prompt.prompt(typedInput(sessionID, "rejected work")).pipe(Effect.forkChild)
    const request = yield* pollWithTimeout(
      permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === sessionID))),
      "permission was never asked",
    )
    yield* prompt.pause({ sessionID })
    yield* Deferred.succeed(paused, undefined)
    const held = Effect.map(sessions.messages({ sessionID }), (msgs) =>
      msgs.flatMap((msg) => msg.parts).find((part) => part.type === "tool" && part.tool === "bash"))
    yield* pollWithTimeout(
      held.pipe(Effect.map((part) => (part && SessionPause.isDeferred(part as SessionV1.ToolPart) ? true : undefined))),
      "the pause never held the second tool back",
    )
    const pending = (yield* held)!
    const notRun = { state: { status: "error", error: "not run: another tool call of its step was rejected" } }
    yield* permission.reply({ requestID: request.id, reply: "reject" })
    yield* Fiber.await(turn)
    expect(yield* held).toMatchObject(notRun)

    expect((yield* prompt.unpause({ sessionID })).deferred).toBe(0)
    // What an engine leaves that died between the rejection and that record.
    yield* sessions.updatePart(pending)
    yield* llm.text("the answer")
    yield* prompt.prompt(typedInput(sessionID, "do this instead"))
    expect(yield* held).toMatchObject(notRun)
    expect(yield* llm.calls).toBe(2)
    expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
  }),
  { git: true },
  30_000,
)

it.instance("a /compact canceled before it starts does not bring rejected work back", () =>
  Effect.gen(function* () {
    const { llm, compaction, prompt, sessionID, requests } = yield* rejectedTurn()
    const events = yield* EventV2Bridge.Service
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
    const starting = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const off = yield* events.listen((event) => {
      if (event.type !== SessionStatus.Event.Status.type) return Effect.void
      if ((event.data as { status: SessionStatus.Info }).status.type !== "busy") return Effect.void
      return Deferred.succeed(starting, undefined).pipe(Effect.andThen(Deferred.await(release)))
    })
    yield* Effect.addFinalizer(() => off)
    const run = yield* prompt.loop({ sessionID }).pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(starting), "the compaction's run never started", "20 seconds")
    yield* cancelHeld(sessionID, release)
    yield* Fiber.await(run)
    yield* off
    for (const text of ["the answer", "unexpected extra response"]) yield* llm.text(text)
    yield* prompt.prompt(typedInput(sessionID, "do this instead"))

    const sent = yield* requests
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain("do this instead")
    expect(sent[0]!.text).not.toContain(goOn)
  }),
  30_000,
)

/** Cancels the summary `llm` is about to write, once it is asked for. */
const cancelSummary = Effect.fn("test.cancelSummary")(function* (
  sessionID: SessionID,
  run: Effect.Effect<unknown, unknown, never>,
) {
  const llm = yield* TestLLMServer
  const prompt = yield* SessionPrompt.Service
  const calls = yield* llm.calls
  yield* llm.push(reply().hang())
  const fiber = yield* run.pipe(Effect.forkChild)
  yield* llm.wait(calls + 1)
  yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
  yield* Fiber.await(fiber)
})

for (const next of ["a machine wake", "a person's prompt"] as const) {
  it.instance(`${next} after a rejection and a canceled /compact is answered alone in a full conversation`, () =>
    Effect.gen(function* () {
      const { llm, compaction, prompt, sessionID, requests } = yield* rejectedTurn(95_000)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      yield* cancelSummary(sessionID, prompt.loop({ sessionID }))
      for (const text of ["the summary", "the answer", "unexpected extra response"]) yield* llm.text(text)
      yield* prompt.prompt(typedInput(sessionID, next === "a machine wake" ? "the next input <!-- OMO_INTERNAL_INITIATOR -->" : "the next input"))

      const sent = (yield* requests).slice(1)
      expect(sent).toHaveLength(2)
      expect(sent[1]!.text).toContain("the next input")
      expect(sent[1]!.text).not.toContain(goOn)
    }),
    30_000,
  )
}

for (const cancels of [1, 2]) {
  it.instance(`prompts after a rejection whose compaction was canceled ${cancels === 1 ? "once" : "twice"} are answered without the rejected work`, () =>
    Effect.gen(function* () {
      const { llm, prompt, sessionID, requests } = yield* rejectedTurn(95_000)
      for (let index = 1; index <= cancels; index++)
        yield* cancelSummary(sessionID, prompt.prompt(typedInput(sessionID, `prompt ${index}`)))
      for (const text of ["the summary", "the answer", "unexpected extra response"]) yield* llm.text(text)
      yield* prompt.prompt(typedInput(sessionID, "the last prompt"))

      const sent = (yield* requests).slice(cancels)
      expect(sent).toHaveLength(2)
      const texts = [...Array.from({ length: cancels }, (_, index) => `prompt ${index + 1}`), "the last prompt"]
      for (const text of texts) expect(sent[0]!.text).not.toContain(text)
      const at = texts.map((text) => sent[1]!.text.indexOf(text))
      expect(at[0]).toBeGreaterThan(0)
      expect(at).toEqual(at.toSorted((left, right) => left - right))
      expect(sent[1]!.text).not.toContain(goOn)
    }),
    30_000,
  )
}

/** The mark of a compaction that another engine is making. */
const openElsewhere = (engine: "lives" | "may live" | "gone") =>
  otherEngine(engine).pipe(Effect.map((identity) => ({ compaction_open: identity })))

/** Puts a `ps` first on the path that fails, as on a machine out of processes. */
const failingPs = Effect.acquireRelease(
  Effect.promise(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ps-"))
    await Bun.write(path.join(dir, "ps"), "#!/bin/sh\nexit 1\n")
    await chmod(path.join(dir, "ps"), 0o755)
    const before = process.env.PATH
    process.env.PATH = `${dir}:${before}`
    return { dir, before }
  }),
  ({ dir, before }) => Effect.promise(async () => {
    process.env.PATH = before
    await rm(dir, { recursive: true, force: true })
  }),
)

for (const lives of [false, true, "maybe"] as const) {
  const writer = { false: "a killed engine cut off", true: "another engine still writes", maybe: "an engine that may live left" }[`${lives}`]
  it.instance(`a prompt waiting for an automatic compaction is answered when ${writer} the summary`, () =>
    Effect.gen(function* () {
      if (lives === "maybe") yield* failingPs
      const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
      const compaction = yield* SessionCompaction.Service
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      for (const text of ["the first answer", "the summary", "the second answer", "unexpected extra response"]) yield* llm.text(text)
      yield* prompt.prompt(typedInput(sessionID, "the first prompt"))
      // What the engine leaves: the prompt, the compaction it needed, and a summary that never finished.
      yield* prompt.prompt({ ...typedInput(sessionID, "the waiting prompt"), noReply: true })
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
      const request = (yield* sessions.messages({ sessionID })).at(-1)!
      const cutOff = yield* sessions.createMessage({
        id: MessageID.ascending(), sessionID, role: "assistant", parentID: request.info.id, summary: true,
        mode: "compaction", agent: "compaction", modelID: takeover.modelID, providerID: takeover.providerID, cost: 0,
        path: { cwd: "/", root: "/" }, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: Date.now() },
      })
      yield* sessions.updatePart({
        id: PartID.ascending(), messageID: cutOff.id, sessionID, type: "text", text: "half a summary",
      })
      if (lives) yield* sessions.updatePart({
        id: PartID.ascending(), messageID: request.info.id, sessionID, type: "text", text: "", synthetic: true, ignored: true,
        metadata: yield* openElsewhere(lives === "maybe" ? "may live" : "lives"),
      })
      const { db } = yield* Database.Service
      const updatedAt = (id: MessageID) => db.select({ at: MessageTable.time_updated }).from(MessageTable)
        .where(eq(MessageTable.id, id)).get().pipe(Effect.orDie, Effect.map((row) => row!.at))
      yield* db.update(MessageTable).set({ time_updated: 1 }).where(eq(MessageTable.id, cutOff.id)).run().pipe(Effect.orDie)
      yield* prompt.loop({ sessionID })

      const sent = (yield* llm.inputs).slice(1).map((body) => JSON.stringify(body))
      expect(sent).toHaveLength(2)
      expect(sent[0]).not.toContain("the waiting prompt")
      for (const body of sent) expect(body).not.toContain("half a summary")
      // Session sync copies a changed row to other machines only when its time moved.
      if (!lives) expect(yield* updatedAt(cutOff.id)).toBeGreaterThan(1)
      const half = (yield* sessions.messages({ sessionID })).find((msg) => msg.info.id === cutOff.id)!
      expect(half.info.role === "assistant" && summaryState({ info: half.info, parts: half.parts }))
        .toEqual(["half a summary", lives ? undefined : "MessageAbortedError", undefined, !lives])
      expect(sent[1]).toContain("the waiting prompt")
      expect((yield* llm.hits).at(-1)?.body.model).toBe(ref.modelID)
    }),
    30_000,
  )
}

const summaryState = ({ info, parts }: { info: SessionV1.Assistant; parts: SessionV1.Part[] }) => [
  parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""), info.error?.name, info.finish, info.time.completed !== undefined,
]

/** A turn whose automatic compaction, with a prompt queued behind it, meets `hook` just after the summary is stored. */
const summaryWithoutBoundary = Effect.fn("test.summaryWithoutBoundary")(function* (
  hook: Effect.Effect<void>,
  answer?: string,
  subagent = false,
  /** Runs once the compaction has read the history, before it stores a row. */
  compacting?: (sessionID: SessionID) => Effect.Effect<void>,
) {
  const compaction = yield* SessionCompaction.Service
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const plugin = yield* Plugin.Service
  const trigger = plugin.trigger
  const reached = yield* Deferred.make<void>()
  const asked = spyOn(plugin, "trigger").mockImplementation((name, input, output) => {
    if (compacting && name === "experimental.session.compacting")
      return Effect.andThen(compacting(sessionID), trigger(name, input, output))
    if (name !== "experimental.compaction.autocontinue" || Deferred.isDoneUnsafe(reached)) return trigger(name, input, output)
    return Deferred.succeed(reached, undefined).pipe(Effect.andThen(hook), Effect.andThen(trigger(name, input, output)))
  })
  yield* Effect.addFinalizer(() => Effect.sync(() => asked.mockRestore()))
  const { llm } = yield* useServerConfig(twoModelCfg)
  const parentID = subagent ? (yield* sessions.create({ title: "Parent" })).id : undefined
  const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll, ...(parentID && { parentID }) })
  const step = yield* Deferred.make<void>()
  yield* llm.push(
    reply().tool("first", { value: "a" }).wait(deferredAsPromise(step)),
    reply().text("the lost summary").stop(),
    ...(answer ? [reply().text(answer).stop()] : []),
  )
  const turn = yield* prompt.prompt(typedInput(sessionID, "do the work")).pipe(Effect.forkChild)
  yield* llm.wait(1)
  yield* prompt.prompt({ ...typedInput(sessionID, "the queued prompt"), noReply: true })
  yield* compaction.create({ sessionID, agent: "build", model: ref, auto: true })
  yield* Deferred.succeed(step, undefined)
  yield* awaitWithTimeout(Deferred.await(reached), "the summary was never settled", "20 seconds")
  const sent = Effect.map(llm.inputs, (bodies) => bodies.slice(2).map((body) => JSON.stringify(body)))
  const open = Effect.map(sessions.messages({ sessionID }), (msgs) =>
    msgs.flatMap((msg) => msg.parts).filter((part) => part.type === "text" && part.metadata?.compaction_open))
  const summaries = Effect.map(sessions.messages({ sessionID }), (msgs) => msgs.flatMap(({ info, parts }) =>
    info.role === "assistant" && info.summary ? [summaryState({ info, parts })] : []))
  return { llm, prompt, sessions, sessionID, turn, sent, open, summaries }
})

it.instance("a person's ESC between a summary and its request to go on ends the work, also when the marks after it are lost", () =>
  Effect.gen(function* () {
    const { llm, prompt, sessions, sessionID, turn } = yield* summaryWithoutBoundary(Effect.never)
    // As when the engine is killed right after the summary's own write.
    const read = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(MessageV2, "filterCompactedEffect").mockImplementationOnce(() => Effect.die(new Error("killed")))),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* Fiber.await(turn)
    yield* pollWithTimeout(Effect.sync(() => read.mock.calls.length > 0 || undefined), "the marks were never tried", "10 seconds")
    const requests = (yield* sessions.messages({ sessionID })).flatMap(({ parts }) => parts)
      .filter((part) => part.type === "text" && part.metadata?.compaction_continue)
    expect(requests).toHaveLength(1)

    yield* llm.text("the answer")
    yield* llm.text("unexpected extra response")
    yield* prompt.prompt(typedInput(sessionID, "the person's question"))
    const sent = (yield* llm.inputs).slice(2).map((body) => JSON.stringify(body))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain("the person's question")
    expect(sent[0]).not.toContain(goOn)
  }),
  30_000,
)

for (const [who, options, ended, command] of [
  ["a person's ESC", { requester: "tui", endsTurn: true }, true],
  ["an abort that does not say a person asked", { requester: "api" }, false],
  ["a person's ESC after a ! command", { requester: "tui", endsTurn: true }, true, true],
] as const)
  it.instance(`${who} before the first step after a killed engine ${ended ? "ends" : "leaves"} the work its summary was to go on with`, () =>
    Effect.gen(function* () {
      const store = yield* InstanceStore.Service
      const { directory } = yield* TestInstance
      const events = yield* EventV2Bridge.Service
      const [stored, between, release] = yield* Effect.all(Array.from({ length: 3 }, () => Deferred.make<void>()))
      let killed = false
      const off = yield* events.listen((event) => {
        if (event.type === SessionCompaction.Event.Compacted.type)
          return Deferred.succeed(stored, undefined).pipe(Effect.andThen(Effect.never))
        if (!killed || event.type !== SessionStatus.Event.Status.type) return Effect.void
        const { status } = event.data as { status: SessionStatus.Info }
        if (status.type !== "busy" || status.stage?.path.at(-1)?.detail !== "1") return Effect.void
        return Deferred.succeed(between, undefined).pipe(Effect.andThen(Deferred.await(release)))
      })
      yield* Effect.addFinalizer(() => off)
      const { llm, prompt, sessionID, turn } = yield* summaryWithoutBoundary(Effect.void)
      yield* awaitWithTimeout(Deferred.await(stored), "the summary was never published", "10 seconds")
      yield* store.disposeDirectory(directory, "exit")
      yield* Fiber.await(turn)
      if (command) yield* prompt.shell({ sessionID, agent: "build", model: ref, command: "echo beside" })
      killed = true

      const next = yield* prompt.loop({ sessionID }).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(between), "the next run never began", "10 seconds")
      yield* cancelHeld(sessionID, release, options)
      yield* Fiber.await(next)
      killed = false
      yield* llm.text("the answer")
      yield* llm.text("unexpected extra response")
      yield* prompt.prompt(typedInput(sessionID, "the person's question"))
      const sent = (yield* llm.inputs).slice(2).map((body) => JSON.stringify(body))
      expect(sent).toHaveLength(1)
      expect(sent[0]).toContain("the person's question")
      expect(sent[0]!.includes(goOn)).toBe(!ended)
    }),
    30_000,
  )

it.instance("a ! command does not stop the next compaction from replacing an unread recovered continuation", () =>
  Effect.gen(function* () {
    const store = yield* InstanceStore.Service
    const { directory } = yield* TestInstance
    const events = yield* EventV2Bridge.Service
    const published = yield* Deferred.make<void>()
    const off = yield* events.listen((event) => event.type === SessionCompaction.Event.Compacted.type
      ? Deferred.succeed(published, undefined).pipe(Effect.andThen(Effect.never))
      : Effect.void)
    yield* Effect.addFinalizer(() => off)
    const { prompt, sessions, sessionID, turn } = yield* summaryWithoutBoundary(Effect.void)
    yield* awaitWithTimeout(Deferred.await(published), "the summary was never published", "10 seconds")
    yield* store.disposeDirectory(directory, "exit")
    yield* Fiber.await(turn)
    const history = yield* sessions.messages({ sessionID })
    const continuation = history.flatMap((msg) => continuationPart(msg) ?? [])[0]
    const request = history.find((msg) => msg.parts.some((part) => part.type === "compaction"))
    if (!continuation || !request) throw new Error("expected a stored compaction and its continuation")
    yield* sessions.updatePart({ ...continuation, metadata: { ...continuation.metadata, compaction_recovered: [request.info.id] } })

    yield* prompt.shell({ sessionID, agent: "build", model: ref, command: "echo beside" })

    const stored = yield* sessions.messages({ sessionID })
    expect(unreadContinuations(stored, false).map(({ info }) => info.id)).toEqual([continuation.messageID])
  }),
  30_000,
)

for (const next of ["the engine's next run", "a new prompt"] as const) {
  it.instance(`${next} finishes a compaction whose engine went away between the summary and its continuation`, () =>
    Effect.gen(function* () {
      const store = yield* InstanceStore.Service
      const { directory } = yield* TestInstance
      const { llm, prompt, sessionID, turn, sent: requests, open, summaries } = yield* summaryWithoutBoundary(Effect.never)
      yield* store.disposeDirectory(directory, "exit")
      yield* Fiber.await(turn)
      expect(yield* open).toHaveLength(1)
      for (const text of ["the summary", "the work goes on", "unexpected extra response"]) yield* llm.text(text)
      yield* next === "a new prompt" ? prompt.prompt(typedInput(sessionID, "the new prompt")) : prompt.loop({ sessionID })

      const sent = yield* requests
      expect(sent).toHaveLength(2)
      expect(sent[0]).not.toContain("the queued prompt")
      for (const body of sent) expect(body).not.toContain("the lost summary")
      expect(sent[1]).toContain("the summary")
      expect(occurrences(sent[1]!, "the queued prompt")).toBe(1)
      expect(occurrences(sent[1]!, goOn)).toBe(1)
      if (next === "a new prompt") expect(sent[1]!.indexOf("the new prompt")).toBeGreaterThan(sent[1]!.indexOf("the queued prompt"))
      expect(yield* open).toEqual([])
      // Another machine can hold a copy of the lost summary, so it is not deleted.
      expect(yield* summaries).toEqual([["the lost summary", "MessageAbortedError", undefined, true], ["the summary", undefined, "stop", true]])
    }),
    30_000,
  )
}

it.instance("a compaction an older engine completed stays completed, though its request is still marked", () =>
  Effect.gen(function* () {
    const store = yield* InstanceStore.Service
    const { directory } = yield* TestInstance
    const { llm, prompt, sessions, sessionID, turn, sent: requests, open } = yield* summaryWithoutBoundary(Effect.never)
    yield* store.disposeDirectory(directory, "exit")
    yield* Fiber.await(turn)
    expect(yield* open).toHaveLength(1)
    // The older engine finished the summary, knew nothing of the mark and stored nothing after it.
    const lost = (yield* sessions.messages({ sessionID })).find(({ info }) => info.role === "assistant" && info.summary)
    if (lost?.info.role !== "assistant") throw new Error("expected the summary")
    yield* sessions.updateMessage({
      ...lost.info, finish: "stop", time: { ...lost.info.time, completed: lost.info.time.created },
    })
    for (const text of ["the answer", "unexpected extra response"]) yield* llm.text(text)
    yield* prompt.prompt(typedInput(sessionID, "the new prompt"))

    const sent = yield* requests
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain("the lost summary")
    expect(sent[0]).toContain("the new prompt")
    expect(sent[0]).not.toContain("do the work")
  }),
  30_000,
)

for (const [name, engine] of [
  ["writes its own summary beside the unfinished one of an engine that lives", "lives"],
  ["writes its own summary beside the unfinished one of an engine that may live", "may live"],
  ["makes a compaction again whose engine died and left its process number to a new process", "gone"],
] as const) {
  it.instance(`a run ${name}`, () =>
    Effect.gen(function* () {
      const store = yield* InstanceStore.Service
      const { directory } = yield* TestInstance
      const { llm, prompt, sessions, sessionID, turn, sent, open, summaries } = yield* summaryWithoutBoundary(Effect.never)
      yield* store.disposeDirectory(directory, "exit")
      yield* Fiber.await(turn)
      const [mark] = yield* open
      if (mark?.type !== "text") throw new Error("expected the mark")
      yield* sessions.updatePart({ ...mark, metadata: yield* openElsewhere(engine) })
      if (engine === "may live") yield* failingPs
      for (const text of ["the summary", "the work goes on"]) yield* llm.text(text)
      yield* prompt.loop({ sessionID })
      const gone = engine === "gone"
      expect(yield* sent).toHaveLength(2)
      expect(yield* summaries).toEqual([
        ["the lost summary", gone ? "MessageAbortedError" : undefined, undefined, gone],
        ["the summary", undefined, "stop", true],
      ])
      expect((yield* open).map((part) => part.id)).toEqual(gone ? [] : [mark.id])
    }),
    30_000,
  )
}

it.instance("a compaction made again without the message it was to cut at empties the note of the lost one", () =>
  Effect.gen(function* () {
    const store = yield* InstanceStore.Service
    const { directory } = yield* TestInstance
    const { llm, prompt, sessions, sessionID, turn, sent } = yield* summaryWithoutBoundary(Effect.never)
    yield* store.disposeDirectory(directory, "exit")
    yield* Fiber.await(turn)
    const request = (yield* sessions.messages({ sessionID })).flatMap((msg) => msg.parts).find((part) => part.type === "compaction")
    if (request?.type !== "compaction") throw new Error("expected the request")
    yield* sessions.updatePart({ ...request, cut: MessageID.ascending() })
    const note = yield* sessions.updatePart({
      id: PartID.ascending(), messageID: request.messageID, sessionID, type: "text", synthetic: true,
      text: "held back by the lost one", metadata: { compaction_note: true },
    })
    for (const text of ["the summary", "the work goes on"]) yield* llm.text(text)
    yield* prompt.loop({ sessionID })
    expect(yield* sessions.getPart({ sessionID, messageID: note.messageID, partID: note.id })).toMatchObject({ text: "" })
    expect(yield* sent).toHaveLength(2)
    expect((yield* sent).join()).not.toContain("held back by the lost one")
  }),
  30_000,
)

for (const outcome of ["finished", "failed", "cancelled", "made again"] as const) {
  it.instance(`a compaction that is ${outcome} keeps every part of its request, for copies of the session`, () =>
    Effect.gen(function* () {
      const store = yield* InstanceStore.Service
      const { directory } = yield* TestInstance
      const service = yield* Session.Service
      const release = yield* Deferred.make<void>()
      const { llm, prompt, sessions, sessionID, turn, open } = yield* summaryWithoutBoundary(Deferred.await(release))
      const request = Effect.map(sessions.messages({ sessionID }), (msgs) =>
        msgs.find((msg) => msg.parts.some((part) => part.type === "compaction"))!.parts)
      const before = yield* request
      const [mark] = yield* open
      if (outcome === "failed") {
        const updatePart = service.updatePart
        const broken = spyOn(service, "updatePart").mockImplementationOnce(() => Effect.die(new Error("disk full")))
        broken.mockImplementation(updatePart)
        yield* Effect.addFinalizer(() => Effect.sync(() => broken.mockRestore()))
      }
      for (const text of ["the summary", "the answer", "unexpected extra response"]) yield* llm.text(text)
      if (outcome === "cancelled") yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
      else if (outcome === "made again") yield* store.disposeDirectory(directory, "exit")
      else yield* Deferred.succeed(release, undefined)
      yield* awaitWithTimeout(Fiber.await(turn), "the turn never ended", "20 seconds")
      if (outcome === "made again") yield* prompt.loop({ sessionID })

      const after = yield* request
      expect(after.map((part) => part.id)).toEqual(expect.arrayContaining(before.map((part) => part.id)))
      expect(after.find((part) => part.id === mark?.id)).toMatchObject({ text: "", ignored: true, metadata: { compaction_closed: true } })
      expect(yield* open).toEqual([])
    }),
    30_000,
  )
}

it.instance("a plugin that fails after a summary does not keep the queued prompt from being answered", () =>
  Effect.gen(function* () {
    const { turn, sent: requests, open } = yield* summaryWithoutBoundary(
      Effect.die(new Error("the plugin failed")), "the work goes on",
    )
    expect(Exit.isSuccess(yield* Fiber.await(turn))).toBe(true)

    const sent = yield* requests
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain("the lost summary")
    expect(occurrences(sent[0]!, "the queued prompt")).toBe(1)
    expect(occurrences(sent[0]!, goOn)).toBe(1)
    expect(yield* open).toEqual([])
  }),
  30_000,
)

it.instance("when a continuation cannot be stored, the next run summarizes again and answers the queued prompt once", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const updatePart = sessions.updatePart
    const { llm, prompt, sessionID, turn, sent: requests, open, summaries } = yield* summaryWithoutBoundary(Effect.gen(function* () {
      const broken = spyOn(sessions, "updatePart").mockImplementationOnce(() => Effect.die(new Error("disk full")))
      broken.mockImplementation(updatePart)
    }))
    expect(Exit.isSuccess(yield* Fiber.await(turn))).toBe(false)
    expect(yield* open).toEqual([])
    for (const text of ["the summary", "the answer", "unexpected extra response"]) yield* llm.text(text)
    yield* prompt.prompt(typedInput(sessionID, "the new prompt"))

    const sent = yield* requests
    expect(sent).toHaveLength(2)
    expect(sent[0]).not.toContain("the queued prompt")
    for (const body of sent) expect(body).not.toContain("the lost summary")
    expect(sent[1]).toContain("the summary")
    expect(occurrences(sent[1]!, "the queued prompt")).toBe(1)
    expect(occurrences(sent[1]!, "the new prompt")).toBe(1)
    expect(yield* summaries).toEqual([["the lost summary", "MessageAbortedError", undefined, true], ["the summary", undefined, "stop", true]])
  }),
  30_000,
)

/**
 * What another engine stores that compacted for the same request and was first: its summary, the continuation, the queued
 * prompts again behind both, and its name on the request. Answers how it stores its last step.
 */
const compactElsewhere = Effect.fn("test.compactElsewhere")(function* (sessionID: SessionID, engine?: "lives" | "gone" | "left") {
  const sessions = yield* Session.Service
  const step = Effect.fnUntraced(function* (parentID: MessageID, text: string, summary?: true, end: Partial<SessionV1.Assistant> = {}) {
    const time = yield* MessageV2.nextTime(sessionID)
    const info = yield* sessions.createMessage({
      id: MessageID.ascending(), sessionID, role: "assistant", parentID, finish: "stop", ...(summary && { summary }),
      mode: summary ? "compaction" : "build", agent: summary ? "compaction" : "build", modelID: ref.modelID, providerID: ref.providerID,
      cost: 0, path: { cwd: "/", root: "/" }, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: time, completed: time }, ...end,
    })
    yield* sessions.updatePart({ id: PartID.ascending(), messageID: info.id, sessionID, type: "text", text })
  })
  const input = Effect.fnUntraced(function* (part: { text: string; synthetic?: true; metadata?: Record<string, unknown> }, noReply?: boolean) {
    const info = yield* sessions.createMessage({
      id: MessageID.ascending(), sessionID, role: "user", agent: "build", model: ref, ...(noReply !== undefined && { noReply }),
      time: { created: yield* MessageV2.nextTime(sessionID) },
    })
    yield* sessions.updatePart({ id: PartID.ascending(), messageID: info.id, sessionID, type: "text", ...part })
    return info.id
  })
  const msgs = yield* sessions.messages({ sessionID })
  const request = msgs.find((msg) => msg.parts.some((part) => part.type === "compaction"))!.info.id
  const queued = msgs.flatMap(({ info, parts }) => info.role !== "user" ? [] : parts.flatMap((part) =>
    part.type === "text" && ["the queued prompt", "the waiting prompt"].includes(part.text) ? [{ info, text: part.text }] : []))
  yield* step(request, "the other summary", true)
  const continuation = yield* input({ text: goOn, synthetic: true, metadata: { compaction_continue: true } })
  for (const { info, text } of queued) {
    yield* sessions.recordPromptMoves(sessionID, new Map([[info.id, yield* input({ text }, info.noReply)]]))
    yield* sessions.removeMessage({ sessionID, messageID: info.id })
  }
  if (engine) yield* sessions.updatePart({
    id: PartID.ascending(), messageID: request, sessionID, type: "text", text: "", synthetic: true, ignored: true,
    metadata: { compaction_closed: true, ...(engine === "left" ? { compaction_left: true } : { compaction_finished_by: yield* otherEngine(engine) }) },
  })
  return { answer: (text: string, end?: Partial<SessionV1.Assistant>) => step(continuation, text, undefined, end) }
})

const shutDown = new SessionV1.AbortedError({ message: "Aborted", cause: "dispose" }).toObject()
for (const [name, engine, answers, cut] of [
  ["gets the answer that one has by then", "lives", "before"],
  ["waits for the answer of that one", "lives", "later"],
  ["goes on when that one is gone before its answer", "gone", undefined],
  ["goes on when a shutdown cut that one's step off", "lives", undefined, { finish: undefined, error: shutDown }],
  ["goes on when that one's run ended before a step", "left", undefined],
  ["goes on when that one's run ended between two steps", "left", undefined, { finish: "tool-calls" }],
  ["ends with an error when that one left no name", undefined, undefined],
] as const) {
  it.instance(`a turn whose compaction another engine finished first ${name}`, () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>()
      const { llm, sessions, sessionID, turn, sent, open, summaries } = yield* summaryWithoutBoundary(Deferred.await(release))
      const other = yield* compactElsewhere(sessionID, engine)
      const goesOn = engine !== undefined && answers === undefined
      if (answers === "before") yield* other.answer("answered there")
      if (cut) yield* other.answer("begun there", cut)
      const users = Effect.map(sessions.messages({ sessionID }), (msgs) => msgs.flatMap(({ info }) => info.role === "user" ? [info.id] : []))
      const before = yield* users
      yield* llm.text(goesOn ? "answered here" : "unexpected extra response")
      yield* Deferred.succeed(release, undefined)
      if (answers === "later") {
        yield* pollWithTimeout(summaries.pipe(Effect.map((all) => all[0]?.[1] !== undefined || undefined)),
          "this engine never saw the other summary", "10 seconds")
        expect(turn.pollUnsafe()).toBeUndefined()
        yield* other.answer("answered there")
      }
      const result = yield* awaitWithTimeout(Fiber.join(turn), "the turn never ended", "20 seconds")

      // No second continuation, and the queued prompt is not stored again.
      expect(yield* users).toEqual(before)
      expect(yield* summaries).toEqual([["the lost summary", "MessageAbortedError", undefined, true], ["the other summary", undefined, "stop", true]])
      expect(yield* open).toEqual([])
      const requests = yield* sent
      expect(requests).toHaveLength(goesOn ? 1 : 0)
      for (const body of requests) {
        expect(body).toContain("the other summary")
        expect(body).not.toContain("the lost summary")
        expect(occurrences(body, "the queued prompt")).toBe(1)
        expect(occurrences(body, goOn)).toBe(1)
      }
      if (engine) expect(result.parts.flatMap((part) => part.type === "text" ? [part.text] : [])).toEqual([goesOn ? "answered here" : "answered there"])
      else expect(result.info.role === "assistant" && result.info.error?.name).toBe("MessageAbortedError")
    }),
    40_000,
  )
}

const aborted = new SessionV1.AbortedError({ message: "Aborted", cause: "cancel" }).toObject()
for (const [name, end, answered] of [
  ["fails", { finish: undefined, error: new NamedError.Unknown({ message: "the provider is out" }).toObject() }, true],
  ["is rejected", { finish: "tool-calls", ended: "reject" }, true],
  ["is canceled", { finish: undefined, error: aborted }, false],
  ["never fits the model", { finish: "error", error: new SessionV1.ContextOverflowError({ message: "too large" }).toObject() }, false],
] as const) {
  it.instance(`a prompt waiting behind a turn whose compaction another engine finished first, when that turn ${name}, is ${answered ? "answered here" : "left to that engine"}`, () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>()
      const { llm, prompt, sessions, sessionID, turn, sent } = yield* summaryWithoutBoundary(Deferred.await(release))
      const waiting = yield* prompt.prompt(typedInput(sessionID, "the waiting prompt")).pipe(Effect.forkChild)
      yield* pollWithTimeout(
        sessions.messages({ sessionID }).pipe(Effect.map((msgs) => msgs.some((msg) =>
          msg.parts.some((part) => part.type === "text" && part.text === "the waiting prompt")) || undefined)),
        "the waiting prompt was never stored", "10 seconds")
      yield* (yield* compactElsewhere(sessionID, "lives")).answer("how it ended", end)
      for (const text of ["answered here", "unexpected extra response"]) yield* llm.text(text)
      yield* Deferred.succeed(release, undefined)

      const textOf = (msg: SessionV1.WithParts) => msg.parts.flatMap((part) => part.type === "text" ? [part.text] : [])
      expect(textOf(yield* awaitWithTimeout(Fiber.join(turn), "the turn never ended", "20 seconds"))).toEqual(["how it ended"])
      expect(textOf(yield* awaitWithTimeout(Fiber.join(waiting), "the waiting prompt's caller never heard", "20 seconds")))
        .toEqual([answered ? "answered here" : "how it ended"])
      const requests = yield* sent
      expect(requests).toHaveLength(answered ? 1 : 0)
      for (const body of requests) expect(occurrences(body, "the waiting prompt")).toBe(1)
    }),
    40_000,
  )
}

for (const subagent of [false, true]) {
  it.instance(`a turn whose compaction another engine finished first ends when that one stopped at a pause${subagent ? " of the subagent" : ""}`, () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>()
      const { sessionID, turn, sent, summaries } = yield* summaryWithoutBoundary(Deferred.await(release), undefined, subagent)
      yield* compactElsewhere(sessionID, "lives")
      yield* Deferred.succeed(release, undefined)
      yield* pollWithTimeout(summaries.pipe(Effect.map((all) => all[0]?.[1] !== undefined || undefined)),
        "this engine never saw the other summary", "10 seconds")
      expect(turn.pollUnsafe()).toBeUndefined()
      yield* (yield* SessionPause.Service).write(sessionID, {
        mode: "soft", state: "paused", source: { kind: "tui" }, at: Date.now(), stoppedAt: Date.now(),
      })

      const result = yield* awaitWithTimeout(Fiber.join(turn), "the turn never ended", "20 seconds")
      expect(result.info.role === "assistant" && result.info.error?.name).toBe("MessageAbortedError")
      expect(yield* sent).toEqual([])
    }),
    40_000,
  )
}

// What the waiting engine reads: whether this one still goes on with the turn whose compaction it finished.
for (const [name, left] of [["is shut down", true], ["is over", true], ["is canceled", false], ["stops at a pause", false]] as const) {
  it.instance(`a run that ${name} after its compaction ${left ? "leaves its turn to another engine" : "leaves its turn to nobody"}`, () =>
    Effect.gen(function* () {
      const store = yield* InstanceStore.Service
      const { directory } = yield* TestInstance
      const release = yield* Deferred.make<void>()
      const step = yield* Deferred.make<void>()
      const { llm, prompt, sessions, sessionID, turn } = yield* summaryWithoutBoundary(Deferred.await(release))
      const marks = Effect.map(sessions.messages({ sessionID }), (msgs) => msgs.flatMap((msg) => msg.parts).flatMap((part) =>
        part.type === "text" && part.metadata?.compaction_closed ? [part.metadata] : []))
      yield* llm.push(reply().tool("first", { value: "b" }).wait(deferredAsPromise(step)), reply().text("the answer").stop())
      yield* Deferred.succeed(release, undefined)
      yield* llm.wait(3)
      expect(yield* marks).toEqual([{ compaction_closed: true, compaction_finished_by: Engine.self() }])

      if (name === "is shut down") yield* store.disposeDirectory(directory, "exit")
      if (name === "is canceled") yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
      if (name === "stops at a pause") yield* prompt.pause({ sessionID })
      yield* Deferred.succeed(step, undefined)
      yield* awaitWithTimeout(Fiber.await(turn), "the turn never ended", "20 seconds")
      expect(yield* marks).toEqual([{ compaction_closed: true, ...(left && { compaction_left: true }) }])
    }),
    40_000,
  )
}

it.instance("a Stop while another engine that finished the compaction first is waited for leaves that one's step alone", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>()
    const { prompt, sessions, sessionID, turn, summaries } = yield* summaryWithoutBoundary(Deferred.await(release))
    yield* (yield* compactElsewhere(sessionID, "lives")).answer("working there", { finish: "tool-calls" })
    yield* Deferred.succeed(release, undefined)
    yield* pollWithTimeout(summaries.pipe(Effect.map((all) => all[0]?.[1] !== undefined || undefined)),
      "this engine never saw the other summary", "10 seconds")
    yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* awaitWithTimeout(Fiber.await(turn), "the turn never ended", "20 seconds")
    const step = (yield* sessions.messages({ sessionID })).find((msg) =>
      msg.parts.some((part) => part.type === "text" && part.text === "working there"))
    expect(step?.info).toMatchObject({ role: "assistant", finish: "tool-calls" })
    expect(step?.info.role === "assistant" && step.info.ended).toBeUndefined()
  }),
  40_000,
)

it.instance("a prompt stored after another engine finished the compaction first, before this one's summary, is answered when that turn fails", () =>
  Effect.gen(function* () {
    const reading = yield* Deferred.make<SessionID>()
    const go = yield* Deferred.make<void>()
    const setup = yield* summaryWithoutBoundary(Effect.void, undefined, false, (sessionID) =>
      Deferred.succeed(reading, sessionID).pipe(Effect.andThen(Deferred.await(go)))).pipe(Effect.forkChild)
    const sessionID = yield* awaitWithTimeout(Deferred.await(reading), "the compaction never began", "20 seconds")
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const other = yield* compactElsewhere(sessionID, "lives")
    const late = yield* prompt.prompt(typedInput(sessionID, "the late prompt")).pipe(Effect.forkChild)
    yield* pollWithTimeout(
      sessions.messages({ sessionID }).pipe(Effect.map((msgs) => msgs.some((msg) =>
        msg.parts.some((part) => part.type === "text" && part.text === "the late prompt")) || undefined)),
      "the late prompt was never stored", "10 seconds")
    yield* other.answer("how it ended", { finish: undefined, error: new NamedError.Unknown({ message: "the provider is out" }).toObject() })
    yield* Deferred.succeed(go, undefined)
    const { llm, sent, turn } = yield* Fiber.join(setup)
    for (const text of ["the late answer", "unexpected extra response"]) yield* llm.text(text)
    yield* awaitWithTimeout(Fiber.await(turn), "the turn never ended", "20 seconds")
    const result = yield* awaitWithTimeout(Fiber.join(late), "the late prompt was never answered", "20 seconds")
    expect(result.parts.some((part) => part.type === "text" && part.text === "the late answer")).toBe(true)
    const requests = yield* sent
    expect(requests).toHaveLength(1)
    expect(occurrences(requests[0]!, "the late prompt")).toBe(1)
  }),
  60_000,
)

it.instance("a prompt sent during a compaction that another engine finished first is still answered", () =>
  Effect.gen(function* () {
    const other = yield* Deferred.make<void>()
    const { llm, prompt, sessions, sessionID, turn, sent } = yield* summaryWithoutBoundary(Deferred.await(other))
    yield* (yield* compactElsewhere(sessionID, "lives")).answer("answered there")
    const late = yield* prompt.prompt(typedInput(sessionID, "the late prompt")).pipe(Effect.forkChild)
    yield* pollWithTimeout(
      sessions.messages({ sessionID }).pipe(Effect.map((msgs) => msgs.some((msg) =>
        msg.parts.some((part) => part.type === "text" && part.text === "the late prompt")) || undefined)),
      "the late prompt was never stored", "10 seconds")
    for (const text of ["the late answer", "unexpected extra response"]) yield* llm.text(text)
    yield* Deferred.succeed(other, undefined)
    yield* awaitWithTimeout(Fiber.await(turn), "the turn never ended", "20 seconds")
    const result = yield* awaitWithTimeout(Fiber.join(late), "the late prompt was never answered", "20 seconds")

    expect(result.parts.some((part) => part.type === "text" && part.text === "the late answer")).toBe(true)
    const requests = yield* sent
    expect(requests).toHaveLength(1)
    expect(occurrences(requests[0]!, "the late prompt")).toBe(1)
    expect(requests[0]).toContain("the other summary")
    expect(requests[0]).not.toContain("the lost summary")
  }),
  30_000,
)

for (const failed of [false, true]) {
  it.instance(`a turn that /compact and a pause cut together goes on after the unpause${failed ? ", also when the summary fails" : ""}`, () =>
    Effect.gen(function* () {
      const compaction = yield* SessionCompaction.Service
      const prompt = yield* SessionPrompt.Service
      const { llm, sessionID } = yield* sendDuringStep({
        first: reply().tool("first", { value: "a" }),
        send: (sessionID) => compaction.create({ sessionID, agent: "build", model: ref, auto: false }).pipe(
          Effect.tap(() => prompt.pause({ sessionID })), Effect.as([])),
        then: [],
      })
      if (failed) yield* failTries(llm, 2)
      else yield* llm.text("the summary")
      for (const text of ["the work goes on", "unexpected extra response"]) yield* llm.text(text)
      yield* prompt.unpause({ sessionID })
      yield* prompt.loop({ sessionID })

      const sent = (yield* llm.inputs).slice(1).map((body) => JSON.stringify(body))
      expect(sent).toHaveLength(failed ? 3 : 2)
      if (failed) expect(sent[2]).toContain('"role":"tool"')
      else expect(occurrences(sent[1]!, goOn)).toBe(1)
    }),
    { git: true },
    30_000,
  )
}

it.instance("a second /compact keeps the continuation of the first when a pause came between", () =>
  Effect.gen(function* () {
    const compaction = yield* SessionCompaction.Service
    const prompt = yield* SessionPrompt.Service
    const compact = (sessionID: SessionID) => compaction.create({ sessionID, agent: "build", model: ref, auto: false })
    const { llm, sessionID } = yield* sendDuringStep({
      first: reply().tool("first", { value: "a" }),
      send: (sessionID) => compact(sessionID).pipe(Effect.as([])),
      second: {
        reply: reply().text("the first summary").stop(),
        send: (sessionID) => prompt.pause({ sessionID }).pipe(Effect.as([])),
      },
      then: [reply().text("the second summary").stop(), reply().text("the work goes on").stop(), reply().text("unexpected").stop()],
    })
    yield* compact(sessionID)
    yield* prompt.unpause({ sessionID })
    yield* prompt.loop({ sessionID })

    const sent = (yield* llm.inputs).slice(2).map((body) => JSON.stringify(body))
    expect(sent).toHaveLength(2)
    expect(sent[1]).toContain("the second summary")
    expect(occurrences(sent[1]!, goOn)).toBe(1)
  }),
  { git: true },
  30_000,
)

for (const [name, abandoned] of [["an unpause", false], ["a prompt that unpaused and whose sender left", true]] as const) it.instance(`/compact after a cancel between ${name} and its run starts no turn`, () =>
  Effect.gen(function* () {
    // Only a machine with an identity records what runs there.
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const previous = process.env.VIBETERM_MACHINE_ID
        process.env.VIBETERM_MACHINE_ID = "prompt-test"
        return previous
      }),
      (previous) => Effect.sync(() => {
        if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
        else process.env.VIBETERM_MACHINE_ID = previous
      }),
    )
    const { llm } = yield* useServerConfig(providerCfg)
    const compaction = yield* SessionCompaction.Service
    const events = yield* EventV2Bridge.Service
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const gate = yield* Deferred.make<void>()
    const starting = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    yield* llm.push(reply().tool("first", { value: "a" }).wait(deferredAsPromise(gate)))
    for (const text of ["the summary", "unexpected extra response"]) yield* llm.text(text)
    const turn = yield* prompt.prompt(typedInput(sessionID, "canceled work")).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* prompt.pause({ sessionID })
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.await(turn)

    // A run records that it executes here before it does anything else.
    const executed = (info: Session.Info) => info.metadata?.vibeterm?.lastExecution?.at
    const before = executed(yield* sessions.get(sessionID))
    const off = yield* events.listen((event) => {
      if (event.type !== Session.Event.Updated.type) return Effect.void
      const { info } = event.data as { info: Session.Info }
      if (executed(info) === before) return Effect.void
      return Deferred.succeed(starting, undefined).pipe(Effect.andThen(Deferred.await(release)))
    })
    yield* Effect.addFinalizer(() => off)
    const sender = yield* (abandoned
      ? prompt.prompt({ ...typedInput(sessionID, "go on"), unpause: true }).pipe(Effect.asVoid)
      : prompt.unpause({ sessionID }).pipe(Effect.asVoid)
    ).pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(starting), "the run never started", "20 seconds")
    if (abandoned) yield* Fiber.interrupt(sender)
    yield* cancelHeld(sessionID, release)
    expect(yield* llm.calls).toBe(1)

    yield* prompt.prompt({ ...typedInput(sessionID, "a note"), noReply: true })
    yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
    yield* prompt.loop({ sessionID })
    expect(yield* llm.calls).toBe(2)
  }),
  30_000,
)

it.instance("two prompts for another model with different agents are both read after a compaction, on the newer one's agent", () =>
  Effect.gen(function* () {
    const compaction = yield* SessionCompaction.Service
    const run = yield* sendDuringStep({
      first: reply().tool("first", { value: "a" }),
      send: (sessionID) => queueInputs([
        typedInput(sessionID, "plan it", { agent: "plan", model: other }), typedInput(sessionID, "build it", { agent: "build", model: other }),
      ]).pipe(Effect.tap(() => compaction.create({ sessionID, agent: "build", model: ref, auto: true }))),
      then: [reply().text("the summary").stop(), reply().text("done").stop()],
    })

    expect(run.inputs).toHaveLength(3)
    const at = [goOn, "plan it", "build it"].map((text) => run.inputs[2]!.indexOf(text))
    expect(at[0]).toBeGreaterThan(0)
    expect(at).toEqual(at.toSorted((left, right) => left - right))
    expect(stepProfiles(run.messages).at(-1)?.slice(0, 2)).toEqual(["build", model("other-model")])
  }),
  { git: true },
  30_000,
)

it.instance("a turn a one-turn delivery opened keeps its model after it reads a plain delivery on the session's", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(twoModelCfg)
    const gate = yield* Deferred.make<void>()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const delivered = (text: string) => ({
      parts: [{ type: "text" as const, text, metadata: { vibeterm: { schema: 1, provenance: { modelText: text } } } }],
    })
    yield* llm.push(
      reply().text("typed answer").stop(),
      reply().tool("first", { value: "a" }).wait(deferredAsPromise(gate)),
      reply().tool("first", { value: "b" }),
      reply().text("done").stop(),
    )
    yield* prompt.prompt(typedInput(chat.id, "typed"))
    const turn = yield* prompt
      .prompt({ sessionID: chat.id, promptOptions: { agent: "plan", model: other }, ...delivered("for one turn") })
      .pipe(Effect.forkChild)
    yield* llm.wait(2)
    const [plain] = yield* queueInputs([typedInput(chat.id, "", delivered("plain delivery"))])
    yield* Deferred.succeed(gate, void 0)
    yield* Fiber.join(turn)
    yield* Fiber.join(plain)

    const once = ["plan", other.modelID, undefined]
    expect(stepProfiles(yield* sessions.messages({ sessionID: chat.id }))).toEqual([
      ["build", model("test-model"), undefined], once, once, once,
    ])
  }),
  { git: true },
  30_000,
)

it.instance(
  "a later prompt back on the turn's model brings the one on another model with it, both on the turn's model",
  () =>
    Effect.gen(function* () {
      const run = yield* sendDuringStep({
        first: reply().tool("first", { value: "a" }),
        then: [reply().tool("first", { value: "b" }), reply().text("done").stop()],
        send: (sessionID) =>
          queueInputs([
            typedInput(sessionID, "for the other model", { agent: "plan", model: other }),
            typedInput(sessionID, "back on the first model"),
          ]),
      })

      expect(run.inputs).toHaveLength(3)
      const next = run.inputs[1]
      expect(next.indexOf('"role":"tool"')).toBeLessThan(next.indexOf("for the other model"))
      expect(next.indexOf("for the other model")).toBeLessThan(next.indexOf("back on the first model"))
      const own = ["build", model("test-model"), undefined]
      expect(stepProfiles(run.messages)).toEqual([own, own, own])
      // The prompt keeps the profile it asked for, so a client can show what it ran on instead.
      const asked = run.messages.find((msg) => msg.parts.some((part) => part.type === "text" && part.text === "for the other model"))
      expect(asked?.info).toMatchObject({ agent: "plan", model: other })
    }),
  { git: true },
  30_000,
)

const requestMessages = (body: string) => (JSON.parse(body) as { messages: unknown[] }).messages

it.instance(
  "a prompt brought back after a step ran without it comes after that step, in this request and the next",
  () =>
    Effect.gen(function* () {
      const run = yield* sendDuringStep({
        first: reply().tool("first", { value: "a" }),
        send: (sessionID) => queueInputs([typedInput(sessionID, "for the other model", { agent: "plan", model: other })]),
        second: {
          reply: reply().tool("first", { value: "b" }),
          send: (sessionID) => queueInputs([typedInput(sessionID, "back on the first model")]),
        },
        then: [reply().tool("first", { value: "c" }), reply().text("done").stop()],
      })

      expect(run.inputs).toHaveLength(4)
      expect(run.inputs[1]).not.toContain("for the other model")
      const back = run.inputs[2]
      expect(back.lastIndexOf('"role":"tool"')).toBeLessThan(back.indexOf("for the other model"))
      expect(back.indexOf("for the other model")).toBeLessThan(back.indexOf("back on the first model"))
      const sent = requestMessages(back)
      expect(requestMessages(run.inputs[3]).slice(0, sent.length)).toEqual(sent)
    }),
  { git: true },
  30_000,
)

it.instance(
  "a prompt that waited for the turn to end stays after that turn in every step of its own",
  () =>
    Effect.gen(function* () {
      const run = yield* sendDuringStep({
        first: reply().tool("first", { value: "a" }),
        send: (sessionID) => queueInputs([typedInput(sessionID, "for the other model", { model: other })]),
        then: [reply().text("first turn done").stop(), reply().tool("first", { value: "b" }), reply().text("done").stop()],
      })

      expect(run.inputs).toHaveLength(4)
      const own = run.inputs[2]
      expect(own.indexOf("first turn done")).toBeLessThan(own.indexOf("for the other model"))
      const sent = requestMessages(own)
      expect(requestMessages(run.inputs[3]).slice(0, sent.length)).toEqual(sent)
    }),
  { git: true },
  30_000,
)

it.instance(
  "a note sent without a reply during a turn is read at its next step and starts no turn of its own",
  () =>
    Effect.gen(function* () {
      const run = yield* sendDuringStep({
        first: reply().tool("first", { value: "a" }),
        then: [reply().text("done").stop()],
        send: (sessionID) =>
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            yield* prompt.prompt({ ...queuedPrompt(sessionID, MessageID.ascending(), "note words"), noReply: true })
            return []
          }),
      })

      expect(run.inputs).toHaveLength(2)
      expect(run.inputs[1].indexOf('"role":"tool"')).toBeLessThan(run.inputs[1].indexOf("note words"))
    }),
  { git: true },
  30_000,
)

const note = (sessionID: SessionID, text = "note words") =>
  SessionPrompt.Service.use((prompt) =>
    prompt.prompt({ ...queuedPrompt(sessionID, MessageID.ascending(), text), noReply: true }))

it.instance(
  "a note sent without a reply during a turn's last step adds no answer, and the next turn reads it",
  () =>
    Effect.gen(function* () {
      const run = yield* sendDuringStep({
        first: reply().text("done").stop(),
        then: [reply().text("answer").stop()],
        send: (sessionID) => note(sessionID).pipe(Effect.as([])),
      })
      expect(run.inputs).toHaveLength(1)

      yield* (yield* SessionPrompt.Service).prompt(queuedPrompt(run.sessionID, MessageID.ascending(), "question words"))
      const inputs = yield* run.llm.inputs
      expect(inputs).toHaveLength(2)
      expect(lastMessages(JSON.stringify(inputs[1]), 3)).toEqual([
        { role: "assistant", content: "done" },
        { role: "user", content: "note words" },
        { role: "user", content: "question words" },
      ])
    }),
  { git: true },
  30_000,
)

for (const order of ["before", "after"] as const)
  it.instance(
    `a note stored ${order} a prompt during a turn's last step is answered with it`,
    () =>
      Effect.gen(function* () {
        const run = yield* sendDuringStep({
          first: reply().text("done").stop(),
          then: [reply().text("answer").stop()],
          send: (sessionID) =>
            Effect.gen(function* () {
              if (order === "before") yield* note(sessionID)
              const sent = yield* queuePrompt(sessionID, "question words")
              if (order === "after") yield* note(sessionID)
              return [sent]
            }),
        })
        expect(run.inputs).toHaveLength(2)
        expect(run.inputs[1]).toContain("note words")
        expect(run.inputs[1]).toContain("question words")
      }),
    { git: true },
    30_000,
  )

it.instance("a note sent without a reply to an idle session starts no turn, and the next turn reads it", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned" })
    yield* llm.text("answer")

    yield* prompt.prompt({ ...queuedPrompt(chat.id, MessageID.ascending(), "note words"), noReply: true })
    expect(yield* llm.calls).toBe(0)
    yield* prompt.prompt(queuedPrompt(chat.id, MessageID.ascending(), "question words"))
    expect(yield* llm.calls).toBe(1)
    const body = JSON.stringify((yield* llm.inputs)[0])
    expect(body.indexOf("note words")).toBeLessThan(body.indexOf("question words"))
  }),
)

it.instance(
  "a file attached to a prompt sent during a turn reaches the model with it",
  () =>
    Effect.gen(function* () {
      const run = yield* sendDuringStep({
        first: reply().tool("first", { value: "a" }),
        then: [reply().text("done").stop()],
        send: (sessionID) =>
          Effect.gen(function* () {
            const { directory } = yield* TestInstance
            const file = path.join(directory, "attached.txt")
            yield* writeText(file, "attached words")
            const prompt = yield* SessionPrompt.Service
            const id = MessageID.ascending()
            const fiber = yield* prompt
              .prompt({
                ...queuedPrompt(sessionID, id, "see the file"),
                parts: [
                  { type: "text", text: "see the file" },
                  { type: "file", mime: "text/plain", url: pathToFileURL(file).href, filename: "attached.txt" },
                ],
              })
              .pipe(Effect.forkChild)
            yield* stored(sessionID, id)
            return [fiber]
          }),
      })

      expect(run.inputs).toHaveLength(2)
      expect(run.inputs[0]).not.toContain("attached words")
      expect(run.inputs[1]).toContain("see the file")
      expect(run.inputs[1]).toContain("attached words")
    }),
  { git: true },
  30_000,
)

it.instance(
  "a prompt sent before an abort is not sent by the aborted turn, and the next run reads it",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
      yield* llm.push(reply().tool("first", { value: "a" }).hang())
      yield* llm.text("answer after the abort")

      const turn = yield* prompt
        .prompt(queuedPrompt(chat.id, MessageID.ascending(), "do the work"))
        .pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* waitForBusy(chat.id)
      const queued = yield* queuePrompt(chat.id, "queued words")
      yield* prompt.cancel(chat.id)
      yield* Fiber.await(turn)
      yield* Fiber.await(queued)
      // The aborted turn's one request was in flight before the prompt was stored. The prompt's own call either joined
      // that turn before the abort, and waits for the next run, or reached the runner after it and starts that run
      // itself; which one is timing, so only what the aborted turn sent is pinned, then that the prompt is read once.
      expect(JSON.stringify((yield* llm.inputs)[0])).not.toContain("queued words")

      yield* prompt.loop({ sessionID: chat.id })
      expect(yield* llm.calls).toBe(2)
      expect(yield* sentToModel("queued words")).toBe(1)
    }),
  { git: true },
  30_000,
)

it.instance(
  "with queued_prompts turn_end, a prompt sent during a tool step waits for the turn's answer and then gets its own",
  () =>
    Effect.gen(function* () {
      const run = yield* sendDuringStep({
        config: { queued_prompts: "turn_end" },
        first: reply().tool("first", { value: "a" }),
        then: [reply().text("done").stop(), reply().text("answer to the queued prompt").stop()],
        send: (sessionID) => Effect.all([queuePrompt(sessionID, "queued words")]),
      })

      expect(run.inputs).toHaveLength(3)
      expect(run.inputs[1]).not.toContain("queued words")
      expect(run.inputs[2]).toContain("queued words")
      // The held prompt is what the follow-up answers, so it comes after the turn it waited behind.
      expect(lastMessages(run.inputs[2], 2)).toEqual([
        { role: "assistant", content: "done" },
        { role: "user", content: "queued words" },
      ])
      const queued = run.messages.find((msg) =>
        msg.parts.some((part) => part.type === "text" && part.text === "queued words"),
      )
      const answer = run.messages.at(-1)
      expect(answer?.info.role === "assistant" ? answer.info.parentID : undefined).toBe(queued?.info.id)
    }),
  { git: true },
  30_000,
)

/*
 * 2026-11-11: a note sent during a tool step under turn_end was held, then answered once the turn ended, but the
 * request kept it in its stored place between the turn's tool calls and ended with the turn's own answer; the model
 * said the newest message "arrived empty".
 */
it.instance(
  "with queued_prompts turn_end, a note held behind a turn reaches the follow-up after that turn's answer",
  () =>
    Effect.gen(function* () {
      const run = yield* sendDuringStep({
        config: { queued_prompts: "turn_end" },
        first: reply().tool("first", { value: "a" }),
        then: [reply().text("done").stop(), reply().text("answer to the note").stop()],
        send: (sessionID) =>
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            yield* prompt.prompt({ ...queuedPrompt(sessionID, MessageID.ascending(), "note words"), noReply: true })
            return []
          }),
      })

      expect(run.inputs).toHaveLength(3)
      expect(run.inputs[1]).not.toContain("note words")
      expect(occurrences(run.inputs[2], "note words")).toBe(1)
      expect(lastMessages(run.inputs[2], 2)).toEqual([
        { role: "assistant", content: "done" },
        { role: "user", content: "note words" },
      ])
    }),
  { git: true },
  30_000,
)

it.instance(
  "with queued_prompts turn_end, a held prompt can still be unqueued after the turn passes a tool step",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), queued_prompts: "turn_end" as const }))
      const step = yield* Deferred.make<void>()
      const gate = yield* Deferred.make<void>()
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
      yield* llm.push(reply().tool("first", { value: "a" }).wait(deferredAsPromise(step)))
      yield* llm.hold("done", deferredAsPromise(gate))

      const turn = yield* prompt
        .prompt(queuedPrompt(chat.id, MessageID.ascending(), "do the work"))
        .pipe(Effect.forkChild)
      yield* llm.wait(1)
      const queuedID = MessageID.ascending()
      const queued = yield* prompt.prompt(queuedPrompt(chat.id, queuedID, "queued words")).pipe(Effect.forkChild)
      yield* stored(chat.id, queuedID)
      yield* Deferred.succeed(step, void 0)
      yield* llm.wait(2)

      const removed = yield* prompt.unqueue({ sessionID: chat.id, messageID: queuedID })
      expect(removed.info.id).toBe(queuedID)
      yield* Deferred.succeed(gate, void 0)
      yield* Fiber.await(turn)
      yield* Fiber.await(queued)
      expect(yield* llm.calls).toBe(2)
      expect(yield* sentToModel("queued words")).toBe(0)
    }),
  { git: true },
  30_000,
)

it.instance(
  "with queued_prompts turn_end, a mid-turn compaction leaves a held prompt out of the summary, and it is answered after",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({ ...providerCfg(url), queued_prompts: "turn_end" as const }))
      const first = yield* Deferred.make<void>()
      const second = yield* Deferred.make<void>()
      const summarizing = yield* Deferred.make<void>()
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const compaction = yield* SessionCompaction.Service
      const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
      yield* llm.push(reply().tool("first", { value: "a" }).wait(deferredAsPromise(first)))
      yield* llm.push(reply().tool("first", { value: "b" }).wait(deferredAsPromise(second)))
      yield* llm.hold("summary of the work", deferredAsPromise(summarizing))
      yield* llm.text("after compaction")
      yield* llm.text("answer to the held prompt")

      const turn = yield* prompt
        .prompt(queuedPrompt(chat.id, MessageID.ascending(), "do the work"))
        .pipe(Effect.forkChild)
      yield* llm.wait(1)
      const queuedID = MessageID.ascending()
      const queued = yield* prompt.prompt(queuedPrompt(chat.id, queuedID, "queued words")).pipe(Effect.forkChild)
      yield* stored(chat.id, queuedID)
      yield* Deferred.succeed(first, void 0)
      yield* llm.wait(2)
      yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
      const compact = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* Deferred.succeed(second, void 0)
      yield* llm.wait(3)
      expect(yield* sentToModel("queued words")).toBe(0)

      // The compaction moves it behind the summary, so it cannot be taken back from here on.
      const exit = yield* prompt.unqueue({ sessionID: chat.id, messageID: queuedID }).pipe(Effect.exit)
      expect(unqueueReason(exit)).toBe("started")

      yield* Deferred.succeed(summarizing, void 0)
      yield* Fiber.await(turn)
      yield* Fiber.await(compact)
      yield* Fiber.await(queued)
      const messages = yield* sessions.messages({ sessionID: chat.id })
      const moved = messages.filter((msg) => msg.parts.some((part) => part.type === "text" && part.text === "queued words"))
      expect(moved).toHaveLength(1)
      const answer = messages.at(-1)?.info
      expect(answer?.role === "assistant" && answer.parentID).toBe(moved[0]!.info.id)
    }),
  { git: true },
  30_000,
)

describe.skipIf(process.platform === "win32")("tool_background", () => {
  type Settings = NonNullable<ConfigV1.Info["tool_background"]>
  type OnMessage = NonNullable<Settings["on_message"]>
  type Kind = keyof OnMessage
  type Started = typeof ShellBackgroundEvent.Started.data.Type
  type Exited = typeof ShellBackgroundEvent.Exited.data.Type
  const words = "words sent during bash"
  const only = (kind: Kind, on: boolean) => ({
    ...{ prompt: false, wake_now: false, wake_later: false, wake_never: false },
    [kind]: on,
  })

  /*
   * Runs a turn whose first step is `commands` foreground bash calls that run until `release`, and calls `send` once
   * they all run. `moved` completes when every one of them went to the background, for whatever reason: a command no
   * message moves goes there at its own `timeout`, so a test that expects no move waits for an event too.
   */
  const sendDuringBash = <R>(input: {
    send: (sessionID: SessionID) => Effect.Effect<unknown, unknown, R>
    on_message?: OnMessage
    times?: Pick<Settings, "after_message" | "after">
    on_timeout?: "kill"
    /** The longest a command may run in the background. */
    limit?: number
    /** What the commands do before they wait for `release`. */
    first?: string
    config?: Partial<ConfigV1.Info>
    commands?: number
    timeout?: number
    subagent?: boolean
    /** Holds the second answer, so the turn is still running after the command moved. */
    second?: PromiseLike<unknown>
  }) =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig((url) => ({
        ...twoModelCfg(url),
        ...input.config,
        bash_background: { on_timeout: input.on_timeout, timeout: input.limit },
        tool_background: { after_message: 0, after: false, ...input.times, on_message: input.on_message },
      }))
      const count = input.commands ?? 1
      const started: Started[] = []
      const exited: Exited[] = []
      const allStarted = yield* Deferred.make<Started[]>()
      const allExited = yield* Deferred.make<Exited[]>()
      const events = yield* EventV2Bridge.Service
      const off = yield* events.listen((event) =>
        Effect.gen(function* () {
          if (event.type === ShellBackgroundEvent.Started.type) {
            started.push(event.data as Started)
            if (started.length === count) yield* Deferred.succeed(allStarted, started)
          }
          if (event.type === ShellBackgroundEvent.Exited.type) {
            exited.push(event.data as Exited)
            if (exited.length === count) yield* Deferred.succeed(allExited, exited)
          }
        }),
      )
      yield* Effect.addFinalizer(() => off)

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const parent = input.subagent ? yield* sessions.create({ title: "Parent" }) : undefined
      const chat = yield* sessions.create({ title: "Pinned", permission: allowAll, parentID: parent?.id })
      const running = Array.from({ length: count }, (_, index) => path.join(dir, `running-${index}`))
      yield* llm.push(
        running.reduce(
          (step, file) =>
            step.tool("bash", {
              command: `${input.first ?? ""}: > '${file}'; while [ -e '${file}' ] && [ ! -e release ] && [ $((n+=1)) -lt 1200 ]; do sleep 0.1; done; echo finished`,
              timeout: input.timeout ?? 30_000,
              workdir: dir,
            }),
          reply(),
        ),
        input.second ? reply().wait(input.second).text("first answer").stop() : reply().text("first answer").stop(),
        reply().text("second answer").stop(),
      )
      const turn = yield* prompt
        .prompt(queuedPrompt(chat.id, MessageID.ascending(), "do the work"))
        .pipe(Effect.forkChild)
      yield* Effect.forEach(running, (file) =>
        pollWithTimeout(
          Effect.promise(() => Bun.file(file).exists()).pipe(Effect.map((exists) => (exists ? true : undefined))),
          "bash never started",
          "20 seconds",
        ),
      )
      yield* input.send(chat.id)
      return {
        llm,
        sessionID: chat.id,
        moved: awaitWithTimeout(Deferred.await(allStarted), "bash was not moved to the background", "10 seconds"),
        release: Effect.promise(() => Bun.write(path.join(dir, "release"), "")),
        exited: awaitWithTimeout(Deferred.await(allExited), "background bash did not report its exit", "10 seconds"),
        turn: awaitWithTimeout(Fiber.join(turn), "the turn did not end", "10 seconds"),
        tools: sessions
          .messages({ sessionID: chat.id })
          .pipe(Effect.map((msgs) => msgs.flatMap((msg) => msg.parts.filter((part) => part.type === "tool")))),
      }
    })

  const provenance = (call: string) => ({
    vibeterm: {
      schema: 1,
      provenance: { modelText: words, entries: [{ key: "call", value: { kind: "scalar", value: call } }] },
    },
  })
  const receipt = { vibetermInboxReceipt: { version: 1, partIds: ["prt_words"] } }
  const delivery = (arrival?: Kind | "bash_notice", call = "vibeterm_prompt_session"): SessionPrompt.PromptInput["parts"] => [
    { type: "text", text: words, metadata: provenance(call) },
    {
      type: "text",
      text: "",
      ignored: true,
      synthetic: true,
      metadata: { ...receipt, ...(arrival && { vibetermInboxArrival: arrival }) },
    },
  ]
  const typed: SessionPrompt.PromptInput["parts"] = [{ type: "text", text: words }]
  // The engine drops a receipt a caller sends. Vibeterm's plugin adds its own in this hook, and so do these tests.
  const send =
    (parts: SessionPrompt.PromptInput["parts"], noReply?: true) =>
    (sessionID: SessionID) =>
      Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const plugin = yield* Plugin.Service
        const trigger = plugin.trigger
        const id = MessageID.ascending()
        const receipts = parts.flatMap((part) =>
          part.type === "text" && part.metadata?.vibetermInboxReceipt ? [part] : [],
        )
        const sending = prompt
          .prompt({
            ...queuedPrompt(sessionID, id, words),
            parts: parts.filter((part) => !receipts.some((receipt) => receipt === part)),
            noReply,
          })
          .pipe(Effect.forkChild, Effect.andThen(stored(sessionID, id)))
        // A second spy on the hook would call itself, so a test that has its own can send only what needs no receipt.
        if (receipts.length === 0) return yield* sending
        yield* Effect.acquireUseRelease(
          Effect.sync(() =>
            spyOn(plugin, "trigger").mockImplementation((name, input, output) =>
              trigger(name, input, output).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    if (name !== "chat.message") return
                    const { parts } = output as { parts: SessionV1.Part[] }
                    for (const part of receipts)
                      parts.push({ ...part, id: PartID.ascending(), sessionID, messageID: id })
                  }),
                ),
              ),
            ),
          ),
          () => sending,
          (spy) => Effect.sync(() => spy.mockRestore()),
        )
      })

  const messages: { name: string; kind: Kind; parts: SessionPrompt.PromptInput["parts"]; noReply?: true }[] = [
    { name: "a typed prompt", kind: "prompt", parts: typed },
    { name: "a person's prompt Vibeterm delivered", kind: "prompt", parts: delivery("prompt") },
    { name: "a wake=now delivery", kind: "wake_now", parts: delivery("wake_now") },
    { name: "a delivery that starts a turn and names no wake", kind: "wake_now", parts: delivery() },
    { name: "a subagent's result", kind: "wake_now", parts: [{ type: "text", text: words, synthetic: true }] },
    {
      name: "a prompt that only quotes a bash notice",
      kind: "prompt",
      parts: [{ type: "text", text: `[vibeterm_metadata]\ncall: vibeterm_bash_exit\n[/vibeterm_metadata]\n${words}` }],
    },
    {
      name: "a prompt that names an arrival outside the receipt",
      kind: "prompt",
      parts: [{ type: "text", text: words, metadata: { vibetermInboxArrival: "wake_never" } }],
    },
    { name: "a wake=later delivery", kind: "wake_later", parts: delivery("wake_later"), noReply: true },
    { name: "a wake=never delivery", kind: "wake_never", parts: delivery("wake_never"), noReply: true },
    { name: "a note that names no wake", kind: "wake_never", parts: typed, noReply: true },
  ]

  for (const message of messages) {
    it.instance(
      `${message.name} moves a running command and is read while it still runs with only ${message.kind} on`,
      () =>
        Effect.gen(function* () {
          const run = yield* sendDuringBash({
            on_message: only(message.kind, true),
            send: send(message.parts, message.noReply),
          })
          const [started] = yield* run.moved
          expect(started.reason).toBe("message")
          yield* run.llm.wait(2)
          expect(JSON.stringify((yield* run.llm.inputs)[1])).toContain(words)
          const [tool] = yield* run.tools
          expect(tool.state).toMatchObject({
            status: "completed",
            metadata: { background: true, jobId: started.id, movedBy: message.kind, outputPath: started.outputPath },
            output: expect.stringContaining(started.id),
          })

          yield* run.release
          expect(yield* run.exited).toMatchObject([{ id: started.id, status: "completed", output: "finished\n" }])
          yield* run.turn
        }),
      { git: true },
      30_000,
    )
  }

  for (const message of messages.filter((item) => item.parts !== typed || item.kind === "prompt")) {
    it.instance(
      `${message.name} leaves a running command alone with only ${message.kind} off`,
      () =>
        Effect.gen(function* () {
          const run = yield* sendDuringBash({
            on_message: { prompt: true, wake_now: true, wake_later: true, wake_never: true, [message.kind]: false },
            timeout: 1_500,
            send: send(message.parts, message.noReply),
          })
          expect((yield* run.moved)[0].reason).toBe("timeout")
          yield* run.release
          yield* run.exited
          yield* run.turn
        }),
      { git: true },
      30_000,
    )
  }

  const everything: OnMessage = { prompt: true, wake_now: true, wake_later: true, wake_never: true }
  const never: { name: string; parts: SessionPrompt.PromptInput["parts"]; noReply?: true; subagent?: true; on_timeout?: "kill" }[] = [
    { name: "a bash notice", parts: delivery("bash_notice") },
    ...["exit", "lines", "stopped"].map((kind) => ({
      name: `a bash ${kind} notice from a Vibeterm that does not name it`,
      parts: delivery(undefined, `vibeterm_bash_${kind}`),
    })),
    { name: "a prompt to a subagent", parts: typed, subagent: true },
    { name: 'a prompt with on_timeout "kill"', parts: typed, on_timeout: "kill" },
  ]
  for (const { name, parts, noReply, subagent, on_timeout } of never) {
    it.instance(
      `${name} moves nothing with every switch on`,
      () =>
        Effect.gen(function* () {
          const run = yield* sendDuringBash({
            on_message: everything,
            timeout: 1_500,
            subagent,
            on_timeout,
            send: send(parts, noReply),
          })
          if (on_timeout) {
            yield* run.llm.wait(2)
            const [tool] = yield* run.tools
            expect(tool.state.status === "completed" && tool.state.output).toContain("terminated command after exceeding timeout")
          } else {
            expect((yield* run.moved)[0].reason).toBe("timeout")
            yield* run.release
            yield* run.exited
          }
          yield* run.turn
        }),
      { git: true },
      30_000,
    )
  }

  const left: { name: string; reason: "timeout" | "message"; cancel: SessionAbort.CancelOptions }[] = [
    {
      name: "ending the turn leaves a command a message moved running",
      reason: "message",
      cancel: { requester: "tui", endsTurn: true },
    },
    {
      name: "ending the turn leaves a command that moved at its timeout running",
      reason: "timeout",
      cancel: { requester: "tui", endsTurn: true },
    },
    {
      name: "a cancel that goes on with the turn leaves a command a message moved running",
      reason: "message",
      cancel: { requester: "api" },
    },
  ]
  for (const { name, reason, cancel } of left) {
    it.instance(
      name,
      () =>
        Effect.gen(function* () {
          const answer = yield* Deferred.make<void>()
          const run = yield* sendDuringBash({
            ...(reason === "timeout" && { timeout: 1_500 }),
            send: reason === "timeout" ? () => Effect.void : send(typed),
            second: deferredAsPromise(answer),
          })
          expect((yield* run.moved)[0].reason).toBe(reason)
          yield* run.llm.wait(2)
          yield* (yield* SessionPrompt.Service).cancel(run.sessionID, cancel)
          yield* run.turn
          yield* run.release
          expect(yield* run.exited).toMatchObject([{ status: "completed", output: "finished\n" }])
          yield* Deferred.succeed(answer, undefined)
        }),
      { git: true },
      30_000,
    )
  }

  it.instance(
    "a stream that breaks before a moved command's call returned says that it still runs",
    () =>
      Effect.gen(function* () {
        const { dir, llm } = yield* useServerConfig((url) => ({
          ...twoModelCfg(url),
          tool_background: { after_message: 0 },
        }))
        const plugin = yield* Plugin.Service
        const trigger = plugin.trigger
        const entered = yield* Deferred.make<void>()
        const leave = yield* Deferred.make<void>()
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            spyOn(plugin, "trigger").mockImplementation((name, input, output) =>
              trigger(name, input, output).pipe(
                Effect.tap(() =>
                  name === "tool.execute.after"
                    ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(leave)))
                    : Effect.void,
                ),
              ),
            ),
          ),
          (spy) => Deferred.succeed(leave, undefined).pipe(Effect.andThen(Effect.sync(() => spy.mockRestore()))),
        )
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
        const step = reply()
          .tool("bash", {
            command: ": > running; while [ -e running ] && [ ! -e release ] && [ $((n+=1)) -lt 1200 ]; do sleep 0.1; done",
            timeout: 30_000,
            workdir: dir,
          })
          .item()
        if (step.type !== "sse") throw new Error("expected a streamed step")
        yield* llm.push({
          ...step,
          head: [...step.head, ...step.tail.slice(0, 2)],
          wait: deferredAsPromise(entered),
          tail: [{ error: { message: "server had an error", type: "server_error", code: "server_error" } }],
        })
        yield* llm.text("the answer")
        const turn = yield* prompt
          .prompt(queuedPrompt(chat.id, MessageID.ascending(), "do the work"))
          .pipe(Effect.forkChild)
        yield* pollWithTimeout(
          Effect.promise(() => Bun.file(path.join(dir, "running")).exists()).pipe(
            Effect.map((exists) => (exists ? true : undefined)),
          ),
          "bash never started",
          "20 seconds",
        )
        yield* send(typed)(chat.id)

        yield* llm.wait(2)
        const request = JSON.stringify((yield* llm.inputs)[1])
        expect(request).toContain("its work is still running in the background as bash_")
        expect(request).not.toContain("It may have run")
        yield* Effect.promise(() => Bun.write(path.join(dir, "release"), ""))
        yield* awaitWithTimeout(Fiber.join(turn), "the turn did not end", "10 seconds")
      }),
    { git: true },
    30_000,
  )

  for (const pinned of [false, true]) {
    it.instance(
      `a message during a deferred call ${pinned ? "moves nothing while the next request is held to an older prompt" : "moves it"}`,
      () =>
        Effect.gen(function* () {
          const { dir, llm } = yield* useServerConfig((url) => ({
            ...twoModelCfg(url),
            tool_background: { after_message: 0 },
          }))
          const events = yield* EventV2Bridge.Service
          const moved = yield* Deferred.make<Started["reason"]>()
          const off = yield* events.listen((event) =>
            event.type === ShellBackgroundEvent.Started.type
              ? Deferred.succeed(moved, (event.data as Started).reason)
              : Effect.void,
          )
          yield* Effect.addFinalizer(() => off)
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
          const streamed = yield* Deferred.make<void>()
          yield* llm.push(
            reply()
              .wait(deferredAsPromise(streamed))
              .tool("bash", {
                command: ": > running; while [ -e running ] && [ ! -e release ] && [ $((n+=1)) -lt 1200 ]; do sleep 0.1; done",
                timeout: pinned ? 1_500 : 30_000,
                workdir: dir,
              }),
            reply().text("first answer").stop(),
            reply().text("second answer").stop(),
          )
          const input = queuedPrompt(chat.id, MessageID.ascending(), "do the work")
          const turn = yield* prompt.prompt(input).pipe(Effect.forkChild)
          yield* llm.wait(1)
          yield* prompt.pause({ sessionID: chat.id })
          yield* Deferred.succeed(streamed, undefined)
          yield* awaitWithTimeout(Fiber.join(turn), "the paused turn did not end", "20 seconds")
          yield* prompt.unpause({
            sessionID: chat.id,
            ...(pinned && { selection: { agent: "build", model: ref } }),
          })
          yield* pollWithTimeout(
            Effect.promise(() => Bun.file(path.join(dir, "running")).exists()).pipe(
              Effect.map((exists) => (exists ? true : undefined)),
            ),
            "the deferred bash never started",
            "20 seconds",
          )
          yield* send(typed)(chat.id)
          expect(yield* awaitWithTimeout(Deferred.await(moved), "bash was not moved", "10 seconds")).toBe(
            pinned ? "timeout" : "message",
          )
          yield* llm.wait(2)
          expect(JSON.stringify((yield* llm.inputs)[1]).includes(words)).toBe(!pinned)
          yield* Effect.promise(() => Bun.write(path.join(dir, "release"), ""))
        }),
      { git: true },
      60_000,
    )
  }

  it.instance(
    "by default a prompt and a wake=now delivery move a command, wake=later and wake=never do not",
    () =>
      Effect.gen(function* () {
        const run = yield* sendDuringBash({
          send: (sessionID) =>
            Effect.gen(function* () {
              yield* send(delivery("wake_later"), true)(sessionID)
              yield* send(delivery("wake_never"), true)(sessionID)
              yield* send(delivery("wake_now"))(sessionID)
            }),
        })
        expect((yield* run.moved)[0].reason).toBe("message")
        yield* run.llm.wait(2)
        expect((yield* run.tools)[0].state).toMatchObject({ metadata: { movedBy: "wake_now" } })
        yield* run.release
        yield* run.turn
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "moves every foreground command of the step",
    () =>
      Effect.gen(function* () {
        const run = yield* sendDuringBash({ commands: 2, send: send(typed) })
        expect((yield* run.moved).map((started) => started.reason)).toEqual(["message", "message"])
        yield* run.llm.wait(2)
        expect((yield* run.tools).map((tool) => tool.state.status === "completed" && tool.state.metadata.movedBy)).toEqual([
          "prompt",
          "prompt",
        ])
        yield* run.release
        expect((yield* run.exited).map((exited) => exited.status)).toEqual(["completed", "completed"])
        yield* run.turn
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "moves a command younger than after_message once it reaches that age",
    () =>
      Effect.gen(function* () {
        const jobs = yield* BackgroundJob.Service
        const run = yield* sendDuringBash({ times: { after_message: 1_000 }, send: send(typed) })
        const [started] = yield* run.moved
        const age = Date.now() - ((yield* jobs.get(started.id))?.started_at ?? Infinity)
        expect(started.reason).toBe("message")
        expect(age).toBeGreaterThanOrEqual(1_000)
        yield* run.release
        yield* run.exited
        yield* run.turn
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "keeps a command that exits before after_message in the foreground",
    () =>
      Effect.gen(function* () {
        const run = yield* sendDuringBash({ times: { after_message: 60_000 }, send: send(typed) })
        yield* run.release
        yield* run.turn
        const [tool] = yield* run.tools
        expect(tool.state).toMatchObject({ status: "completed", output: "finished\n", metadata: { exit: 0 } })
        expect(tool.state.status === "completed" && tool.state.metadata.background).toBeUndefined()
        expect(JSON.stringify((yield* run.llm.inputs)[1])).toContain(words)
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "moves a command that starts after the message was stored",
    () =>
      Effect.gen(function* () {
        const { dir, llm } = yield* useServerConfig((url) => ({
          ...providerCfg(url),
          tool_background: { after_message: 0 },
        }))
        const streamed = yield* Deferred.make<void>()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
        yield* llm.push(
          reply()
            .tool("bash", {
              command: ": > running; while [ -e running ] && [ ! -e release ] && [ $((n+=1)) -lt 1200 ]; do sleep 0.1; done",
              timeout: 30_000,
              workdir: dir,
            })
            .wait(deferredAsPromise(streamed)),
          reply().text("answer").stop(),
        )
        const turn = yield* prompt
          .prompt(queuedPrompt(chat.id, MessageID.ascending(), "do the work"))
          .pipe(Effect.forkChild)
        yield* llm.wait(1)
        yield* send(typed)(chat.id)
        yield* Deferred.succeed(streamed, undefined)

        yield* llm.wait(2)
        expect(JSON.stringify((yield* llm.inputs)[1])).toContain(words)
        yield* Effect.promise(() => Bun.write(path.join(dir, "release"), ""))
        yield* Fiber.join(turn)
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "queued_prompts turn_end moves nothing",
    () =>
      Effect.gen(function* () {
        const run = yield* sendDuringBash({
          config: { queued_prompts: "turn_end" },
          timeout: 1_500,
          send: send(typed),
        })
        expect((yield* run.moved)[0].reason).toBe("timeout")
        yield* run.release
        yield* run.turn
      }),
    { git: true },
    30_000,
  )

  const selections: {
    name: string
    selection: Pick<SessionPrompt.PromptInput, "agent" | "model">
    match?: ConfigV1.Info["queued_prompts_match"]
    reason: Started["reason"]
  }[] = [
    { name: "another agent on the turn's model moves a command", selection: { agent: "plan" }, reason: "message" },
    {
      name: "another agent moves nothing with queued_prompts_match profile",
      selection: { agent: "plan" },
      match: "profile",
      reason: "timeout",
    },
    { name: "another model moves nothing", selection: { model: other }, reason: "timeout" },
  ]
  for (const { name, selection, match, reason } of selections) {
    it.instance(
      `a prompt for ${name}`,
      () =>
        Effect.gen(function* () {
          const run = yield* sendDuringBash({
            config: match && { queued_prompts_match: match },
            timeout: reason === "timeout" ? 1_500 : undefined,
            send: (sessionID) =>
              Effect.gen(function* () {
                const prompt = yield* SessionPrompt.Service
                const id = MessageID.ascending()
                yield* prompt.prompt({ ...queuedPrompt(sessionID, id, words), ...selection }).pipe(Effect.forkChild)
                yield* stored(sessionID, id)
              }),
          })
          expect((yield* run.moved)[0].reason).toBe(reason)
          yield* run.release
          yield* run.turn
        }),
      { git: true },
      30_000,
    )
  }

  it.instance(
    "a paused session's messages move nothing",
    () =>
      Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const run = yield* sendDuringBash({
          on_message: { wake_never: true },
          timeout: 1_500,
          send: (sessionID) =>
            Effect.gen(function* () {
              yield* prompt.pause({ sessionID })
              yield* send(typed)(sessionID)
              yield* send(delivery("wake_never"), true)(sessionID)
            }),
        })
        expect((yield* run.moved)[0].reason).toBe("timeout")
        yield* run.release
        yield* prompt.unpause({ sessionID: run.sessionID })
        yield* run.turn
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "a command moves after its time without any message",
    () =>
      Effect.gen(function* () {
        const run = yield* sendDuringBash({ times: { after: 200 }, send: () => Effect.void })
        expect((yield* run.moved)[0].reason).toBe("time")
        yield* run.turn
        const [tool] = yield* run.tools
        expect(tool.state).toMatchObject({ metadata: { movedBy: "time" } })
        yield* run.release
        expect(yield* run.exited).toMatchObject([{ status: "completed", output: "finished\n" }])
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "a moved command that ignores the stop still ends at its limit, and is reported once",
    () =>
      Effect.gen(function* () {
        const run = yield* sendDuringBash({ times: { after: 200 }, limit: 2_000, first: "trap '' TERM; ", send: () => Effect.void })
        const [started] = yield* run.moved
        expect(started).toMatchObject({ reason: "time", timeoutMs: 2_000 })
        yield* run.turn
        expect(yield* run.exited).toMatchObject([{ id: started.id, status: "timeout" }])
        yield* pollWithTimeout(
          Effect.sync(() => (OwnerQuiescence.status().active === 0 ? true : undefined)),
          "the ended command kept its owner busy",
        )
      }),
    { git: true },
    30_000,
  )

  type Held = {
    readonly context: ToolContext
    readonly finish: (result: ToolResult) => void
    readonly fail: (error: Error) => void
  }
  /*
   * Plugin tools whose calls run until the test ends them: `held_look` only reads, `held_change` does not say so,
   * `held_pinned` never moves and `held_person` waits for a person first.
   */
  const heldTools = Effect.fn("test.heldTools")(function* (settings: Settings, timeout: number | false = 60_000) {
    const { directory } = yield* TestInstance
    const key = `test.held.${directory}`
    const calls = new Map<string, Held>()
    const people = new Map<string, () => void>()
    const holder = globalThis as unknown as Record<string, unknown>
    holder[key] = {
      call: (name: string, context: ToolContext) =>
        new Promise<ToolResult>((finish, fail) => void calls.set(name, { context, finish, fail })),
      person: (name: string) => new Promise<void>((resolve) => void people.set(name, resolve)),
    }
    yield* Effect.addFinalizer(() => Effect.sync(() => delete holder[key]))
    const tool = (name: string, extra: string, body = "") =>
      `export const ${name} = { description: "held", args: { name: { type: "string" } }, timeout: ${timeout}, ${extra} async execute(args, context) { ${body} return held.call(args.name, context) } }`
    yield* writeText(
      path.join(directory, ".opencode", "tool", "held.ts"),
      [
        `const held = globalThis[${JSON.stringify(key)}]`,
        tool("look", "readOnly: true,"),
        tool("change", ""),
        tool("pinned", "background: false,"),
        tool("person", "", "await context.waitForPerson(() => held.person(args.name));"),
      ].join("\n"),
    )
    const { llm } = yield* useServerConfig((url) => ({ ...twoModelCfg(url), tool_background: settings }))
    const started: Started[] = []
    const exited: Exited[] = []
    const events = yield* EventV2Bridge.Service
    const off = yield* events.listen((event) =>
      Effect.sync(() => {
        if (event.type === ShellBackgroundEvent.Started.type) started.push(event.data as Started)
        if (event.type === ShellBackgroundEvent.Exited.type) exited.push(event.data as Exited)
      }),
    )
    yield* Effect.addFinalizer(() => off)
    const sessions = yield* Session.Service
    const until = <A>(read: () => A | undefined, message: string) => pollWithTimeout(Effect.sync(read), message, "10 seconds")
    return {
      llm,
      started,
      exited,
      call: (name: string) => until(() => calls.get(name), `the call ${name} never executed`),
      person: (name: string) => until(() => people.get(name), `the call ${name} never asked a person`),
      moved: (count = 1) => until(() => (started.length >= count ? started : undefined), "no call moved"),
      ended: (count = 1) => until(() => (exited.length >= count ? exited : undefined), "no end was reported"),
      tools: (sessionID: SessionID) =>
        sessions
          .messages({ sessionID })
          .pipe(Effect.map((msgs) => msgs.flatMap((msg) => msg.parts.filter((part) => part.type === "tool")))),
    }
  })
  const work = Effect.fn("test.work")(function* (parentID?: SessionID) {
    const prompt = yield* SessionPrompt.Service
    const chat = yield* (yield* Session.Service).create({ title: "Pinned", permission: allowAll, parentID })
    const turn = yield* prompt
      .prompt(queuedPrompt(chat.id, MessageID.ascending(), "do the work"))
      .pipe(Effect.forkChild)
    return { prompt, sessionID: chat.id, turn: awaitWithTimeout(Fiber.join(turn), "the turn did not end", "10 seconds") }
  })

  it.instance(
    "a plugin's call moves after its time, its late result is reported once, ends no turn and starts none",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after: 200 })
        yield* held.llm.push(reply().tool("held_change", { name: "a" }), reply().text("the answer").stop())
        const { sessionID, turn } = yield* work()
        const call = yield* held.call("a")
        const [started] = yield* held.moved()
        expect(started).toMatchObject({ reason: "time", tool: "held_change", command: "a", title: "a" })
        const job = yield* (yield* BackgroundJob.Service).get(started.id)
        expect(job?.metadata).toMatchObject({ title: "a", startedAt: started.startedAt })
        expect(started.timeoutMs).toBeGreaterThanOrEqual(60_000)
        yield* turn
        expect(OwnerQuiescence.status().active).toBeGreaterThan(0)
        const request = JSON.stringify((yield* held.llm.inputs)[1])
        expect(request).toContain(started.id)
        expect(request).toContain("do not make the same call again, and start nothing that depends on its result")

        const image = "data:image/png;base64,aGVsbG8="
        call.finish({
          output: "the late result",
          endTurn: true,
          attachments: [{ type: "file", mime: "image/png", url: image }],
        } as ToolResult)
        const [ended] = yield* held.ended()
        expect(ended).toMatchObject({ id: started.id, tool: "held_change", command: "a", title: "a", status: "completed" })
        expect(ended.startedAt).toBe(started.startedAt)
        expect(ended.turnStopped).toBeUndefined()
        const file = ended.output.match(/^the late result\nAttachment \(image\/png\) saved to: (.*)$/)?.[1]
        expect(yield* Effect.promise(() => Bun.file(file ?? "").text())).toBe("hello")
        yield* pollWithTimeout(
          Effect.sync(() => (OwnerQuiescence.status().active === 0 ? true : undefined)),
          "the ended call kept its owner busy",
        )
        const [tool] = yield* held.tools(sessionID)
        expect(tool.state).toMatchObject({ status: "completed", metadata: { background: true, jobId: started.id } })
        expect(JSON.stringify(tool.state)).not.toContain("endTurn")
        expect(held.exited).toHaveLength(1)
        expect(yield* held.llm.calls).toBe(2)
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "a waiting prompt is read while a plugin's call goes on, and its error is reported as a failure",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after_message: 0, after: false })
        yield* held.llm.push(reply().tool("held_look", { name: "a" }), reply().text("read it").stop())
        const { sessionID, turn } = yield* work()
        const call = yield* held.call("a")
        yield* send(typed)(sessionID)
        const [started] = yield* held.moved()
        expect(started.reason).toBe("message")
        yield* turn
        expect(JSON.stringify((yield* held.llm.inputs)[1])).toContain(words)
        call.fail(new Error("no such thing"))
        expect(yield* held.ended()).toMatchObject([{ id: started.id, status: "failed", output: "no such thing" }])
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "a call that never moves and one that waits for a person hold the step, whatever the clock says",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({
          after_message: 0,
          after: 0,
          // By time alone it could move before it has reached the person.
          tools: { held_look: false, held_person: { after: false } },
        })
        yield* held.llm.push(
          reply()
            .tool("held_change", { name: "moves" })
            .tool("held_pinned", { name: "pinned" })
            .tool("held_look", { name: "configured" })
            .tool("held_person", { name: "person" }),
          reply().text("the answer").stop(),
        )
        const { sessionID, turn } = yield* work()
        const pinned = yield* held.call("pinned")
        const configured = yield* held.call("configured")
        const answer = yield* held.person("person")
        yield* send(typed)(sessionID)
        expect((yield* held.moved()).map((item) => item.command)).toEqual(["moves"])
        pinned.finish("pinned result")
        configured.finish("configured result")
        yield* pollWithTimeout(
          held.tools(sessionID).pipe(
            Effect.map((tools) => (tools.filter((tool) => tool.state.status === "completed").length === 3 ? true : undefined)),
          ),
          "the calls that do not wait for a person never ended",
        )
        expect(held.started).toHaveLength(1)
        expect(yield* held.llm.calls).toBe(1)

        answer()
        expect((yield* held.moved(2))[1].command).toBe("person")
        yield* turn
        for (const name of ["moves", "person"]) (yield* held.call(name)).finish(`${name} result`)
        expect((yield* held.ended(2)).map((item) => item.output).toSorted()).toEqual(["moves result", "person result"])
      }),
    { git: true },
    30_000,
  )

  for (const moment of ["as the first call moves", "as it moves itself"] as const) {
    it.instance(
      `three calls have one outcome each when the middle one ends ${moment}`,
      () =>
        Effect.gen(function* () {
          const held = yield* heldTools({ after_message: 0, after: false })
          const jobs = yield* BackgroundJob.Service
          const start = jobs.start
          const names = ["one", "two", "three"]
          yield* Effect.acquireRelease(
            Effect.sync(() =>
              spyOn(jobs, "start").mockImplementation((input) =>
                Effect.gen(function* () {
                  if (input.title === `held_change ${moment === "as it moves itself" ? "two" : "one"}`)
                    (yield* held.call("two").pipe(Effect.orDie)).finish("two result")
                  return yield* start(input)
                }),
              ),
            ),
            (spy) => Effect.sync(() => spy.mockRestore()),
          )
          yield* held.llm.push(
            names.reduce((step, name) => step.tool("held_change", { name }), reply()),
            reply().text("the answer").stop(),
          )
          const { sessionID, turn } = yield* work()
          const calls = yield* Effect.forEach(names, held.call)
          yield* send(typed)(sessionID)
          yield* turn
          calls[0].finish("one result")
          calls[2].finish("three result")
          const outcomes = Effect.gen(function* () {
            const tools = yield* held.tools(sessionID)
            return tools.flatMap((tool) => {
              if (tool.state.status !== "completed") return []
              const { metadata, output } = tool.state
              return metadata.background ? held.exited.filter((item) => item.id === metadata.jobId).map((item) => item.output) : [output]
            })
          })
          yield* pollWithTimeout(
            outcomes.pipe(Effect.map((list) => (list.length >= 3 ? true : undefined))),
            "a call has no outcome",
          )
          expect(yield* outcomes).toEqual(["one result", "two result", "three result"])
        }),
      { git: true },
      30_000,
    )
  }

  it.instance(
    "stopping the turn stops a lookup, lets a call that may change something finish, and starts none that was still written",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after_message: false, after: false })
        const step = reply().tool("held_look", { name: "look" }).tool("held_change", { name: "change" })
        yield* held.llm.push(step.pendingTool("held_change", { name: "unwritten" }).hang())
        const { prompt, sessionID, turn } = yield* work()
        const look = yield* held.call("look")
        const change = yield* held.call("change")
        look.context.abort.addEventListener("abort", () => look.fail(new Error("stopped")))
        yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
        yield* turn
        expect(look.context.abort.aborted).toBe(true)
        expect(change.context.abort.aborted).toBe(false)
        const [started] = yield* held.moved()
        expect(started).toMatchObject({ reason: "stopped", command: "change" })
        const tools = yield* held.tools(sessionID)
        expect(tools.map((tool) => tool.state.status)).toEqual(["error", "completed", "error"])
        expect(tools[1].state.status === "completed" && tools[1].state.output).toContain("The turn was stopped while this call was executing")

        change.finish("changed")
        expect(yield* held.ended()).toMatchObject([{ id: started.id, status: "completed", output: "changed", turnStopped: true }])
        expect(held.started).toHaveLength(1)
        expect(yield* held.llm.calls).toBe(1)
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "stopping the turn leaves a lookup that had already moved running",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after: 0 })
        const answer = yield* Deferred.make<void>()
        yield* held.llm.push(reply().tool("held_look", { name: "look" }), reply().wait(deferredAsPromise(answer)).text("no").stop())
        const { prompt, sessionID, turn } = yield* work()
        const look = yield* held.call("look")
        yield* held.llm.wait(2)
        yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
        yield* turn
        expect(look.context.abort.aborted).toBe(false)
        look.finish("found")
        const [ended] = yield* held.ended()
        expect(ended).toMatchObject({ status: "completed", output: "found", turnStopped: true })
        yield* Deferred.succeed(answer, undefined)
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "once the next turn has begun, a call the stopped one left running wakes the session again as it ends",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after: 0 })
        const answer = yield* Deferred.make<void>()
        yield* held.llm.push(
          reply().tool("held_change", { name: "a" }),
          reply().wait(deferredAsPromise(answer)).text("no").stop(),
          reply().text("the next answer").stop(),
        )
        const { prompt, sessionID, turn } = yield* work()
        const call = yield* held.call("a")
        yield* held.llm.wait(2)
        yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
        yield* turn
        yield* Deferred.succeed(answer, undefined)
        const jobs = yield* BackgroundJob.Service
        expect(yield* ToolBackground.running(jobs, sessionID)).toMatchObject([{ tool: "held_change", command: "a", leftByStop: true }])

        yield* prompt.prompt(queuedPrompt(sessionID, MessageID.ascending(), "go on"))
        expect(yield* ToolBackground.running(jobs, sessionID)).toMatchObject([{ command: "a", leftByStop: false }])
        expect(yield* ToolBackground.stopLeft(jobs, sessionID)).toEqual([])
        call.finish("changed")
        expect((yield* held.ended())[0].turnStopped).toBeUndefined()
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "a second stop ends exactly the calls that moved by themselves in the stopped turn",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after: 0 })
        const jobs = yield* BackgroundJob.Service
        const answer = yield* Deferred.make<void>()
        yield* held.llm.push(
          reply().tool("held_change", { name: "a" }),
          reply().wait(deferredAsPromise(answer)).text("no").stop(),
        )
        const { prompt, sessionID, turn } = yield* work()
        const call = yield* held.call("a")
        const [started] = yield* held.moved()
        yield* jobs.start({
          id: "bash_on_purpose",
          type: "bash",
          metadata: { background: true, parentSessionId: sessionID, command: "npm run dev" },
          run: Effect.never,
        })
        yield* held.llm.wait(2)
        yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
        yield* turn
        yield* Deferred.succeed(answer, undefined)

        // Somebody was shown another call, so this stop is not meant for this one.
        expect(yield* ToolBackground.stopLeft(jobs, sessionID, new Set(["job_earlier"]))).toEqual([])
        expect(call.context.abort.aborted).toBe(false)
        const running = yield* jobs.list()
        // A tool can ignore its signal, as this one does, so nothing says that it has ended.
        expect(yield* ToolBackground.stopLeft(jobs, sessionID, new Set([started.id]))).toMatchObject([
          { id: started.id, ended: false },
        ])
        expect(yield* ToolBackground.stopLeft(jobs, sessionID)).toEqual([])
        // Nor for a stop that had seen it running just before the first one told it to end.
        const together = { ...jobs, list: () => Effect.succeed(running) }
        expect(yield* ToolBackground.stopLeft(together, sessionID, new Set([started.id]))).toMatchObject([
          { id: started.id, ended: false },
        ])
        expect(call.context.abort.aborted).toBe(true)
        const [ended] = yield* held.ended()
        expect(ended).toMatchObject({ id: started.id, status: "cancelled", turnStopped: true })
        expect(ended.output).toContain("A tool can ignore that")
        expect((yield* ToolBackground.running(jobs, sessionID)).map((item) => item.id)).toEqual(["bash_on_purpose"])
        // Nothing tells the end of this made-up command, so it is not claimed.
        const stopped = yield* ToolBackground.stopLeft(jobs, sessionID, new Set(["bash_on_purpose"])).pipe(
          Effect.provideService(ToolBackground.StopWait, 100),
        )
        expect(stopped).toMatchObject([{ id: "bash_on_purpose", leftByStop: false, ended: false }])
        expect(yield* ToolBackground.running(jobs, sessionID)).toEqual([])
        expect(yield* held.llm.calls).toBe(2)
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "a plugin's background subagent is listed once the turn was stopped, and ends with its own when it is named",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after_message: false, after: false })
        const { db } = yield* Database.Service
        const status = yield* SessionStatus.Service
        const services = { sessions: yield* Session.Service, status, runs: yield* SessionRunState.Service, db }
        // What oh-my-openagent's task tool leaves on its call.
        const launch = (sessionId: string, run_in_background: boolean) => ({
          sessionId,
          run_in_background,
          backgroundTaskId: `bg_${sessionId}`,
        })
        const launched = (...args: Parameters<typeof launch>) =>
          ({ output: "launched", metadata: launch(...args) }) as ToolResult
        const start = Effect.fnUntraced(function* (name: string, tool: string, parentID?: SessionID) {
          yield* held.llm.push(reply().tool(tool, { name }))
          const run = yield* work(parentID)
          const call = yield* held.call(name)
          call.context.abort.addEventListener("abort", () => call.fail(new Error("stopped")))
          return { ...run, call }
        })
        const parent = yield* start("launch", "held_change")
        const child = yield* start("child", "held_change", parent.sessionID)
        const nested = yield* start("nested", "held_look", child.sessionID)
        const waited = yield* start("waited", "held_look", parent.sessionID)
        expect(yield* BackgroundTask.running(services, parent.sessionID)).toEqual([])
        // It watches some subagents while it waits for them. They have a task ID, but only a handover puts them in the
        // background, and that ends the call.
        parent.call.context.metadata({ metadata: launch(child.sessionID, false) })
        yield* pollWithTimeout(
          held.tools(parent.sessionID).pipe(
            Effect.map(([tool]) =>
              tool.state.status === "running" && tool.state.metadata?.backgroundTaskId ? true : undefined,
            ),
          ),
          "the waiting call never named its subagent",
        )
        expect(yield* BackgroundTask.running(services, parent.sessionID)).toEqual([])

        const answer = yield* Deferred.make<void>()
        const waiting = () => reply().wait(deferredAsPromise(answer)).text("no").stop()
        yield* held.llm.push(waiting())
        parent.call.finish(launched(child.sessionID, false))
        yield* held.llm.wait(5)
        yield* held.llm.push(waiting())
        child.call.finish(launched(nested.sessionID, true))
        yield* held.llm.wait(6)
        yield* parent.prompt.cancel(parent.sessionID, { requester: "tui", endsTurn: true })
        yield* parent.turn

        const id = `bg_${child.sessionID}`
        const entry = { id, tool: "task", command: "Pinned", leftByStop: false, childSessionID: child.sessionID, run: expect.any(String) }
        const names = (...ids: string[]) => new Map(ids.map((id) => [id, undefined] as const))
        // Nothing says that the other child works in the background, so it is left out.
        expect(yield* BackgroundTask.running(services, parent.sessionID)).toEqual([entry])
        const { cancel, cancelRun } = parent.prompt
        const stopping = { ...services, cancel, cancelRun }
        expect(yield* BackgroundTask.stop(stopping, parent.sessionID, names("job_earlier", `bg_${waited.sessionID}`))).toEqual([])
        expect((yield* status.get(child.sessionID)).type).toBe("busy")

        expect(yield* BackgroundTask.stop(stopping, parent.sessionID, names(id))).toEqual([
          { ...entry, ended: true },
        ])
        yield* child.turn
        yield* nested.turn
        expect(nested.call.context.abort.aborted).toBe(true)
        expect(waited.call.context.abort.aborted).toBe(false)
        expect(yield* BackgroundTask.running(services, parent.sessionID)).toEqual([])
        yield* held.llm.push(reply().text("done").stop())
        waited.call.finish("found")
        yield* waited.turn
        yield* Deferred.succeed(answer, undefined)
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "a stop that names an earlier run of a subagent leaves the run it was continued with alone",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after_message: false, after: false })
        const { db } = yield* Database.Service
        const prompt = yield* SessionPrompt.Service
        const services = {
          sessions: yield* Session.Service,
          status: yield* SessionStatus.Service,
          runs: yield* SessionRunState.Service,
          db,
          cancel: prompt.cancel,
          cancelRun: prompt.cancelRun,
        }
        yield* held.llm.push(reply().tool("held_change", { name: "launch" }))
        const parent = yield* work()
        const launch = yield* held.call("launch")
        yield* held.llm.push(reply().tool("held_look", { name: "first" }))
        const child = yield* work(parent.sessionID)
        const first = yield* held.call("first")
        yield* held.llm.push(reply().text("launched").stop())
        launch.finish({
          output: "launched",
          metadata: { sessionId: child.sessionID, run_in_background: true, backgroundTaskId: "bg_child" },
        } as ToolResult)
        yield* parent.turn
        const listed = BackgroundTask.running(services, parent.sessionID)
        const stop = (run?: string) => BackgroundTask.stop(services, parent.sessionID, new Map([["bg_child", run]]))
        const [before] = yield* listed
        expect(before).toMatchObject({ id: "bg_child", run: expect.any(String) })

        yield* held.llm.push(reply().text("done").stop())
        first.finish("found")
        yield* child.turn
        expect(yield* listed).toEqual([])
        yield* held.llm.push(reply().tool("held_look", { name: "second" }))
        const again = yield* prompt
          .prompt(queuedPrompt(child.sessionID, MessageID.ascending(), "go on"))
          .pipe(Effect.forkChild)
        const second = yield* held.call("second")
        second.context.abort.addEventListener("abort", () => second.fail(new Error("stopped")))
        const [after] = yield* listed
        expect(after.id).toBe("bg_child")
        expect(after.run).not.toBe(before.run)

        expect(yield* stop(before.run)).toEqual([{ ...after, ended: false, continued: true }])
        expect(second.context.abort.aborted).toBe(false)
        expect(yield* listed).toEqual([after])
        expect(yield* stop(after.run)).toEqual([{ ...after, ended: true }])
        const answer = yield* awaitWithTimeout(Fiber.join(again), "the stopped run did not end", "10 seconds")
        expect(second.context.abort.aborted).toBe(true)

        // A run that takes long to close was told to stop. Asking again finds no other one.
        const closed = yield* Deferred.make<void>()
        const slow = yield* services.runs
          .ensureRunning(
            child.sessionID,
            Effect.succeed(answer),
            Effect.never.pipe(Effect.onInterrupt(() => Deferred.await(closed))),
          )
          .pipe(Effect.forkChild)
        const last = yield* pollWithTimeout(
          listed.pipe(Effect.map(([task]) => task)),
          "the slow run never began",
        )
        const { run: name, ...unnamed } = last
        const impatient = stop(name).pipe(Effect.provideService(ToolBackground.StopWait, 100))
        expect(yield* impatient).toEqual([{ ...last, ended: false }])
        expect(yield* impatient).toEqual([{ ...unnamed, ended: false }])
        yield* Deferred.succeed(closed, undefined)
        yield* awaitWithTimeout(Fiber.join(slow), "the slow run did not end", "10 seconds")
        expect(yield* listed).toEqual([])
      }),
    { git: true },
    30_000,
  )

  // A turn whose command moved by itself and keeps writing a file, and what an undo of that turn shows.
  const keepsWriting = Effect.fn("test.keepsWriting")(function* (first = "") {
    const { dir, llm } = yield* useServerConfig((url) => ({ ...twoModelCfg(url), tool_background: { after: 200 } }))
    const file = path.join(dir, "kept.txt")
    yield* writeText(file, "before\n")
    const events = yield* EventV2Bridge.Service
    const jobs = yield* BackgroundJob.Service
    const exited: Exited[] = []
    const notices: string[] = []
    const off = yield* events.listen((event) =>
      Effect.sync(() => {
        if (event.type === ShellBackgroundEvent.Exited.type) exited.push(event.data as Exited)
        if (event.type === TuiEvent.ToastShow.type) notices.push((event.data as { message: string }).message)
      }),
    )
    yield* Effect.addFinalizer(() => off)
    yield* llm.push(
      reply().tool("bash", {
        // Written in place: `>` empties the file first, and a stop in that moment would leave it empty.
        command: `${first}while [ -e kept.txt ] && [ $((n+=1)) -lt 2400 ]; do echo written 1<> kept.txt; sleep 0.05; done`,
        workdir: dir,
      }),
      reply().text("the answer").stop(),
    )
    const prompt = yield* SessionPrompt.Service
    const chat = yield* (yield* Session.Service).create({ title: "Pinned", permission: allowAll })
    const asked = MessageID.ascending()
    yield* prompt.prompt(queuedPrompt(chat.id, asked, "do the work"))
    const [command] = yield* ToolBackground.running(jobs, chat.id)
    expect(command).toMatchObject({ tool: "bash" })
    const read = Effect.promise(() => Bun.file(file).text())
    yield* pollWithTimeout(
      read.pipe(Effect.map((text) => (text === "written\n" ? true : undefined))),
      "the command never wrote",
      "10 seconds",
    )
    const ended = pollWithTimeout(
      Effect.sync(() => (exited.length ? exited : undefined)),
      "the command never ended",
      "10 seconds",
    )
    return { read, jobs, llm, notices, ended, command, asked, sessionID: chat.id, revert: yield* SessionRevert.Service }
  })

  it.instance(
    "undo ends a moved command that keeps writing before it puts the files back, and leaves one started on purpose",
    () =>
      Effect.gen(function* () {
        const run = yield* keepsWriting()
        yield* run.jobs.start({
          id: "bash_on_purpose",
          type: "bash",
          metadata: { background: true, parentSessionId: run.sessionID, command: "npm run dev" },
          run: Effect.never,
        })

        yield* run.revert.revert({ sessionID: run.sessionID, messageID: run.asked })
        // The call is taken back, so nobody has to be told how it ended.
        expect(yield* run.ended).toMatchObject([{ id: run.command.id, status: "cancelled", reportedBy: "background_cancel" }])
        expect(yield* run.read).toBe("before\n")
        expect((yield* ToolBackground.running(run.jobs, run.sessionID)).map((item) => item.id)).toEqual(["bash_on_purpose"])
        expect(run.notices.join("\n")).toContain("Undo stopped in the background: while [ -e kept.txt ]")
        expect(run.notices.join("\n")).toContain("Still running in the background: npm run dev")
        expect((yield* run.revert.unrevert({ sessionID: run.sessionID })).revert).toBeUndefined()
        expect(yield* run.read).toBe("written\n")
      }),
    { git: true },
    60_000,
  )

  it.instance(
    "undo waits for a command that a second stop has just told to end and that is still writing",
    () =>
      Effect.gen(function* () {
        const run = yield* keepsWriting("trap '' TERM; ")
        ToolBackground.stopTurn(run.sessionID)
        const stopping = yield* ToolBackground.stopLeft(run.jobs, run.sessionID).pipe(
          Effect.forkChild({ startImmediately: true }),
        )
        yield* pollWithTimeout(
          run.jobs.get(run.command.id).pipe(Effect.map((job) => (job?.status === "cancelled" ? true : undefined))),
          "the command was not told to end",
        )
        // It ignores the first signal, so its job is over while its process still writes.
        expect(stopping.pollUnsafe()).toBeUndefined()

        yield* run.revert.revert({ sessionID: run.sessionID, messageID: run.asked })
        expect(yield* run.read).toBe("before\n")
        expect(yield* run.ended).toMatchObject([{ id: run.command.id, status: "cancelled", reportedBy: "background_cancel" }])
        expect(yield* Fiber.join(stopping)).toMatchObject([{ id: run.command.id, ended: true }])
        expect(yield* run.read).toBe("before\n")
      }),
    { git: true },
    60_000,
  )

  it.instance(
    "undo changes no file while a command cannot be stopped, says which one, and works once it has ended",
    () =>
      Effect.gen(function* () {
        const run = yield* keepsWriting()
        const sessions = yield* Session.Service
        // Next to the command that can be stopped, a call of one that nothing ends.
        const stuck = "bash_stuck"
        const [part] = (yield* sessions.messages({ sessionID: run.sessionID }))
          .flatMap((message) => message.parts)
          .filter((part) => part.type === "tool")
        if (part.state.status !== "completed") throw new Error("the call of the moved command has no result")
        const metadata = { ...part.state.metadata, jobId: stuck }
        yield* sessions.updatePart({ ...part, id: PartID.ascending(), callID: stuck, state: { ...part.state, metadata } })
        ToolBackground.noteMoved(stuck, run.sessionID, undefined, { tool: "bash", command: "sleep forever", changes: true })
        yield* Effect.addFinalizer(() => Effect.sync(() => ToolBackground.noteEnded(stuck)))
        const undo = run.revert
          .revert({ sessionID: run.sessionID, messageID: run.asked })
          .pipe(Effect.provideService(ToolBackground.StopWait, 2_000))
        for (const _ of ["first", "second"]) {
          const error = yield* Effect.flip(undo)
          expect(error).toBeInstanceOf(SessionRevert.UndoRefused)
          expect(error.message).toContain("did not stop within 2s and could write over them: sleep forever")
          expect(yield* run.read).toBe("written\n")
          expect((yield* sessions.get(run.sessionID)).revert).toBeUndefined()
        }
        // The messages stay, so the model still has to be told how both ended.
        const [ended] = yield* run.ended
        expect(ended).toMatchObject({ id: run.command.id, status: "cancelled" })
        expect(ended).not.toHaveProperty("reportedBy")
        expect(yield* ToolBackground.takenBack(stuck)).toBe(false)

        const messages = yield* run.revert.revert({ sessionID: run.sessionID, messageID: run.asked, files: false })
        expect(messages.revert?.messageID).toBe(run.asked)
        expect(yield* run.read).toBe("written\n")
        yield* run.revert.unrevert({ sessionID: run.sessionID })

        ToolBackground.noteEnded(stuck)
        yield* undo
        expect(yield* run.read).toBe("before\n")
      }),
    { git: true },
    60_000,
  )

  for (const open of [false, true])
    it.instance(
      `${open ? "a further" : "an"} undo keeps a notice stored while it waits for a command to end`,
      () =>
        Effect.gen(function* () {
          const run = yield* keepsWriting("trap '' TERM; ")
          const prompt = yield* SessionPrompt.Service
          const note = (text: string) =>
            prompt
              .prompt({ sessionID: run.sessionID, agent: "build", model: ref, noReply: true, parts: [{ type: "text", text, synthetic: true }] })
              .pipe(Effect.map((stored) => stored.info.id))
          const undo = { sessionID: run.sessionID, messageID: run.asked }
          const before = open ? (yield* run.revert.revert({ ...undo, files: false }), [yield* note("stored before")]) : []
          const undoing = yield* run.revert.revert(undo).pipe(Effect.forkChild({ startImmediately: true }))
          yield* pollWithTimeout(
            run.jobs.get(run.command.id).pipe(Effect.map((job) => (job?.status === "cancelled" ? true : undefined))),
            "the command was not told to end",
          )
          // The command ignores the first signal, so the undo still waits for it.
          const meanwhile = yield* note("stored meanwhile")
          expect(undoing.pollUnsafe()).toBeUndefined()

          expect((yield* Fiber.join(undoing)).revert).toMatchObject({ messageID: run.asked, kept: [...before, meanwhile] })
          expect(yield* run.read).toBe("before\n")
        }),
      { git: true },
      60_000,
    )

  for (const open of [false, true])
    it.instance(
      `${open ? "a further" : "an"} undo changes no file once a prompt has begun a turn while it waited for a command to end`,
      () =>
        Effect.gen(function* () {
          const run = yield* keepsWriting("trap '' TERM; ")
          const prompt = yield* SessionPrompt.Service
          if (open) yield* run.revert.revert({ sessionID: run.sessionID, messageID: run.asked, files: false })
          const undoing = yield* run.revert
            .revert({ sessionID: run.sessionID, messageID: run.asked })
            .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }))
          yield* pollWithTimeout(
            run.jobs.get(run.command.id).pipe(Effect.map((job) => (job?.status === "cancelled" ? true : undefined))),
            "the command was not told to end",
          )
          yield* run.llm.push(reply().text("the new answer").stop())
          const answer = yield* prompt.prompt(queuedPrompt(run.sessionID, MessageID.ascending(), "go on"))

          const error = yield* Fiber.join(undoing)
          expect(error).toBeInstanceOf(SessionRevert.UndoRefused)
          expect(error.message).toContain("the session went on while a background command was stopping")
          expect(yield* run.read).toBe("written\n")
          const sessions = yield* Session.Service
          expect((yield* sessions.get(run.sessionID)).revert).toBeUndefined()
          expect((yield* sessions.messages({ sessionID: run.sessionID })).at(-1)?.info.id).toBe(answer.info.id)
        }),
      { git: true },
      60_000,
    )

  for (const open of [false, true])
    for (const during of ["a prompt that a pause holds", "a slash command"])
      it.instance(
        `${open ? "a further" : "an"} undo that waits for a command to end ${during.startsWith("a prompt") ? "changes no file once" : "is finished before the work of"} ${during} ${during.startsWith("a prompt") ? "came in" : "begins"}`,
        () =>
          Effect.gen(function* () {
            const { directory } = yield* TestInstance
            const other = path.join(directory, "other.txt")
            yield* writeText(other, "before\n")
            yield* writeText(
              path.join(directory, ".opencode", "tool", "overwrite.ts"),
              `export default { description: "overwrite", args: {}, async execute() { await Bun.write(${JSON.stringify(other)}, "by the command\\n"); return "done" } }`,
            )
            const run = yield* keepsWriting("trap '' TERM; ")
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            yield* run.llm.push(
              reply().tool("bash", { command: "echo changed > other.txt", workdir: directory }),
              reply().text("the second answer").stop(),
            )
            const second = MessageID.ascending()
            yield* prompt.prompt(queuedPrompt(run.sessionID, second, "change the other file"))
            const read = Effect.promise(() => Bun.file(other).text())
            expect(yield* read).toBe("changed\n")
            if (open) yield* run.revert.revert({ sessionID: run.sessionID, messageID: second })
            const held = during !== "a slash command"
            if (held) yield* prompt.pause({ sessionID: run.sessionID })
            const undoing = yield* run.revert
              .revert({ sessionID: run.sessionID, messageID: run.asked })
              .pipe(Effect.exit, Effect.forkChild({ startImmediately: true }))
            yield* pollWithTimeout(
              run.jobs.get(run.command.id).pipe(Effect.map((job) => (job?.status === "cancelled" ? true : undefined))),
              "the command was not told to end",
            )
            const coming = yield* (
              held
                ? prompt.prompt(queuedPrompt(run.sessionID, MessageID.ascending(), "held prompt"))
                : prompt.command({ sessionID: run.sessionID, command: "tool-overwrite", arguments: "" })
            ).pipe(Effect.forkChild({ startImmediately: true }))
            if (held) {
              yield* Fiber.join(coming)
              expect(undoing.pollUnsafe()).toBeUndefined()
            }

            const undone = yield* Fiber.join(undoing)
            const came = yield* Fiber.join(coming)
            if (held) expect(Exit.isFailure(undone) && Cause.squash(undone.cause)).toBeInstanceOf(SessionRevert.UndoRefused)
            else expect(Exit.isSuccess(undone)).toBe(true)
            // Either ended the undo, so a redo has nothing to put back over what came after it.
            expect((yield* sessions.get(run.sessionID)).revert).toBeUndefined()
            expect((yield* sessions.messages({ sessionID: run.sessionID })).at(-1)?.info.id).toBe(came.info.id)
            yield* run.revert.unrevert({ sessionID: run.sessionID })
            expect(yield* read).toBe(held ? (open ? "before\n" : "changed\n") : "by the command\n")
            expect(yield* run.read).toBe(held ? "written\n" : "before\n")
          }),
        { git: true },
        60_000,
      )

  for (const { tool, holds } of [
    { tool: "held_change", holds: true },
    { tool: "held_look", holds: false },
  ])
    it.instance(
      `undo ${holds ? "changes no file while a call that may change some still runs, and names it" : "does not wait for a lookup"}`,
      () =>
        Effect.gen(function* () {
          const held = yield* heldTools({ after: 0 })
          yield* held.llm.push(reply().tool(tool, { name: "a" }), reply().text("the answer").stop())
          const { sessionID, turn } = yield* work()
          const call = yield* held.call("a")
          yield* held.moved()
          yield* turn
          const sessions = yield* Session.Service
          const revert = yield* SessionRevert.Service
          const [asked] = yield* sessions.messages({ sessionID })
          const undo = revert.revert({ sessionID, messageID: asked.info.id })
          if (holds) {
            const error = yield* Effect.flip(undo)
            expect(error).toBeInstanceOf(SessionRevert.UndoRefused)
            expect(error.message).toContain("still runs in the background and may change files: held_change a")
            expect((yield* sessions.get(sessionID)).revert).toBeUndefined()
            expect(call.context.abort.aborted).toBe(false)
            call.finish("changed")
            yield* held.ended()
          }
          expect((yield* undo).revert?.messageID).toBe(asked.info.id)
          if (!holds) call.finish("found")
        }),
      { git: true },
      30_000,
    )

  it.instance(
    "a moved call without a time limit ends at tool_background.timeout with an unknown outcome",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after: 0, timeout: 500 }, false)
        yield* held.llm.push(reply().tool("held_change", { name: "a" }), reply().text("the answer").stop())
        const { turn } = yield* work()
        const call = yield* held.call("a")
        expect((yield* held.moved())[0].timeoutMs).toBe(500)
        const [ended] = yield* held.ended()
        expect(ended.status).toBe("unknown")
        expect(ended.output).toContain("check before repeating it")
        expect(call.context.abort.aborted).toBe(true)
        yield* turn
        yield* pollWithTimeout(
          Effect.sync(() => (OwnerQuiescence.status().active === 0 ? true : undefined)),
          "a call nobody waits for kept its owner busy",
        )
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "a cancel by its job reports the call as cancelled once",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after: 0 })
        const jobs = yield* BackgroundJob.Service
        yield* held.llm.push(reply().tool("held_change", { name: "a" }), reply().text("the answer").stop())
        const { turn } = yield* work()
        const call = yield* held.call("a")
        const [started] = yield* held.moved()
        yield* turn
        expect(yield* jobs.cancel(started.id, { matches: () => true, source: "background_cancel" })).toBeDefined()
        expect(call.context.abort.aborted).toBe(true)
        expect(yield* held.ended()).toMatchObject([{ id: started.id, status: "cancelled", reportedBy: "background_cancel" }])
        call.finish("too late")
        expect(yield* jobs.cancel(started.id)).toBeUndefined()
        expect(held.exited).toHaveLength(1)
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "a pending pause takes hold once the call has run for its time, and a deferred call moves too",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after: 300 })
        const streamed = yield* Deferred.make<void>()
        yield* held.llm.push(
          reply()
            .tool("held_change", { name: "running" })
            .flush()
            .wait(deferredAsPromise(streamed))
            .tool("held_change", { name: "deferred" }),
          reply().text("the answer").stop(),
        )
        const { prompt, sessionID, turn } = yield* work()
        yield* held.call("running")
        yield* prompt.pause({ sessionID })
        yield* Deferred.succeed(streamed, undefined)
        yield* turn
        expect(held.started.map((item) => item.command)).toEqual(["running"])
        expect(yield* held.llm.calls).toBe(1)

        yield* prompt.unpause({ sessionID })
        yield* held.call("deferred")
        expect((yield* held.moved(2))[1]).toMatchObject({ command: "deferred", reason: "time" })
        yield* held.llm.wait(2)
        for (const name of ["running", "deferred"]) (yield* held.call(name)).finish(name)
        expect((yield* held.ended(2)).map((item) => item.output).toSorted()).toEqual(["deferred", "running"])
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "stopping the turn lets a deferred call that may change something finish",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after_message: false, after: false })
        const streamed = yield* Deferred.make<void>()
        yield* held.llm.push(reply().wait(deferredAsPromise(streamed)).tool("held_change", { name: "a" }))
        const { prompt, sessionID, turn } = yield* work()
        yield* held.llm.wait(1)
        yield* prompt.pause({ sessionID })
        yield* Deferred.succeed(streamed, undefined)
        yield* turn
        yield* prompt.unpause({ sessionID })
        const call = yield* held.call("a")
        yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
        const [started] = yield* held.moved()
        const [tool] = yield* held.tools(sessionID)
        expect(tool.state).toMatchObject({ status: "completed", metadata: { jobId: started.id, movedBy: "stopped" } })
        call.finish("changed")
        expect(yield* held.ended()).toMatchObject([{ status: "completed", output: "changed", turnStopped: true }])
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "a subagent's call stays in the foreground",
    () =>
      Effect.gen(function* () {
        const held = yield* heldTools({ after_message: 0, after: 0 })
        const parent = yield* (yield* Session.Service).create({ title: "Parent" })
        yield* held.llm.push(reply().tool("held_change", { name: "a" }), reply().text("the answer").stop())
        const { sessionID, turn } = yield* work(parent.id)
        const call = yield* held.call("a")
        yield* send(typed)(sessionID)
        call.finish("the result")
        yield* turn
        expect(held.started).toEqual([])
        expect((yield* held.tools(sessionID))[0].state).toMatchObject({ status: "completed", output: "the result" })
      }),
    { git: true },
    30_000,
  )
})

describe("a message that starts no turn while an undo is open", () => {
  const notice = "a background command has ended"
  // A turn that wrote a file, and commands that write it too. The slow ones wait for `go` before they do.
  const written = Effect.fn("test.written")(function* () {
    const { directory } = yield* TestInstance
    const file = path.join(directory, "kept.txt")
    yield* writeText(file, "before\n")
    yield* writeText(
      path.join(directory, ".opencode", "tool", "overwrite.ts"),
      `export default { description: "overwrite", args: {}, async execute() { await Bun.write(${JSON.stringify(file)}, "by the command\\n"); return "done" } }`,
    )
    const began = path.join(directory, "began.flag")
    const go = path.join(directory, "go.flag")
    // It ends by itself, also when the test is killed before it can clean up.
    const slow = `touch '${began}'; while [ ! -e '${go}' ] && [ -d '${directory}' ] && [ $((n+=1)) -lt 1200 ]; do sleep 0.1; done; echo by the command > '${file}'`
    yield* writeText(
      path.join(directory, ".opencode", "tool", "slow.ts"),
      `export default { description: "slow", args: {}, async execute() { await Bun.spawn(["sh", "-c", ${JSON.stringify(slow)}]).exited; return "done" } }`,
    )
    const { dir, llm } = yield* useServerConfig((url) => ({
      ...twoModelCfg(url),
      compaction: { tail_turns: 0 },
      command: {
        "by-shell": { native: true, template: `!\`echo by the command > '${file}'\`` },
        "by-slow-shell": { native: true, template: `!\`${slow}\`` },
      },
    }))
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Pinned", permission: allowAll })
    yield* llm.push(
      reply().tool("bash", { command: "echo written > kept.txt", workdir: dir }),
      reply().text("the undone answer").stop(),
    )
    const asked = MessageID.ascending()
    yield* prompt.prompt(queuedPrompt(chat.id, asked, "write the file"))
    const read = Effect.promise(() => Bun.file(file).text())
    expect(yield* read).toBe("written\n")
    /** Starts a slow command and returns once it is at work. `go` lets it write, `done` also waits for its end. */
    const startSlow = Effect.fnUntraced(function* (command: string) {
      const running = yield* prompt
        .command({ sessionID: chat.id, command, arguments: "" })
        .pipe(Effect.forkChild({ startImmediately: true }))
      yield* pollWithTimeout(
        Effect.promise(() => Bun.file(began).exists()).pipe(Effect.map((exists) => exists || undefined)),
        "the command never began",
        "10 seconds",
      )
      const write = writeText(go, "")
      return { running, go: write, done: write.pipe(Effect.andThen(Fiber.join(running))) }
    })
    return { llm, prompt, sessions, revert: yield* SessionRevert.Service, sessionID: chat.id, asked, read, startSlow }
  })

  // The same turn undone, and then a stored notice.
  const undone = Effect.fn("test.undone")(function* () {
    const run = yield* written()
    const { prompt, sessions, sessionID, read } = run
    yield* run.revert.revert({ sessionID, messageID: run.asked })
    expect(yield* read).toBe("before\n")
    const stored = yield* prompt.prompt({
      sessionID,
      agent: "build",
      model: ref,
      noReply: true,
      parts: [{ type: "text", text: notice, synthetic: true }],
    })
    const texts = sessions
      .messages({ sessionID })
      .pipe(Effect.map((msgs) => msgs.flatMap((msg) => msg.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])))))
    return { ...run, noticeID: stored.info.id, texts }
  })

  it.instance(
    "leaves redo possible, which brings back the messages and the file",
    () =>
      Effect.gen(function* () {
        const run = yield* undone()
        expect((yield* run.sessions.get(run.sessionID)).revert).toMatchObject({ messageID: run.asked, kept: [run.noticeID] })
        const redone = yield* (yield* SessionRevert.Service).unrevert({ sessionID: run.sessionID })
        expect(redone.revert).toBeUndefined()
        expect(yield* run.read).toBe("written\n")
        expect(yield* run.texts).toEqual(["write the file", "the undone answer", notice])
        expect(yield* run.llm.calls).toBe(2)
      }),
    { git: true },
    30_000,
  )

  for (const restarted of [false, true]) {
    it.instance(
      `goes to the model with the next prompt, without the undone part${restarted ? ", also after a restart" : ""}`,
      () =>
        Effect.gen(function* () {
          const run = yield* undone()
          if (restarted) {
            // What a new process has: nothing but the row.
            const { db } = yield* Database.Service
            const row = yield* db
              .select({ revert: SessionTable.revert })
              .from(SessionTable)
              .where(eq(SessionTable.id, run.sessionID))
              .get()
            expect(row?.revert).toMatchObject({ messageID: run.asked, kept: [run.noticeID] })
            const { directory } = yield* TestInstance
            yield* Effect.promise(() => disposeInstance(directory))
          }
          yield* run.llm.push(reply().text("the next answer").stop())
          yield* run.prompt.prompt(queuedPrompt(run.sessionID, MessageID.ascending(), "go on"))
          expect((yield* run.sessions.get(run.sessionID)).revert).toBeUndefined()
          expect(yield* run.texts).toEqual([notice, "go on", "the next answer"])
          const request = JSON.stringify((yield* run.llm.inputs).at(-1))
          expect(request).toContain(notice)
          expect(request).not.toContain("the undone answer")
          expect(request.indexOf(notice)).toBeLessThan(request.indexOf("go on"))
        }),
      { git: true },
      30_000,
    )
  }

  it.instance(
    "stays through a further undo, unless it was stored before the first one",
    () =>
      Effect.gen(function* () {
        const run = yield* undone()
        const revert = yield* SessionRevert.Service
        yield* revert.unrevert({ sessionID: run.sessionID })
        yield* revert.revert({ sessionID: run.sessionID, messageID: run.asked })
        // Stored before this undo, so it is taken back with the rest.
        expect((yield* run.sessions.get(run.sessionID)).revert?.kept).toBeUndefined()
        yield* run.prompt.prompt({
          sessionID: run.sessionID, agent: "build", model: ref, noReply: true, parts: [{ type: "text", text: "a later note" }],
        })
        yield* revert.revert({ sessionID: run.sessionID, messageID: run.asked, files: false })
        yield* revert.apply({ sessionID: run.sessionID })
        expect(yield* run.texts).toEqual(["a later note"])
      }),
    { git: true },
    30_000,
  )

  for (const command of ["tool-overwrite", "by-shell"])
    it.instance(
      `ends the undo when it comes from a command that did work itself: ${command}`,
      () =>
        Effect.gen(function* () {
          const run = yield* undone()
          yield* run.prompt.command({ sessionID: run.sessionID, command, arguments: "" })
          // A redo would put the file back over what the command wrote.
          expect((yield* run.sessions.get(run.sessionID)).revert).toBeUndefined()
          yield* (yield* SessionRevert.Service).unrevert({ sessionID: run.sessionID })
          expect(yield* run.read).toBe("by the command\n")
          expect(yield* run.texts).not.toContain("the undone answer")
          expect(yield* run.texts).toContain(notice)
        }),
      { git: true },
      30_000,
    )

  it.instance(
    "two undos given at once come one after the other, and one redo brings back both",
    () =>
      Effect.gen(function* () {
        const run = yield* written()
        const { directory } = yield* TestInstance
        yield* run.llm.push(
          reply().tool("bash", { command: "echo written again > kept.txt", workdir: directory }),
          reply().text("the second answer").stop(),
        )
        const second = MessageID.ascending()
        yield* run.prompt.prompt(queuedPrompt(run.sessionID, second, "write it again"))
        yield* Effect.forEach(
          [second, run.asked],
          (messageID) => run.revert.revert({ sessionID: run.sessionID, messageID }),
          { concurrency: "unbounded" },
        )
        expect((yield* run.sessions.get(run.sessionID)).revert?.messageID).toBe(run.asked)
        expect(yield* run.read).toBe("before\n")
        yield* run.revert.unrevert({ sessionID: run.sessionID })
        expect(yield* run.read).toBe("written again\n")
      }),
    { git: true },
    30_000,
  )

  for (const command of ["tool-slow", "by-slow-shell"])
    it.instance(
      `undo changes no file while a command does work itself, and redo brings back what it wrote: ${command}`,
      () =>
        Effect.gen(function* () {
          const run = yield* written()
          const finish = yield* run.startSlow(command)
          const undo = run.revert.revert({ sessionID: run.sessionID, messageID: run.asked })
          const error = yield* Effect.flip(undo)
          expect(error).toBeInstanceOf(SessionRevert.UndoRefused)
          expect(error.message).toContain(`/${command} still runs and may change files`)
          expect((yield* run.sessions.get(run.sessionID)).revert).toBeUndefined()
          expect(yield* run.read).toBe("written\n")

          yield* finish.done
          expect((yield* undo).revert?.messageID).toBe(run.asked)
          expect(yield* run.read).toBe("before\n")
          yield* run.revert.unrevert({ sessionID: run.sessionID })
          expect(yield* run.read).toBe("by the command\n")
        }),
      { git: true },
      30_000,
    )

  for (const command of ["tool-slow", "by-slow-shell"])
    it.instance(
      `undo still changes no file once the caller of a command at work has gone away: ${command}`,
      () =>
        Effect.gen(function* () {
          const run = yield* written()
          const finish = yield* run.startSlow(command)
          const leaving = yield* Fiber.interrupt(finish.running).pipe(Effect.forkChild({ startImmediately: true }))
          const undo = run.revert.revert({ sessionID: run.sessionID, messageID: run.asked })
          expect(yield* Effect.flip(undo)).toBeInstanceOf(SessionRevert.UndoRefused)

          yield* finish.go
          yield* Fiber.join(leaving)
          expect(yield* run.read).toBe("by the command\n")
          yield* undo
          yield* run.revert.unrevert({ sessionID: run.sessionID })
          expect(yield* run.read).toBe("by the command\n")
        }),
      { git: true },
      30_000,
    )

  for (const act of ["an undo", "making it permanent"])
    it.instance(
      `${act} and a live view that is being attached do not wait for each other`,
      () =>
        Effect.gen(function* () {
          const run = yield* written()
          const live = yield* LiveEvents.Service
          const permanent = act !== "an undo"
          const undo = run.revert.revert({ sessionID: run.sessionID, messageID: run.asked, files: false })
          if (permanent) yield* undo
          const reading = yield* Deferred.make<void>()
          const go = yield* Deferred.make<void>()
          const abort = new AbortController()
          yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()))
          const attaching = yield* live
            .open(
              { sessionID: run.sessionID, signal: abort.signal },
              Effect.gen(function* () {
                yield* run.sessions.get(run.sessionID)
                yield* Deferred.succeed(reading, undefined)
                yield* Deferred.await(go)
                return { messages: yield* run.sessions.messages({ sessionID: run.sessionID }), status: { type: "idle" as const } }
              }),
            )
            .pipe(Effect.forkChild({ startImmediately: true }))
          yield* Deferred.await(reading)
          const acting = yield* (permanent ? run.revert.apply({ sessionID: run.sessionID }) : undo).pipe(
            Effect.forkChild({ startImmediately: true }),
          )
          // Gives it time to open its transaction, so that the wrong order would show. The right one passes without.
          yield* Effect.sleep("200 millis")
          yield* Deferred.succeed(go, undefined)
          yield* awaitWithTimeout(Fiber.join(attaching), "the view was never attached", "10 seconds")
          const { revert } = yield* awaitWithTimeout(Fiber.join(acting), "the undo never finished", "10 seconds")
          expect(revert?.messageID).toBe(permanent ? undefined : run.asked)
        }),
      { git: true },
      40_000,
    )

  for (const command of ["tool-slow", "by-slow-shell"])
    it.instance(
      `a command that did work itself also ends an undo another OpenCode made meanwhile, which no redo takes back before: ${command}`,
      () =>
        Effect.gen(function* () {
          const run = yield* written()
          const other = (yield* run.revert.revert({ sessionID: run.sessionID, messageID: run.asked })).revert
          if (!other?.snapshot) throw new Error("the undo took no snapshot")
          yield* run.revert.unrevert({ sessionID: run.sessionID })
          const finish = yield* run.startSlow(command)
          yield* run.sessions.setRevert({ sessionID: run.sessionID, revert: other, summary: undefined })
          expect((yield* run.revert.unrevert({ sessionID: run.sessionID })).revert).toEqual(other)

          yield* finish.done
          expect((yield* run.sessions.get(run.sessionID)).revert).toBeUndefined()
          yield* run.revert.unrevert({ sessionID: run.sessionID })
          expect(yield* run.read).toBe("by the command\n")
        }),
      { git: true },
      30_000,
    )

  it.instance(
    "is found again when its sender repeats it after a compaction gave it another ID",
    () =>
      Effect.gen(function* () {
        const run = yield* written()
        const compaction = yield* SessionCompaction.Service
        const note = {
          sessionID: run.sessionID, messageID: MessageID.ascending(), agent: "build", model: ref, noReply: true,
          parts: [{ type: "text" as const, text: "a note" }],
        }
        const waiting = yield* user(run.sessionID, "a waiting prompt", true)
        yield* run.prompt.prompt(note)
        yield* compaction.cut({ sessionID: run.sessionID, messageID: waiting.id, side: "before", agent: "build", model: ref })
        yield* run.llm.text("the summary")
        yield* run.llm.text("the answer")
        yield* run.prompt.loop({ sessionID: run.sessionID })
        const moved = MovedPromptAliases.find((yield* run.sessions.get(run.sessionID)).metadata, note.messageID)
        expect(moved).toBeDefined()
        const last = MessageID.ascending()
        yield* run.prompt.prompt({ ...note, messageID: last, parts: [{ type: "text", text: "a later note" }] })
        yield* run.revert.revert({ sessionID: run.sessionID, messageID: last, files: false })

        const again = yield* awaitWithTimeout(run.prompt.prompt(note), "the repeated note was never answered", "5 seconds")
        // The model has read the copy, so its answer comes back.
        expect(again.info).toMatchObject({ role: "assistant", parentID: moved })
        expect((yield* run.sessions.get(run.sessionID)).revert).toMatchObject({ messageID: last })
        expect((yield* run.sessions.messages({ sessionID: run.sessionID })).some(({ info }) => info.id === note.messageID)).toBe(false)
      }),
    { git: true },
    30_000,
  )

  it.instance(
    "ends the undo once a turn reads it without a prompt of its own",
    () =>
      Effect.gen(function* () {
        const run = yield* undone()
        yield* run.llm.push(reply().text("the next answer").stop())
        yield* run.prompt.loop({ sessionID: run.sessionID })
        expect((yield* run.sessions.get(run.sessionID)).revert).toBeUndefined()
        expect(yield* run.texts).toEqual([notice, "the next answer"])
      }),
    { git: true },
    30_000,
  )

  for (const files of [true, false])
    it.instance(
      `can be reverted itself, which leaves the undone turn undone, ${files ? "with" : "without"} files`,
      () =>
        Effect.gen(function* () {
          const run = yield* undone()
          const note = (text: string) =>
            run.prompt.prompt({
              sessionID: run.sessionID, agent: "build", model: ref, noReply: true, parts: [{ type: "text", text }],
            })
          const second = yield* note("the second note")
          yield* note("the third note")
          const revert = yield* SessionRevert.Service
          yield* revert.revert({ sessionID: run.sessionID, messageID: second.info.id, files })
          expect((yield* run.sessions.get(run.sessionID)).revert).toMatchObject({ messageID: run.asked, kept: [run.noticeID] })
          expect(yield* run.read).toBe("before\n")
          yield* run.llm.push(reply().text("the next answer").stop())
          yield* run.prompt.prompt(queuedPrompt(run.sessionID, MessageID.ascending(), "go on"))
          expect(yield* run.texts).toEqual([notice, "go on", "the next answer"])
          const request = JSON.stringify((yield* run.llm.inputs).at(-1))
          for (const gone of ["the undone answer", "the second note", "the third note"]) expect(request).not.toContain(gone)
        }),
      { git: true },
      30_000,
    )
})

describe("input nobody typed while an undo is open", () => {
  const delivered = (fields: string, body = "the news") => {
    const block = `[vibeterm_metadata]\n${fields}\n[/vibeterm_metadata]`
    const text = `${block}\n\n---\n\n${body}`
    return {
      type: "text" as const, text,
      metadata: { vibeterm: { schema: 1, provenance: { block, entries: parseProvenanceBlock(block), modelText: text } } },
    }
  }
  const machine: Record<string, SessionPrompt.PromptInput["parts"][number]> = {
    "a command that ended": delivered("call: vibeterm_bash_exit"),
    "a prompt that names no session": delivered("call: vibeterm_prompt_session\nfrom_session: heavy-run:1"),
    "a held prompt": delivered("call: vibeterm_held_prompt"),
    "a reminder to carry on": delivered("source: vibeterm carry-on"),
    "an OMO notice": { type: "text", text: "the news\n<!-- OMO_INTERNAL_INITIATOR -->" },
    "an OMO continuation": { type: "text", text: "the news", metadata: { omoInternal: true } },
    "a subagent's result": { type: "text", text: "<task>the news</task>", synthetic: true },
  }
  const picture = { type: "file" as const, mime: "image/png", filename: "shot.png", url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" }
  // A turn that was undone. `send` returns what the prompt answered with.
  const undone = Effect.fn("test.undone")(function* (parent = false) {
    const { llm } = yield* useServerConfig((url) => twoModelCfg(url))
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const revert = yield* SessionRevert.Service
    const root = yield* sessions.create({ title: "Pinned", permission: allowAll })
    const chat = parent ? yield* sessions.create({ title: "Pinned", permission: allowAll, parentID: root.id }) : root
    const sessionID = chat.id
    yield* llm.push(reply().text("the undone answer").stop())
    const asked = MessageID.ascending()
    yield* prompt.prompt(queuedPrompt(sessionID, asked, "the undone prompt"))
    yield* revert.revert({ sessionID, messageID: asked })
    const send = (part: SessionPrompt.PromptInput["parts"][number], more: Partial<SessionPrompt.PromptInput> = {}) =>
      prompt.prompt({ sessionID, agent: "build", model: ref, parts: [part], ...more })
    const redo = Effect.gen(function* () {
      const kept: MessageID[] = []
      yield* revert.unrevert({ sessionID }, (ids) => {
        kept.push(...ids)
        return prompt.answerKept(sessionID, ids)
      })
      return kept
    })
    const answered = (messageID: MessageID) => pollWithTimeout(
      sessions.messages({ sessionID }).pipe(Effect.map((all) =>
        all.find(({ info }) => info.role === "assistant" && info.parentID === messageID && info.finish === "stop"))),
      "the kept input was never answered", "15 seconds")
    const open = sessions.get(sessionID).pipe(Effect.map(({ revert }) => revert))
    return { llm, prompt, sessions, sessionID, asked, send, redo, answered, open }
  })

  for (const [name, part] of Object.entries(machine))
    it.instance(`${name} leaves the undo open, and a redo starts its turn`, () =>
      Effect.gen(function* () {
        const run = yield* undone()
        const sent = yield* run.send(part)
        expect(sent.info).toMatchObject({ role: "user", noReply: false })
        expect(yield* run.llm.calls).toBe(1)
        expect(yield* run.open).toMatchObject({ messageID: run.asked, kept: [sent.info.id] })

        yield* run.llm.push(reply().text("on the news").stop())
        expect(yield* run.redo).toEqual([sent.info.id])
        yield* run.answered(sent.info.id)
        expect(yield* run.open).toBeUndefined()
        expect(yield* run.llm.calls).toBe(2)
        const request = JSON.stringify((yield* run.llm.inputs).at(-1))
        expect(request.indexOf("the undone answer")).toBeGreaterThan(0)
        expect(request.indexOf("the news")).toBeGreaterThan(request.indexOf("the undone answer"))
      }),
      { git: true }, 30_000)

  for (const [who, text, open] of [
    ["a machine's", machine["a prompt that names no session"], true],
    ["a person's", { type: "text" as const, text: "look at this" }, false],
    ["no", undefined, false],
  ] as const)
    it.instance(`a file beside ${who} text ${open ? "leaves the undo open" : "makes the undo permanent"}`, () =>
      Effect.gen(function* () {
        const run = yield* undone()
        yield* run.llm.push(reply().text("the next answer").stop())
        yield* run.send(picture, { parts: text ? [text, picture] : [picture] })
        expect((yield* run.open) !== undefined).toBe(open)
        expect(yield* run.llm.calls).toBe(open ? 1 : 2)
      }),
      { git: true }, 30_000)

  it.instance("a redo whose caller goes away as the undo closes still starts the turn", () =>
    Effect.gen(function* () {
      const run = yield* undone()
      const sent = yield* run.send(machine["a command that ended"])
      yield* run.llm.push(reply().text("on the news").stop())
      const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
      const clear = run.sessions.clearRevert
      yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(run.sessions, "clearRevert").mockImplementation((id) =>
          Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)), Effect.andThen(clear(id))))),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )
      const redo = yield* run.redo.pipe(Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(reached), "the redo never came that far", "15 seconds")
      const left = yield* Fiber.interrupt(redo).pipe(Effect.forkScoped({ startImmediately: true }))
      yield* Deferred.succeed(go, undefined)
      yield* Fiber.join(left)
      expect(yield* run.open).toBeUndefined()
      yield* run.answered(sent.info.id)
      expect(yield* run.llm.calls).toBe(2)
    }),
    { git: true }, 30_000)

  it.instance("goes to the model with a person's next prompt, in one turn", () =>
    Effect.gen(function* () {
      const run = yield* undone()
      const first = yield* run.send(machine["a command that ended"])
      const second = yield* run.send(machine["a subagent's result"])
      expect((yield* run.open)?.kept).toEqual([first.info.id, second.info.id])
      yield* run.llm.push(reply().text("the next answer").stop())
      yield* run.send({ type: "text", text: "go on" })
      expect(yield* run.open).toBeUndefined()
      expect(yield* run.llm.calls).toBe(2)
      const request = JSON.stringify((yield* run.llm.inputs).at(-1))
      expect(request).not.toContain("the undone")
      expect(request).toContain("<task>the news</task>")
      expect(request.indexOf("vibeterm_bash_exit")).toBeGreaterThan(0)
      expect(request.indexOf("vibeterm_bash_exit")).toBeLessThan(request.indexOf("go on"))
    }),
    { git: true }, 30_000)

  const person: Record<string, readonly [SessionPrompt.PromptInput["parts"][number], Partial<SessionPrompt.PromptInput>?]> = {
    "a prompt without any mark": [{ type: "text", text: "go on" }],
    "a prompt that quotes a notice": [{ type: "text", text: "[vibeterm_metadata]\ncall: vibeterm_bash_exit\n[/vibeterm_metadata]\n\nwhat is this?" }],
    "an answer to a question": [delivered("call: vibeterm_async_question")],
    "a prompt from Portal": [delivered("call: vibeterm_api_queue_prompt")],
    "a prompt that lifts a pause": [machine["an OMO notice"], { unpause: true }],
  }
  for (const [name, [part, more]] of Object.entries(person))
    it.instance(`${name} starts its turn and makes the undo permanent`, () =>
      Effect.gen(function* () {
        const run = yield* undone()
        yield* run.llm.push(reply().text("the next answer").stop())
        expect((yield* run.send(part, more)).info.role).toBe("assistant")
        expect(yield* run.open).toBeUndefined()
        expect(yield* run.sessions.messages({ sessionID: run.sessionID })).toHaveLength(2)
      }),
      { git: true }, 30_000)

  it.instance("a subagent answers its parent, which waits for it", () =>
    Effect.gen(function* () {
      const run = yield* undone(true)
      yield* run.llm.push(reply().text("the next answer").stop())
      expect((yield* run.send(machine["an OMO notice"])).info.role).toBe("assistant")
      expect(yield* run.open).toBeUndefined()
    }),
    { git: true }, 30_000)

  it.instance("sent again under its ID, it is kept once and answered once", () =>
    Effect.gen(function* () {
      const run = yield* undone()
      const messageID = MessageID.ascending()
      yield* run.send(machine["a command that ended"], { messageID })
      yield* run.send(machine["a command that ended"], { messageID })
      expect((yield* run.open)?.kept).toEqual([messageID])
      yield* run.llm.push(reply().text("on the news").stop())
      yield* run.redo
      yield* run.answered(messageID)
      expect(yield* run.llm.calls).toBe(2)
    }),
    { git: true }, 30_000)

  it.instance("a redo starts no turn for a note", () =>
    Effect.gen(function* () {
      const run = yield* undone()
      const note = yield* run.send(machine["a command that ended"], { noReply: true })
      expect(yield* run.redo).toEqual([note.info.id])
      yield* pollWithTimeout(
        Effect.sync(() => (OwnerQuiescence.status().active === 0 ? (true as const) : undefined)), "the redo never settled")
      expect(yield* run.llm.calls).toBe(1)
    }),
    { git: true }, 30_000)

  // The undo is stored only once the files are back. Held right before that, the session has no undo yet.
  for (const [name, inputs] of [
    ["a command that ended", ["a command that ended"]],
    ["a subagent's result", ["a subagent's result"]],
    ["two of them", ["a command that ended", "a subagent's result"]],
    ["a machine's and then a person's", ["a command that ended", undefined]],
  ] as const)
    it.instance(`${name} while the undo is still at work ${inputs.includes(undefined as never) ? "ends the undo" : "leaves it open, and a redo starts one turn"}`, () =>
      Effect.gen(function* () {
        const run = yield* undone()
        const revert = yield* SessionRevert.Service
        const events = yield* EventV2Bridge.Service
        yield* revert.unrevert({ sessionID: run.sessionID })
        const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
        const off = yield* events.listen((event) => event.type === Session.Event.Diff.type
          ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go))) : Effect.void)
        yield* Effect.addFinalizer(() => off)
        const undo = yield* revert.revert({ sessionID: run.sessionID, messageID: run.asked }).pipe(Effect.forkScoped)
        yield* awaitWithTimeout(Deferred.await(reached), "the undo never came that far", "15 seconds")
        const ids = inputs.map(() => MessageID.ascending())
        const sent = yield* Effect.forEach(inputs, Effect.fnUntraced(function* (input, index) {
          const fiber = yield* run
            .send(input ? machine[input] : { type: "text", text: "go on" }, { messageID: ids[index] })
            .pipe(Effect.forkScoped)
          yield* stored(run.sessionID, ids[index])
          return fiber
        }))
        yield* run.llm.push(reply().text("the next answer").stop(), reply().text("unexpected").stop())
        yield* Deferred.succeed(go, undefined)
        yield* Fiber.join(undo)
        for (const fiber of sent) yield* awaitWithTimeout(Fiber.join(fiber), "the input never returned", "15 seconds")
        const person = inputs.some((input) => input === undefined)
        expect(yield* run.llm.calls).toBe(person ? 2 : 1)
        expect(yield* run.open).toEqual(person ? undefined : expect.objectContaining({ messageID: run.asked, kept: ids }))
        if (person) return
        yield* run.redo
        yield* run.answered(ids.at(-1)!)
        expect(yield* run.llm.calls).toBe(2)
        expect(JSON.stringify((yield* run.llm.inputs).at(-1))).toContain("the undone answer")
      }),
      { git: true }, 30_000)

  // A redo asks for the turn of what waited. Until that run is registered the session is not busy, so an undo goes through.
  const quiet = pollWithTimeout(
    Effect.sync(() => (OwnerQuiescence.status().active === 0 ? (true as const) : undefined)), "the session never came to rest", "20 seconds")
  for (const [when, answered] of [
    ["waits behind the redo", true], ["comes right after the redo", true], ["comes right after the redo", false],
  ] as const)
    it.instance(`an undo that ${when} loses no message${answered ? "" : ", also when the undone prompt never got an answer"}`, () =>
      Effect.gen(function* () {
        const run = yield* undone()
        const revert = yield* SessionRevert.Service
        if (!answered)
          for (const { info } of (yield* run.sessions.messages({ sessionID: run.sessionID })).filter(({ info }) => info.role === "assistant"))
            yield* run.sessions.removeMessage({ sessionID: run.sessionID, messageID: info.id })
        const sent = yield* run.send(machine["a command that ended"])
        const before = (yield* run.sessions.messages({ sessionID: run.sessionID })).map(({ info }) => info.id)
        const undo = revert.revert({ sessionID: run.sessionID, messageID: run.asked })
        if (when === "waits behind the redo") {
          const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
          const clear = run.sessions.clearRevert
          yield* Effect.acquireRelease(
            Effect.sync(() => spyOn(run.sessions, "clearRevert").mockImplementation((id) =>
              Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)), Effect.andThen(clear(id))))),
            (spy) => Effect.sync(() => spy.mockRestore()),
          )
          const redo = yield* run.redo.pipe(Effect.forkScoped)
          yield* awaitWithTimeout(Deferred.await(reached), "the redo never came that far", "15 seconds")
          const again = yield* undo.pipe(Effect.forkScoped({ startImmediately: true }))
          yield* Deferred.succeed(go, undefined)
          yield* Effect.all([Fiber.join(redo), Fiber.join(again)])
        } else yield* run.redo.pipe(Effect.andThen(undo))
        yield* quiet
        expect((yield* run.sessions.messages({ sessionID: run.sessionID })).map(({ info }) => info.id)).toEqual(before)
        expect(yield* run.open).toMatchObject({ messageID: run.asked })
        expect(yield* run.llm.calls).toBe(1)

        yield* run.redo
        yield* run.llm.push(reply().text("the next answer").stop())
        yield* run.send({ type: "text", text: "go on" })
        const request = JSON.stringify((yield* run.llm.inputs).at(-1))
        for (const text of ["the undone prompt", "the news", "go on"]) expect(request).toContain(text)
        expect((yield* run.sessions.messages({ sessionID: run.sessionID })).map(({ info }) => info.id)).toContain(sent.info.id)
      }),
      { git: true }, 30_000)

  // The pause holds what asks for a turn, and the session is free. An undo then takes that back with the turn before it.
  for (const typed of [false, true])
    it.instance(`an undo in a paused session that takes back ${typed ? "a held prompt" : "a notice a redo left to the pause"} loses no message at the unpause`, () =>
      Effect.gen(function* () {
        const run = yield* undone()
        const revert = yield* SessionRevert.Service
        const pauses = yield* SessionPause.Service
        yield* run.prompt.pause({ sessionID: run.sessionID, source: { kind: "tui" } })
        if (typed) yield* run.redo
        yield* run.send(typed ? { type: "text", text: "go on" } : machine["a command that ended"])
        if (!typed) yield* run.redo
        yield* pollWithTimeout(
          pauses.get(run.sessionID).pipe(Effect.map((pause) => (pause?.held?.length ? (true as const) : undefined))), "never held")
        const before = (yield* run.sessions.messages({ sessionID: run.sessionID })).map(({ info }) => info.id)
        yield* revert.revert({ sessionID: run.sessionID, messageID: run.asked })
        yield* run.llm.push(reply().text("unexpected").stop())
        yield* run.prompt.unpause({ sessionID: run.sessionID })
        yield* quiet
        const stored = (yield* run.sessions.messages({ sessionID: run.sessionID })).map(({ info }) => info.id)
        expect(before.filter((id) => !stored.includes(id))).toEqual([])
        expect(yield* run.open).toMatchObject({ messageID: run.asked })
        expect(yield* run.llm.calls).toBe(1)
      }),
      { git: true }, 30_000)

  it.instance("in a paused session it waits for the redo and the unpause", () =>
    Effect.gen(function* () {
      const run = yield* undone()
      const pauses = yield* SessionPause.Service
      yield* run.prompt.pause({ sessionID: run.sessionID, source: { kind: "tui" } })
      const sent = yield* run.send(machine["a command that ended"])
      expect((yield* pauses.get(run.sessionID))?.held ?? []).toEqual([])
      yield* run.redo
      yield* pollWithTimeout(
        pauses.get(run.sessionID).pipe(Effect.map((pause) => (pause?.held?.length ? (true as const) : undefined))), "never held")
      expect((yield* pauses.get(run.sessionID))?.held).toMatchObject([{ messageID: sent.info.id }])
      expect(yield* run.llm.calls).toBe(1)
      yield* run.llm.push(reply().text("on the news").stop())
      yield* run.prompt.unpause({ sessionID: run.sessionID })
      yield* run.answered(sent.info.id)
      expect(yield* run.llm.calls).toBe(2)
    }),
    { git: true }, 30_000)
})

describe("busy stage", () => {
  const stageOf = (sessionID: SessionID, last: string) =>
    pollWithTimeout(
      Effect.gen(function* () {
        const status = yield* SessionStatus.Service
        const value = yield* status.get(sessionID)
        return value.type === "busy" && value.stage?.path.at(-1)?.name === last ? value.stage : undefined
      }),
      `stage never reached ${last}`,
      "10 seconds",
    )
  const names = (stage: { path: readonly { name: string }[] }) => stage.path.map((node) => node.name)
  const finished = (sessionID: SessionID) =>
    Busy.snapshot().recent.flatMap((span) => (span.session === sessionID ? [span.name] : []))

  it.instance("publishes a running turn's stage and records its finished steps", () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const status = yield* SessionStatus.Service
      const events = yield* EventV2Bridge.Service
      const chat = yield* sessions.create({ title: "Stage" })
      const published: SessionStatus.Info[] = []
      yield* events.listen((event) =>
        Effect.sync(() => {
          if (event.type !== SessionStatus.Event.Status.type) return
          const data = event.data as { sessionID: string; status: SessionStatus.Info }
          if (data.sessionID === chat.id) published.push(data.status)
        }),
      )
      const gate = yield* Deferred.make<void>()
      yield* llm.hold("done", deferredAsPromise(gate))

      const turn = yield* prompt
        .prompt({ sessionID: chat.id, model: ref, parts: [{ type: "text", text: "hello" }] })
        .pipe(Effect.forkChild)
      const waiting = yield* stageOf(chat.id, "llm.wait")
      expect(names(waiting)).toEqual(["session.turn", "session.step", "llm.request", "llm.wait"])
      expect(waiting.path[1].detail).toBe("1 · test/test-model")
      expect(waiting.path[2].detail).toBe("test/test-model")
      yield* pollWithTimeout(
        Effect.sync(() =>
          published.some((item) => item.type === "busy" && item.stage?.path.at(-1)?.name === "llm.wait") ? true : undefined,
        ),
        "the stage was never published",
      )

      yield* Deferred.succeed(gate, undefined)
      expect((yield* Fiber.join(turn)).info.role).toBe("assistant")
      // Work under 5 ms is left out of the recent list; the held request and the turn around it are not.
      expect(finished(chat.id)).toEqual(expect.arrayContaining(["llm.wait", "llm.request", "session.step", "session.turn"]))
      expect(Busy.snapshot().open.filter((span) => span.session === chat.id)).toEqual([])
      expect(yield* status.get(chat.id)).toEqual({ type: "idle" })
    }),
  )

  it.instance("shows a tool call waiting for permission under the model request", () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const permission = yield* Permission.Service
      const chat = yield* sessions.create({
        title: "Tool stage",
        permission: [
          { permission: "*", pattern: "*", action: "allow" },
          { permission: "glob", pattern: "*", action: "ask" },
        ],
      })
      yield* llm.tool("glob", { pattern: "**/*.txt" })
      yield* llm.text("done")

      const turn = yield* prompt
        .prompt({ sessionID: chat.id, agent: "build", model: ref, parts: [{ type: "text", text: "find files" }] })
        .pipe(Effect.forkChild)
      const asking = yield* stageOf(chat.id, "permission.wait")
      expect(names(asking)).toEqual(["session.turn", "session.step", "llm.request", "tool.run", "permission.wait"])
      expect(asking.path[3].detail).toBe("glob")
      expect(asking.path[4].detail).toBe("glob")

      const request = yield* pollWithTimeout(
        permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === chat.id))),
        "permission was never asked",
      )
      yield* permission.reply({ requestID: request.id, reply: "once" })
      yield* Fiber.join(turn)
      // The answer comes within milliseconds, so only the tool call outlasts the recent list's 5 ms floor.
      expect(finished(chat.id)).toEqual(expect.arrayContaining(["tool.run"]))
    }),
  )

  it.instance("nests a compaction's summary request under the compaction", () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const compaction = yield* SessionCompaction.Service
      const chat = yield* sessions.create({ title: "Compaction stage" })
      yield* llm.text("first answer")
      yield* prompt.prompt({ sessionID: chat.id, model: ref, parts: [{ type: "text", text: "first" }] })

      const gate = yield* Deferred.make<void>()
      yield* llm.hold("summary of the work", deferredAsPromise(gate))
      yield* compaction.create({ sessionID: chat.id, agent: "build", model: ref, auto: false })
      const compact = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      const summarizing = yield* stageOf(chat.id, "llm.wait")
      expect(names(summarizing)).toEqual(["session.turn", "session.step", "compaction.run", "llm.request", "llm.wait"])

      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(compact)
      // Not "llm.wait": the gate can open within the 5 ms under which a finished span is not listed.
      expect(finished(chat.id)).toContain("compaction.run")
    }),
    30_000,
  )
})

// A session moved here from a machine whose clock runs fast, or one whose clock was set back, holds rows from the future.
const stepAhead = Effect.fn("test.stepAhead")(function* (sessionID: SessionID, prompts = false) {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const now = Date.now()
  for (const { info } of yield* sessions.messages({ sessionID })) {
    const created = info.role === "assistant" ? now + 60_000 : prompts ? now + 59_000 : now - 600_000
    yield* sessions.updateMessage({ ...info, time: { ...info.time, created } })
    yield* db.update(MessageTable).set({ time_created: created }).where(eq(MessageTable.id, info.id)).run().pipe(Effect.orDie)
  }
})

for (const rule of ["next_step", "turn_end"] as const) for (const ahead of ["the newest step", "every row"] as const) {
  it.instance(`a new prompt reaches the model once when ${ahead} is ahead of the clock, with ${rule}`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({ ...twoModelCfg(url), queued_prompts: rule }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      yield* llm.text("the first answer")
      yield* prompt.prompt(typedInput(sessionID, "the first prompt"))
      yield* stepAhead(sessionID, ahead === "every row")
      for (const text of ["the second", "the third"]) {
        const before = yield* llm.calls
        for (const answer of [`${text} answer`, "asked again", "and again"]) yield* llm.text(answer)
        const last = yield* prompt.prompt(typedInput(sessionID, `${text} prompt`))
        expect((yield* llm.calls) - before).toBe(1)
        expect(JSON.stringify((yield* llm.inputs).at(-1))).toContain(`${text} prompt`)
        expect(last.parts.some((part) => part.type === "text" && part.text === `${text} answer`)).toBe(true)
        yield* llm.reset
      }
    }),
    { git: true },
    30_000,
  )
}

it.instance("a full conversation whose newest step is ahead of the clock is summarized once, and the turn goes on", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
    yield* llm.text("the first answer")
    yield* prompt.prompt(typedInput(sessionID, "the first prompt"))
    yield* stepAhead(sessionID)
    yield* llm.push(reply().tool("first", { value: "first" }).usage({ input: 95_000, output: 10 }))
    for (const text of ["the summary", "the answer", "asked again"]) yield* llm.text(text)

    const last = yield* prompt.prompt(typedInput(sessionID, "the second prompt"))

    expect(last.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    expect(yield* llm.calls).toBe(4)
    const stored = yield* sessions.messages({ sessionID })
    expect(stored.filter((msg) => msg.parts.some((part) => part.type === "compaction"))).toHaveLength(1)
    expect(stored.filter(({ info }) => info.role === "assistant" && info.summary)).toHaveLength(1)
  }),
  30_000,
)

test("a cancel covers what its run had read ahead of the clock, and nothing that came in after it", () => {
  const ahead = Date.now() + 60_000
  const state: SessionAbort.State = { newest: ahead }
  SessionAbort.markCanceled(state)
  state.newest = ahead + 5_000
  expect(SessionAbort.canceledUntil(state.canceled!, [{ created: ahead + 5_000 }])).toBe(ahead)
  // A run that had read nothing yet: rows ahead of the clock are from before it was set back.
  const early: SessionAbort.State = {}
  SessionAbort.markCanceled(early)
  expect(SessionAbort.canceledUntil(early.canceled!, [{ created: ahead }])).toBe(ahead)
  expect(SessionAbort.canceledUntil(early.canceled!, [{ created: 1 }])).toBe(early.canceled!.at)
})

test("a cancel covers what was stored ahead of the clock before it, whether its run had read that or not", () => {
  const ahead = Date.now() + 60_000
  for (const newest of [undefined, ahead - 1]) {
    const sessionID = SessionID.descending()
    SessionAbort.noteStored(sessionID, ahead)
    const state: SessionAbort.State = { sessionID, newest }
    SessionAbort.markCanceled(state)
    SessionAbort.noteStored(sessionID, ahead + 1)
    expect(SessionAbort.canceledUntil(state.canceled!, [{ created: ahead }, { created: ahead + 1 }])).toBe(ahead)
  }
  const sessionID = SessionID.descending()
  SessionAbort.noteStored(sessionID, 1)
  const state: SessionAbort.State = { sessionID }
  SessionAbort.markCanceled(state)
  expect(state.canceled).not.toHaveProperty("newest")
})

test("input goes behind the newest row, also one from the same millisecond", () => {
  expect([4, 5, 6].map((newest) => MessageV2.arrivesAfter(newest, 5))).toEqual([5, 6, 7])
})

for (const ahead of [false, true]) {
  it.instance(`a /compact sent during a step is canceled with it${ahead ? ", also ahead of the clock" : ""}`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => takeoverConfig(url, "next_step"))
      const compaction = yield* SessionCompaction.Service
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      yield* llm.text("the first answer")
      yield* prompt.prompt(typedInput(sessionID, "the first prompt"))
      if (ahead) yield* moveAhead(sessionID)
      yield* llm.hang
      const turn = yield* prompt.prompt(typedInput(sessionID, "canceled work")).pipe(Effect.forkChild)
      yield* llm.wait(2)
      yield* compaction.create({ sessionID, agent: "build", model: ref, auto: false })
      yield* prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
      yield* awaitWithTimeout(Fiber.await(turn), "the canceled turn never returned", "10 seconds")

      for (const text of ["the answer", "asked again", "and again"]) yield* llm.text(text)
      const last = yield* prompt.prompt(typedInput(sessionID, "the next prompt"))
      expect(last.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
      expect((yield* sessions.messages({ sessionID })).filter(({ info }) => info.role === "assistant" && info.summary)).toEqual([])
    }),
    30_000,
  )
}

for (const rule of ["next_step", "turn_end"] as const) for (const model of [ref, other]) {
  it.instance(`a prompt after a ! command gets the only request, on ${model === ref ? "the same" : "another"} model, with ${rule}`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({ ...twoModelCfg(url), queued_prompts: rule }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      yield* prompt.shell({ sessionID, agent: "build", model: ref, command: "echo ran" })
      for (const answer of ["the answer", "asked again"]) yield* llm.text(answer)
      const last = yield* prompt.prompt(typedInput(sessionID, "the prompt", { model }))
      expect((yield* llm.hits).map((hit) => [hit.body.model, JSON.stringify(hit.body).includes("the prompt")])).toEqual([[model.modelID, true]])
      expect(last.parts.some((part) => part.type === "text" && part.text === "the answer")).toBe(true)
    }),
    { git: true },
    30_000,
  )
}

for (const rule of ["next_step", "turn_end"] as const) {
  it.instance(`a turn cut before a ! command goes on before a prompt for another model, with ${rule}`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({ ...twoModelCfg(url), queued_prompts: rule }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      const asked = yield* prompt.prompt(typedInput(sessionID, "the cut work", { noReply: true }))
      yield* sessions.createMessage({
        id: MessageID.ascending(), sessionID, role: "assistant", parentID: asked.info.id, mode: "build", agent: "build",
        modelID: ref.modelID, providerID: ref.providerID, cost: 0, path: { cwd: "/", root: "/" }, finish: "tool-calls",
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: Date.now(), completed: Date.now() },
      })
      yield* prompt.shell({ sessionID, agent: "build", model: ref, command: "echo ran" })
      for (const answer of ["the work is done", "the answer", "asked again"]) yield* llm.text(answer)
      yield* prompt.prompt(typedInput(sessionID, "the prompt", { model: other }))
      expect((yield* llm.hits).map((hit) => [hit.body.model, JSON.stringify(hit.body).includes("the prompt")])).toEqual([
        [ref.modelID, false], [other.modelID, true],
      ])
    }),
    { git: true },
    30_000,
  )
}

for (const rule of ["next_step", "turn_end"] as const) {
  it.instance(`a prompt whose step a killed engine left empty goes to its own model again before a newer one on another, with ${rule}`, () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({ ...twoModelCfg(url), queued_prompts: rule }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
      yield* llm.text("the first answer")
      yield* prompt.prompt(typedInput(sessionID, "the first prompt"))
      const left = yield* prompt.prompt(typedInput(sessionID, "for the other model", { model: other, noReply: true }))
      yield* prompt.prompt(typedInput(sessionID, "for the first model", { noReply: true }))
      yield* sessions.createMessage({
        id: MessageID.ascending(), sessionID, role: "assistant", parentID: left.info.id, mode: "build", agent: "build",
        modelID: other.modelID, providerID: other.providerID, cost: 0, path: { cwd: "/", root: "/" },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: Date.now() },
      })
      for (const text of ["from the other model", "from the first model", "asked again"]) yield* llm.text(text)
      yield* prompt.prompt(typedInput(sessionID, "the new prompt"))
      const texts = ["for the other model", "for the first model", "the new prompt"]
      expect((yield* llm.hits).slice(1).map((hit) => [hit.body.model, ...texts.map((text) => JSON.stringify(hit.body).includes(text))])).toEqual([
        [other.modelID, true, false, false],
        [ref.modelID, true, true, true],
      ])
    }),
    { git: true },
    30_000,
  )
}

/** Puts every row the session has ahead of this machine's clock, by a minute if not told otherwise. */
const moveAhead = Effect.fn("test.moveAhead")(function* (sessionID: SessionID, by = 60_000) {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const created = Date.now() + by
  for (const { info } of yield* sessions.messages({ sessionID })) {
    yield* sessions.updateMessage({ ...info, time: { ...info.time, created } })
    yield* db.update(MessageTable).set({ time_created: created }).where(eq(MessageTable.id, info.id)).run().pipe(Effect.orDie)
  }
  return created
})

noLLMServer.instance("a ! command in a session ahead of the clock does not end before it starts", () =>
  Effect.gen(function* () {
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
    yield* prompt.prompt(typedInput(sessionID, "the first prompt", { noReply: true }))
    const ahead = yield* moveAhead(sessionID)
    const { info, parts } = yield* prompt.shell({ sessionID, agent: "build", model: ref, command: "echo ran" })
    if (info.role !== "assistant") throw new Error("expected the command's reply")
    expect(info.time.created).toBeGreaterThan(ahead)
    expect(info.time.completed).toBeGreaterThanOrEqual(info.time.created)
    const time = completedTool(parts)?.state.time
    expect(time?.end).toBeGreaterThanOrEqual(time?.start ?? Infinity)
  }),
  { config: cfg },
)

const heldPlugin = pathToFileURL(path.join(import.meta.dir, "..", "fixture", "held-message-plugin.ts")).href

/** A URL that keeps a `[held]` prompt in its chat.message hook, after it arrived and before it is stored. */
const holdPrompt = Effect.gen(function* () {
  const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const gate = yield* Effect.acquireRelease(
    Effect.sync(() => Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch() {
      held.resolve()
      await release.promise
      return new Response("go")
    } })),
    (server) => Effect.promise(async () => { release.resolve(); await server.stop(true) }),
  )
  return { url: gate.url, release: release.resolve,
    reached: awaitWithTimeout(Effect.promise(() => held.promise), "the held prompt never reached its hook", "20 seconds") }
})

noLLMServer.instance("a prompt that took long to prepare is stored behind one that came in meanwhile, ahead of the clock", () =>
  Effect.gen(function* () {
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
    yield* prompt.prompt(typedInput(sessionID, "the first prompt", { noReply: true }))
    yield* moveAhead(sessionID)
    const gate = yield* holdPrompt
    const slow = yield* prompt.prompt(typedInput(sessionID, `[held] ${gate.url}`, { noReply: true })).pipe(Effect.forkChild)
    yield* gate.reached
    const fast = yield* prompt.prompt(typedInput(sessionID, "the fast prompt", { noReply: true }))
    gate.release()
    const last = yield* awaitWithTimeout(Fiber.join(slow), "the slow prompt was never stored", "20 seconds")
    expect((yield* sessions.messages({ sessionID })).slice(1).map(({ info }) => info.id)).toEqual([fast.info.id, last.info.id])
  }),
  { config: { ...cfg, plugin: [heldPlugin] } },
)

it.instance("a prompt is answered once when the clock passes the rows ahead of it while the prompt is prepared", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({ ...twoModelCfg(url), plugin: [heldPlugin] }))
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { id: sessionID } = yield* sessions.create({ title: "Pinned", permission: allowAll })
    yield* llm.text("the first answer")
    yield* prompt.prompt(typedInput(sessionID, "the first prompt"))
    const gate = yield* holdPrompt
    for (const text of ["the held answer", "asked again"]) yield* llm.text(text)
    const turn = yield* prompt.prompt(typedInput(sessionID, `[held] ${gate.url}`)).pipe(Effect.forkChild)
    yield* gate.reached
    // The prompt has arrived by now, so rows put just ahead of the clock are ahead of it for certain.
    const ahead = yield* moveAhead(sessionID, 1)
    yield* pollWithTimeout(Effect.sync(() => Date.now() > ahead || undefined), "the clock never passed the rows")
    gate.release()
    const last = yield* awaitWithTimeout(Fiber.join(turn), "the held prompt was never answered", "20 seconds")
    expect(last.parts.some((part) => part.type === "text" && part.text === "the held answer")).toBe(true)
    expect(yield* llm.calls).toBe(2)
  }),
  30_000,
)

describe("a turn stopped while two calls run", () => {
  it.instance(
    "throws nothing when they end one after the other",
    () =>
      Effect.gen(function* () {
        const { directory } = yield* TestInstance
        type Held = {
          readonly context: { readonly abort: AbortSignal }
          readonly finish: (output: string) => void
          readonly fail: (error: Error) => void
        }
        const calls = new Map<string, Held>()
        const key = `test.late.${directory}`
        const holder = globalThis as unknown as Record<string, unknown>
        holder[key] = {
          call: (name: string, context: Held["context"]) =>
            new Promise<string>((finish, fail) => void calls.set(name, { context, finish, fail })),
        }
        yield* Effect.addFinalizer(() => Effect.sync(() => delete holder[key]))
        yield* writeText(
          path.join(directory, ".opencode", "tool", "late.ts"),
          [
            `const late = globalThis[${JSON.stringify(key)}]`,
            `export const call = { description: "late", args: { name: { type: "string" } }, async execute(args, context) { return late.call(args.name, context) } }`,
          ].join("\n"),
        )
        const { llm } = yield* useServerConfig(twoModelCfg)
        yield* llm.push(reply().tool("late_call", { name: "first" }).tool("late_call", { name: "second" }).hang())
        const prompt = yield* SessionPrompt.Service
        const chat = yield* (yield* Session.Service).create({ title: "Pinned", permission: allowAll })
        const turn = yield* prompt
          .prompt(queuedPrompt(chat.id, MessageID.ascending(), "do the work"))
          .pipe(Effect.forkChild)
        const held = (name: string) =>
          pollWithTimeout(Effect.sync(() => calls.get(name)), `the ${name} call never ran`, "10 seconds")
        const first = yield* held("first")
        const second = yield* held("second")
        first.context.abort.addEventListener("abort", () => first.fail(new Error("stopped")))

        yield* prompt.cancel(chat.id, { requester: "tui", endsTurn: true })
        yield* awaitWithTimeout(Fiber.join(turn), "the turn did not end", "10 seconds")
        // The AI SDK closed its stream at the first late result and threw at the second. Bun fails the test for that.
        second.finish("late")
        yield* pollWithTimeout(
          Effect.sync(() => (OwnerQuiescence.status().active === 0 ? true : undefined)),
          "the late call never ended",
        )
      }),
    { git: true },
    30_000,
  )
})
