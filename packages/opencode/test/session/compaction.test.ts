import { parseProvenanceBlock } from "@opencode-ai/tui/util/vibeterm-provenance"
import { afterEach, describe, expect, mock, test } from "bun:test"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Database } from "@opencode-ai/core/database/database"
import { EventV2Bridge } from "@/event-v2-bridge"
import { APICallError } from "ai"
import { Cause, Deferred, Effect, Exit, Fiber, Layer, Schema } from "effect"
import * as Stream from "effect/Stream"
import { Config } from "@/config/config"
import { LLM } from "../../src/session/llm"
import { SessionCompaction } from "../../src/session/compaction"
import { Token } from "@/util/token"
import { Plugin } from "../../src/plugin"
import { provideTmpdirInstance, TestInstance } from "../fixture/fixture"
import { Session as SessionNs } from "@/session/session"
import { MeridianTiming } from "../../src/provider/meridian-timing"
import { MessageV2 } from "../../src/session/message-v2"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionPause } from "../../src/session/pause"
import { SessionStatus } from "../../src/session/status"
import { SessionSummary } from "../../src/session/summary"
import { Snapshot } from "../../src/snapshot"
import { SessionV2 } from "@opencode-ai/core/session"
import { SessionExecution } from "@opencode-ai/core/session/execution"
import { SessionProjector } from "@opencode-ai/core/session/projector"

import { Provider } from "@/provider/provider"
import * as SessionProcessorModule from "../../src/session/processor"
import { ProviderTest } from "../fake/provider"
import { testEffect } from "../lib/effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { TestConfig } from "../fixture/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { LLMEvent, Usage } from "@opencode-ai/llm"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { buildPrompt } from "@opencode-ai/core/session/compaction"
import type { Hooks } from "@opencode-ai/plugin"
import path from "node:path"
import { pathToFileURL } from "node:url"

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

const usage = (input: ConstructorParameters<typeof Usage>[0]) => new Usage(input)

const basicUsage = () => usage({ inputTokens: 1, outputTokens: 1, totalTokens: 2 })

afterEach(() => {
  mock.restore()
})

function createModel(opts: {
  context: number
  output: number
  input?: number
  cost?: Provider.Model["cost"]
  npm?: string
}): Provider.Model {
  return {
    id: "test-model",
    providerID: "test",
    name: "Test",
    limit: {
      context: opts.context,
      input: opts.input,
      output: opts.output,
    },
    cost: opts.cost ?? { input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      input: { text: true, image: false, audio: false, video: false },
      output: { text: true, image: false, audio: false, video: false },
    },
    api: { npm: opts.npm ?? "@ai-sdk/anthropic" },
    options: {},
  } as Provider.Model
}

const wide = () => ProviderTest.fake({ model: createModel({ context: 100_000, output: 32_000 }) })

const origin = { client: "oh-my-openagent", version: "5.0.0+fixture", purpose: "helper" } as const

function createUserMessage(sessionID: SessionID, text: string, promptOrigin?: SessionV1.PromptOrigin) {
  return Effect.gen(function* () {
    const ssn = yield* SessionNs.Service
    const msg = yield* ssn.updateMessage({
      id: MessageID.ascending(),
      role: "user",
      sessionID,
      agent: "build",
      model: ref,
      promptOrigin,
      time: { created: Date.now() },
    })
    yield* ssn.updatePart({
      id: PartID.ascending(),
      messageID: msg.id,
      sessionID,
      type: "text",
      text,
    })
    return msg
  })
}

function createAssistantMessage(sessionID: SessionID, parentID: MessageID, root: string) {
  return SessionNs.Service.use((ssn) =>
    ssn.updateMessage({
      id: MessageID.ascending(),
      role: "assistant",
      sessionID,
      mode: "build",
      agent: "build",
      path: { cwd: root, root },
      cost: 0,
      tokens: {
        output: 0,
        input: 0,
        reasoning: 0,
        cache: { read: 0, write: 0 },
      },
      modelID: ref.modelID,
      providerID: ref.providerID,
      parentID,
      time: { created: Date.now() },
      finish: "end_turn",
    }),
  )
}

function createSummaryAssistantMessage(sessionID: SessionID, parentID: MessageID, root: string, text: string) {
  return SessionNs.Service.use((ssn) =>
    Effect.gen(function* () {
      const msg = yield* ssn.updateMessage({
        id: MessageID.ascending(),
        role: "assistant",
        sessionID,
        mode: "compaction",
        agent: "compaction",
        path: { cwd: root, root },
        cost: 0,
        tokens: {
          output: 0,
          input: 0,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
        modelID: ref.modelID,
        providerID: ref.providerID,
        parentID,
        summary: true,
        time: { created: Date.now() },
        finish: "end_turn",
      })
      yield* ssn.updatePart({
        id: PartID.ascending(),
        messageID: msg.id,
        sessionID,
        type: "text",
        text,
      })
      return msg
    }),
  )
}

function createCompactionMarker(sessionID: SessionID) {
  return SessionNs.Service.use((ssn) =>
    Effect.gen(function* () {
      const msg = yield* ssn.updateMessage({
        id: MessageID.ascending(),
        role: "user",
        model: ref,
        sessionID,
        agent: "build",
        time: { created: Date.now() },
      })
      yield* ssn.updatePart({
        id: PartID.ascending(),
        messageID: msg.id,
        sessionID: msg.sessionID,
        type: "compaction",
        auto: false,
      })
    }),
  )
}

function createMessageAt(
  sessionID: SessionID,
  created: number,
  input: {
    text?: string
    synthetic?: boolean
    compaction?: boolean
    variant?: string
    promptOrigin?: SessionV1.PromptOrigin
    promptOptions?: SessionV1.PromptOptions
    agent?: string
  },
) {
  return SessionNs.Service.use((ssn) =>
    Effect.gen(function* () {
      const msg = yield* ssn.updateMessage({
        id: MessageID.ascending(),
        role: "user",
        sessionID,
        agent: input.agent ?? "build",
        model: { ...ref, variant: input.variant },
        promptOrigin: input.promptOrigin,
        ...(input.promptOptions === undefined ? {} : { promptOptions: input.promptOptions }),
        time: { created },
      })
      yield* ssn.updatePart(
        input.compaction
          ? { id: PartID.ascending(), messageID: msg.id, sessionID, type: "compaction", auto: false }
          : {
              id: PartID.ascending(),
              messageID: msg.id,
              sessionID,
              type: "text",
              text: input.text ?? "",
              synthetic: input.synthetic,
            },
      )
      return msg
    }),
  )
}

function createInterruptedStep(sessionID: SessionID, parentID: MessageID, root: string, created: number) {
  return SessionNs.Service.use((ssn) =>
    ssn.updateMessage({
      id: MessageID.ascending(),
      role: "assistant",
      sessionID,
      mode: "build",
      agent: "build",
      path: { cwd: root, root },
      cost: 0,
      tokens: { output: 0, input: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      modelID: ref.modelID,
      providerID: ref.providerID,
      parentID,
      time: { created, completed: created + 1 },
      finish: "tool-calls",
    }),
  )
}

function fake(
  input: Parameters<SessionProcessorModule.SessionProcessor.Interface["create"]>[0],
  result: "continue" | "compact",
) {
  const msg = input.assistantMessage
  return {
    get message() {
      return msg
    },
    refusal: undefined,
    routeRefusal: undefined,
    tierRefusedBeforeInference: false,
    hasEffects: false,
    dispatchBlocked: false,
    toolCalled: false,
    retry: undefined,
    updateToolCall: Effect.fn("TestSessionProcessor.updateToolCall")(() => Effect.succeed(undefined)),
    completeToolCall: Effect.fn("TestSessionProcessor.completeToolCall")(() => Effect.void),
    process: Effect.fn("TestSessionProcessor.process")((_, options) => Effect.sync(() => {
      if (result === "continue" && !options?.draft) msg.finish = "stop"
      msg.time.completed = Date.now()
      return result
    })),
    waitForSnapshots: Effect.void,
  } satisfies SessionProcessorModule.SessionProcessor.Handle
}

function processorLayer(result: "continue" | "compact") {
  return Layer.succeed(
    SessionProcessorModule.SessionProcessor.Service,
    SessionProcessorModule.SessionProcessor.Service.of({
      create: Effect.fn("TestSessionProcessor.create")((input) => Effect.succeed(fake(input, result))),
      settle: () => Effect.void,
      discardSnapshots: () => Effect.void,
    }),
  )
}

function cfg(compaction?: ConfigV1.Info["compaction"]) {
  const base = Schema.decodeUnknownSync(ConfigV1.Info)({}) as ConfigV1.Info
  return Layer.succeed(Config.Service, TestConfig.make({ get: () => Effect.succeed({ ...base, compaction }) }))
}

const defaultProvider = wide()
const compactionTestNode = LayerNode.group([
  SessionCompaction.node,
  SessionNs.node,
  SessionProjector.node,
  Database.node,
  EventV2Bridge.node,
  CrossSpawnSpawner.node,
  SessionPause.node,
  SessionProcessorModule.SessionProcessor.node,
])
const env = AppNodeBuilder.build(compactionTestNode, [
  [Provider.node, defaultProvider.layer],
  [SessionProcessorModule.SessionProcessor.node, processorLayer("continue")],
  [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true })],
])

const it = testEffect(env)

const compactionEnv = AppNodeBuilder.build(
  LayerNode.group([SessionNs.node, SessionProjector.node, Database.node, EventV2Bridge.node, CrossSpawnSpawner.node]),
)
const itCompaction = testEffect(compactionEnv)

type CompactionProcessOptions = {
  result?: "continue" | "compact"
  llm?: Layer.Layer<LLM.Service>
  plugin?: Layer.Layer<Plugin.Service>
  provider?: ReturnType<typeof wide>
  config?: Layer.Layer<Config.Service>
  snapshot?: Layer.Layer<Snapshot.Service>
}

function withCompaction(options?: CompactionProcessOptions) {
  return Effect.provide(compactionProcessLayer(options))
}

function compactionProcessLayer(options?: CompactionProcessOptions) {
  const replacements: LayerNode.Replacements = [
    [Provider.node, (options?.provider ?? wide()).layer],
    [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true })],
    [SessionSummary.node, summary],
  ]
  if (!options?.llm) {
    return AppNodeBuilder.build(compactionTestNode, [
      ...replacements,
      [SessionProcessorModule.SessionProcessor.node, processorLayer(options?.result ?? "continue")],
      ...(options?.plugin ? ([[Plugin.node, options.plugin]] as const) : []),
      ...(options?.config ? ([[Config.node, options.config]] as const) : []),
    ])
  }
  return AppNodeBuilder.build(compactionTestNode, [
    ...replacements,
    [LLM.node, options.llm],
    ...(options?.snapshot ? ([[Snapshot.node, options.snapshot]] as const) : []),
    ...(options?.plugin ? ([[Plugin.node, options.plugin]] as const) : []),
    ...(options?.config ? ([[Config.node, options.config]] as const) : []),
  ])
}

function createSummaryCompaction(sessionID: SessionID) {
  return SessionCompaction.use.create({ sessionID, agent: "build", model: ref, auto: false })
}

function readCompactionPart(sessionID: SessionID) {
  return SessionNs.use
    .messages({ sessionID })
    .pipe(
      Effect.map((messages) =>
        messages.at(-2)?.parts.find((item): item is SessionV1.CompactionPart => item.type === "compaction"),
      ),
    )
}

function llm() {
  const queue: Array<
    Stream.Stream<LLMEvent, unknown> | ((input: LLM.StreamInput) => Stream.Stream<LLMEvent, unknown>)
  > = []

  return {
    push(stream: Stream.Stream<LLMEvent, unknown> | ((input: LLM.StreamInput) => Stream.Stream<LLMEvent, unknown>)) {
      queue.push(stream)
    },
    llmLayer: Layer.succeed(
      LLM.Service,
      LLM.Service.of({
        stream: (input) => {
          const item = queue.shift() ?? Stream.empty
          const stream = typeof item === "function" ? item(input) : item
          return stream.pipe(Stream.mapEffect((event) => Effect.succeed(event)))
        },
      }),
    ),
  }
}

function reply(
  text: string,
  capture?: (input: LLM.StreamInput) => void,
): (input: LLM.StreamInput) => Stream.Stream<LLMEvent, unknown> {
  return (input) => {
    capture?.(input)
    return Stream.make(
      LLMEvent.textStart({ id: "txt-0" }),
      LLMEvent.textDelta({ id: "txt-0", text }),
      LLMEvent.textEnd({ id: "txt-0" }),
      LLMEvent.stepFinish({
        index: 0,
        reason: "stop",
        usage: basicUsage(),
      }),
      LLMEvent.finish({
        reason: "stop",
        usage: basicUsage(),
      }),
    )
  }
}

function plugin(ready: Deferred.Deferred<void>) {
  return Layer.mock(Plugin.Service)({
    trigger: <Name extends string, Input, Output>(name: Name, _input: Input, output: Output) => {
      if (name !== "experimental.session.compacting") return Effect.succeed(output)
      return Effect.sync(() => Deferred.doneUnsafe(ready, Effect.void)).pipe(
        Effect.andThen(Effect.never),
        Effect.as(output),
      )
    },
    list: () => Effect.succeed([]),
    init: () => Effect.void,
  })
}

function autocontinue(enabled: boolean) {
  return Layer.mock(Plugin.Service)({
    trigger: <Name extends string, Input, Output>(name: Name, _input: Input, output: Output) => {
      if (name !== "experimental.compaction.autocontinue") return Effect.succeed(output)
      return Effect.sync(() => {
        ;(output as { enabled: boolean }).enabled = enabled
        return output
      })
    },
    list: () => Effect.succeed([]),
    init: () => Effect.void,
  })
}

function compactionContext(context: string) {
  return Layer.mock(Plugin.Service)({
    trigger: <Name extends string, Input, Output>(name: Name, _input: Input, output: Output) => {
      if (name !== "experimental.session.compacting") return Effect.succeed(output)
      return Effect.sync(() => {
        ;(output as { context: string[] }).context.push(context)
        return output
      })
    },
    list: () => Effect.succeed([]),
    init: () => Effect.void,
  })
}

type Compacting = Parameters<Required<Hooks>["experimental.session.compacting"]>

itCompaction.live("projects requested historical prompts on first and repeated compaction", provideTmpdirInstance((directory) => {
  const marker = "fixture-middle-marker"
  const text = "a".repeat(10 * 1024) + marker + "b".repeat(10 * 1024 - marker.length)
  const stub = llm()
  stub.push(reply("first summary"))
  stub.push(reply("second summary"))
  return Effect.gen(function* () {
    const firstPlugin = path.join(directory, "first-transform.mjs")
    const secondPlugin = path.join(directory, "second-transform.mjs")
    const report = path.join(directory, "projection.json")
    const calls = path.join(directory, "transform-calls.json")
    const ids = path.join(directory, "requested.json")
    const ssn = yield* SessionNs.Service
    const session = yield* ssn.create({})
    const foreign = yield* ssn.create({})
    const old = yield* createUserMessage(session.id, text)
    const diff = { file: "fixture.txt", before: "before", after: "after", patch: "fixture diff", additions: 1, deletions: 1 }
    yield* ssn.updateMessage({ ...old, summary: { diffs: [diff] } })
    const file = yield* ssn.updatePart({
      id: PartID.ascending(), messageID: old.id, sessionID: session.id, type: "file",
      mime: "image/png", url: "data:image/png;base64,AAAA",
    })
    const removed = yield* createUserMessage(session.id, "fixture removed by transform")
    const other = yield* createUserMessage(foreign.id, marker)
    yield* Effect.promise(async () => {
      await Bun.write(ids, JSON.stringify([old.id, other.id, old.id, removed.id, MessageID.ascending()]))
      await Bun.write(path.join(directory, "opencode.json"), JSON.stringify({
        plugin: [pathToFileURL(firstPlugin).href, pathToFileURL(secondPlugin).href],
      }))
      await Bun.write(firstPlugin, `export default async (plugin) => {
        const hits = []
        return {
          "experimental.chat.messages.transform": async (input, { messages }) => {
            for (const { info, parts } of messages) for (const part of parts) {
              if (info.id !== ${JSON.stringify(old.id)} || part.type !== "text") continue
              hits.push({ input, types: parts.map((part) => part.type), patch: info.summary?.diffs?.[0]?.patch })
              part.text = part.text.replace(${JSON.stringify(marker)}, "fixture-intermediate")
                + " [transformed]"
            }
            await Bun.write(${JSON.stringify(calls)}, JSON.stringify(hits))
          },
          "experimental.session.compacting": async (input) => {
            const ids = await Bun.file(${JSON.stringify(ids)}).json()
            const project = input.transformHistoricalPrompts
            const rows = await project?.(ids)
            const again = await project?.(ids)
            await Bun.write(${JSON.stringify(report)}, JSON.stringify({ capability: plugin.transformHistoricalPrompts, rows, again }))
          },
        }
      }`)
      await Bun.write(secondPlugin, `export default async () => ({
        "experimental.chat.messages.transform": async (_, { messages }) => {
          for (const { info, parts } of messages) for (const part of parts) {
            if (info.id === ${JSON.stringify(removed.id)}) part.messageID = ${JSON.stringify(other.id)}
            if (part.type === "text") part.text = part.text.replace("fixture-intermediate", "fixture-masked")
          }
        },
      })`)
    })
    const checkProjection = (compactionID: string | undefined, partID: string | undefined) => Effect.promise(async () => {
      const rows = [
        { id: old.id, parts: [{ id: partID, type: "text", text: text.replace(marker, "fixture-masked") + " [transformed]" }] },
        { id: removed.id, parts: [] },
      ]
      expect(await Bun.file(report).json()).toEqual({ capability: 1, rows, again: rows })
      expect(await Bun.file(calls).json()).toEqual([
        { input: {}, types: ["text", "file"] },
        ...(compactionID ? [{ input: { compactionID }, types: ["text"] }] : []),
      ])
    })
    yield* createCompactionMarker(session.id)
    const first = yield* ssn.messages({ sessionID: session.id })
    const originalPartID = first.find((msg) => msg.info.id === old.id)?.parts[0]?.id
    yield* SessionCompaction.use.process({ parentID: first.at(-1)!.info.id, messages: first, sessionID: session.id, auto: false })
    yield* checkProjection(undefined, originalPartID)
    yield* createUserMessage(session.id, "latest turn")
    yield* createCompactionMarker(session.id)
    const second = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
    expect(second.some((msg) => msg.info.id === old.id)).toBe(false)
    yield* SessionCompaction.use.process({ parentID: second.at(-1)!.info.id, messages: second, sessionID: session.id, auto: false })
    yield* checkProjection(second.at(-1)!.info.id, originalPartID)
    const database = yield* Database.Service
    const stored = yield* MessageV2.get({ sessionID: session.id, messageID: old.id }).pipe(Effect.provideService(Database.Service, database))
    expect(stored.parts).toEqual([expect.objectContaining({ type: "text", text }), file])
    expect(stored.info).toMatchObject({ summary: { diffs: [diff] } })
  }).pipe(withCompaction({ llm: stub.llmLayer }))
}))

function compactingHook(edit: (input: Compacting[0], output: Compacting[1]) => void) {
  return Layer.mock(Plugin.Service)({
    trigger: <Name extends string, Input, Output>(name: Name, input: Input, output: Output) => {
      if (name !== "experimental.session.compacting") return Effect.succeed(output)
      return Effect.sync(() => {
        edit(input as Compacting[0], output as Compacting[1])
        return output
      })
    },
    list: () => Effect.succeed([]),
    init: () => Effect.void,
  })
}

const noHooks = Layer.mock(Plugin.Service)({
  trigger: <Name extends string, Input, Output>(_name: Name, _input: Input, output: Output) => Effect.succeed(output),
  list: () => Effect.succeed([]),
  init: () => Effect.void,
})

function promptText(input: LLM.StreamInput) {
  const content = input.messages[0]?.content
  if (typeof content === "string") return content
  return (content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
}

// Reproduces the default prompt from the serialized conversation the compaction actually sent.
function expectedPrompt(text: string, previousSummary: string | undefined) {
  const start = text.indexOf("<conversation>\n") + "<conversation>\n".length
  return buildPrompt({ previousSummary, context: [text.slice(start, text.indexOf("\n</conversation>"))] })
}

// Runs two compactions in one session and returns the prompt the second one sent.
function repeatedCompaction(plugin: Layer.Layer<Plugin.Service>) {
  const stub = llm()
  let captured = ""
  stub.push(reply("summary one"))
  stub.push(
    reply("summary two", (input) => {
      captured = promptText(input)
    }),
  )
  return Effect.gen(function* () {
    const ssn = yield* SessionNs.Service
    const session = yield* ssn.create({})
    yield* createUserMessage(session.id, "older context")
    yield* createUserMessage(session.id, "keep this turn")
    yield* createCompactionMarker(session.id)
    let msgs = yield* ssn.messages({ sessionID: session.id })
    yield* SessionCompaction.use.process({
      parentID: msgs.at(-1)!.info.id,
      messages: msgs,
      sessionID: session.id,
      auto: false,
    })
    yield* createUserMessage(session.id, "latest turn")
    yield* createCompactionMarker(session.id)
    msgs = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
    yield* SessionCompaction.use.process({
      parentID: msgs.at(-1)!.info.id,
      messages: msgs,
      sessionID: session.id,
      auto: false,
    })
    const summaries = (yield* ssn.messages({ sessionID: session.id })).flatMap((msg) =>
      msg.info.role === "assistant" && msg.info.summary
        ? msg.parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
        : [],
    )
    return { captured, summaries }
  }).pipe(withCompaction({ llm: stub.llmLayer, plugin }))
}

describe("session.compaction.isOverflow", () => {
  it.live(
    "returns true when token count exceeds usable context",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        const model = createModel({ context: 100_000, output: 32_000 })
        const tokens = { input: 75_000, output: 5_000, reasoning: 0, cache: { read: 0, write: 0 } }
        expect(yield* compact.isOverflow({ tokens, model })).toBe(true)
      }),
    ),
  )

  it.live(
    "returns false when token count within usable context",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        const model = createModel({ context: 200_000, output: 32_000 })
        const tokens = { input: 100_000, output: 10_000, reasoning: 0, cache: { read: 0, write: 0 } }
        expect(yield* compact.isOverflow({ tokens, model })).toBe(false)
      }),
    ),
  )

  it.live(
    "includes cache.read in token count",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        const model = createModel({ context: 100_000, output: 32_000 })
        const tokens = { input: 60_000, output: 10_000, reasoning: 0, cache: { read: 10_000, write: 0 } }
        expect(yield* compact.isOverflow({ tokens, model })).toBe(true)
      }),
    ),
  )

  it.live(
    "respects input limit for input caps",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        const model = createModel({ context: 400_000, input: 272_000, output: 128_000 })
        const tokens = { input: 271_000, output: 1_000, reasoning: 0, cache: { read: 2_000, write: 0 } }
        expect(yield* compact.isOverflow({ tokens, model })).toBe(true)
      }),
    ),
  )

  it.live(
    "returns false when input/output are within input caps",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        const model = createModel({ context: 400_000, input: 272_000, output: 128_000 })
        const tokens = { input: 200_000, output: 20_000, reasoning: 0, cache: { read: 10_000, write: 0 } }
        expect(yield* compact.isOverflow({ tokens, model })).toBe(false)
      }),
    ),
  )

  it.live(
    "returns false when output within limit with input caps",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        const model = createModel({ context: 200_000, input: 120_000, output: 10_000 })
        const tokens = { input: 50_000, output: 9_999, reasoning: 0, cache: { read: 0, write: 0 } }
        expect(yield* compact.isOverflow({ tokens, model })).toBe(false)
      }),
    ),
  )

  // ─── Bug reproduction tests ───────────────────────────────────────────
  // These tests demonstrate that when limit.input is set, isOverflow()
  // does not subtract any headroom for the next model response. This means
  // compaction only triggers AFTER we've already consumed the full input
  // budget, leaving zero room for the next API call's output tokens.
  //
  // Compare: without limit.input, usable = context - output (reserves space).
  // With limit.input, usable = limit.input (reserves nothing).
  //
  // Related issues: #10634, #8089, #11086, #12621
  // Open PRs: #6875, #12924

  it.live(
    "BUG: no headroom when limit.input is set — compaction should trigger near boundary but does not",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        // Simulate Claude with prompt caching: input limit = 200K, output limit = 32K
        const model = createModel({ context: 200_000, input: 200_000, output: 32_000 })

        // We've used 198K tokens total. Only 2K under the input limit.
        // On the next turn, the full conversation (198K) becomes input,
        // plus the model needs room to generate output — this WILL overflow.
        const tokens = { input: 180_000, output: 15_000, reasoning: 0, cache: { read: 3_000, write: 0 } }
        // count = 180K + 3K + 15K = 198K
        // usable = limit.input = 200K (no output subtracted!)
        // 198K > 200K = false → no compaction triggered

        // WITHOUT limit.input: usable = 200K - 32K = 168K, and 198K > 168K = true ✓
        // WITH limit.input: usable = 200K, and 198K > 200K = false ✗

        // With 198K used and only 2K headroom, the next turn will overflow.
        // Compaction MUST trigger here.
        expect(yield* compact.isOverflow({ tokens, model })).toBe(true)
      }),
    ),
  )

  it.live(
    "BUG: without limit.input, same token count correctly triggers compaction",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        // Same model but without limit.input — uses context - output instead
        const model = createModel({ context: 200_000, output: 32_000 })

        // Same token usage as above
        const tokens = { input: 180_000, output: 15_000, reasoning: 0, cache: { read: 3_000, write: 0 } }
        // count = 198K
        // usable = context - output = 200K - 32K = 168K
        // 198K > 168K = true → compaction correctly triggered

        const result = yield* compact.isOverflow({ tokens, model })
        expect(result).toBe(true) // ← Correct: headroom is reserved
      }),
    ),
  )

  it.live(
    "BUG: asymmetry — limit.input model allows 30K more usage before compaction than equivalent model without it",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        // Two models with identical context/output limits, differing only in limit.input
        const withInputLimit = createModel({ context: 200_000, input: 200_000, output: 32_000 })
        const withoutInputLimit = createModel({ context: 200_000, output: 32_000 })

        // 170K total tokens — well above context-output (168K) but below input limit (200K)
        const tokens = { input: 166_000, output: 10_000, reasoning: 0, cache: { read: 5_000, write: 0 } }

        const withLimit = yield* compact.isOverflow({ tokens, model: withInputLimit })
        const withoutLimit = yield* compact.isOverflow({ tokens, model: withoutInputLimit })

        // Both models have identical real capacity — they should agree:
        expect(withLimit).toBe(true) // should compact (170K leaves no room for 32K output)
        expect(withoutLimit).toBe(true) // correctly compacts (170K > 168K)
      }),
    ),
  )

  it.live(
    "returns false when model context limit is 0",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        const model = createModel({ context: 0, output: 32_000 })
        const tokens = { input: 100_000, output: 10_000, reasoning: 0, cache: { read: 0, write: 0 } }
        expect(yield* compact.isOverflow({ tokens, model })).toBe(false)
      }),
    ),
  )

  it.live(
    "returns false when compaction.auto is disabled",
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const compact = yield* SessionCompaction.Service
          const model = createModel({ context: 100_000, output: 32_000 })
          const tokens = { input: 75_000, output: 5_000, reasoning: 0, cache: { read: 0, write: 0 } }
          expect(yield* compact.isOverflow({ tokens, model })).toBe(false)
        }),
      {
        config: {
          compaction: { auto: false },
        },
      },
    ),
  )
})

describe("session.compaction.create", () => {
  it.live(
    "creates a compaction user message and part",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        const ssn = yield* SessionNs.Service

        const info = yield* ssn.create({})

        yield* compact.create({
          sessionID: info.id,
          agent: "build",
          model: ref,
          auto: true,
          overflow: true,
        })

        const msgs = yield* ssn.messages({ sessionID: info.id })
        expect(msgs).toHaveLength(1)
        expect(msgs[0].info.role).toBe("user")
        expect(msgs[0].parts).toHaveLength(1)
        expect(msgs[0].parts[0]).toMatchObject({
          type: "compaction",
          auto: true,
          overflow: true,
        })
      }),
    ),
  )

  it.live.skip(
    "projects a compaction message to v2 (v2 projector disabled)",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        const ssn = yield* SessionNs.Service
        const info = yield* ssn.create({})

        yield* compact.create({
          sessionID: info.id,
          agent: "build",
          model: ref,
          auto: true,
          overflow: true,
        })

        const v2 = yield* SessionV2.Service.use((svc) => svc.messages({ sessionID: info.id })).pipe(
          Effect.provide(AppNodeBuilder.build(SessionV2.node, [[SessionExecution.node, SessionExecution.noopLayer]])),
        )
        expect(v2.at(-1)).toMatchObject({
          type: "compaction",
          reason: "auto",
          summary: "",
        })
      }),
    ),
  )
})

describe("session.compaction.prune", () => {
  it.live(
    "compacts old completed tool output",
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const compact = yield* SessionCompaction.Service
          const ssn = yield* SessionNs.Service
          const info = yield* ssn.create({})
          const a = yield* ssn.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID: info.id,
            agent: "build",
            model: ref,
            time: { created: Date.now() },
          })
          yield* ssn.updatePart({
            id: PartID.ascending(),
            messageID: a.id,
            sessionID: info.id,
            type: "text",
            text: "first",
          })
          const b: SessionV1.Assistant = {
            id: MessageID.ascending(),
            role: "assistant",
            sessionID: info.id,
            mode: "build",
            agent: "build",
            path: { cwd: dir, root: dir },
            cost: 0,
            tokens: {
              output: 0,
              input: 0,
              reasoning: 0,
              cache: { read: 0, write: 0 },
            },
            modelID: ref.modelID,
            providerID: ref.providerID,
            parentID: a.id,
            time: { created: Date.now() },
            finish: "end_turn",
          }
          yield* ssn.updateMessage(b)
          yield* ssn.updatePart({
            id: PartID.ascending(),
            messageID: b.id,
            sessionID: info.id,
            type: "tool",
            callID: crypto.randomUUID(),
            tool: "bash",
            state: {
              status: "completed",
              input: {},
              output: "x".repeat(200_000),
              title: "done",
              metadata: {},
              time: { start: Date.now(), end: Date.now() },
            },
          })
          for (const text of ["second", "third"]) {
            const msg = yield* ssn.updateMessage({
              id: MessageID.ascending(),
              role: "user",
              sessionID: info.id,
              agent: "build",
              model: ref,
              time: { created: Date.now() },
            })
            yield* ssn.updatePart({
              id: PartID.ascending(),
              messageID: msg.id,
              sessionID: info.id,
              type: "text",
              text,
            })
          }

          yield* compact.prune({ sessionID: info.id })

          const msgs = yield* ssn.messages({ sessionID: info.id })
          const part = msgs.flatMap((msg) => msg.parts).find((part) => part.type === "tool")
          expect(part?.type).toBe("tool")
          expect(part?.state.status).toBe("completed")
          if (part?.type === "tool" && part.state.status === "completed") {
            expect(part.state.time.compacted).toBeNumber()
          }
        }),

      {
        config: {
          compaction: { prune: true },
        },
      },
    ),
  )

  it.live(
    "skips protected skill tool output",
    provideTmpdirInstance((dir) =>
      Effect.gen(function* () {
        const compact = yield* SessionCompaction.Service
        const ssn = yield* SessionNs.Service
        const info = yield* ssn.create({})
        const a = yield* ssn.updateMessage({
          id: MessageID.ascending(),
          role: "user",
          sessionID: info.id,
          agent: "build",
          model: ref,
          time: { created: Date.now() },
        })
        yield* ssn.updatePart({
          id: PartID.ascending(),
          messageID: a.id,
          sessionID: info.id,
          type: "text",
          text: "first",
        })
        const b: SessionV1.Assistant = {
          id: MessageID.ascending(),
          role: "assistant",
          sessionID: info.id,
          mode: "build",
          agent: "build",
          path: { cwd: dir, root: dir },
          cost: 0,
          tokens: {
            output: 0,
            input: 0,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
          modelID: ref.modelID,
          providerID: ref.providerID,
          parentID: a.id,
          time: { created: Date.now() },
          finish: "end_turn",
        }
        yield* ssn.updateMessage(b)
        yield* ssn.updatePart({
          id: PartID.ascending(),
          messageID: b.id,
          sessionID: info.id,
          type: "tool",
          callID: crypto.randomUUID(),
          tool: "skill",
          state: {
            status: "completed",
            input: {},
            output: "x".repeat(200_000),
            title: "done",
            metadata: {},
            time: { start: Date.now(), end: Date.now() },
          },
        })
        for (const text of ["second", "third"]) {
          const msg = yield* ssn.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID: info.id,
            agent: "build",
            model: ref,
            time: { created: Date.now() },
          })
          yield* ssn.updatePart({
            id: PartID.ascending(),
            messageID: msg.id,
            sessionID: info.id,
            type: "text",
            text,
          })
        }

        yield* compact.prune({ sessionID: info.id })

        const msgs = yield* ssn.messages({ sessionID: info.id })
        const part = msgs.flatMap((msg) => msg.parts).find((part) => part.type === "tool")
        expect(part?.type).toBe("tool")
        if (part?.type === "tool" && part.state.status === "completed") {
          expect(part.state.time.compacted).toBeUndefined()
        }
      }),
    ),
  )
})

describe("session.compaction.process", () => {
  it.instance(
    "throws when parent is not a user message",
    Effect.gen(function* () {
      const test = yield* TestInstance
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      const msg = yield* createUserMessage(session.id, "hello")
      const reply = yield* createAssistantMessage(session.id, msg.id, test.directory)
      const msgs = yield* ssn.messages({ sessionID: session.id })

      const exit = yield* Effect.exit(
        SessionCompaction.use.process({
          parentID: reply.id,
          messages: msgs,
          sessionID: session.id,
          auto: false,
        }),
      )

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause)
        expect(error).toBeInstanceOf(Error)
        if (error instanceof Error) {
          expect(error.message).toContain(`Compaction parent must be a user message: ${reply.id}`)
        }
      }
    }),
  )

  it.instance(
    "publishes compacted event on continue",
    Effect.gen(function* () {
      const events = yield* EventV2Bridge.Service
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      const msg = yield* createUserMessage(session.id, "hello")
      const msgs = yield* ssn.messages({ sessionID: session.id })
      const done = yield* Deferred.make<void, Error>()
      const seen: string[] = []
      const unsub = yield* events.listen((evt) => {
        seen.push(evt.type)
        if (evt.type !== SessionCompaction.Event.Compacted.type) return Effect.void
        if ((evt.data as typeof SessionCompaction.Event.Compacted.data.Type).sessionID !== session.id)
          return Effect.void
        Deferred.doneUnsafe(done, Effect.void)
        return Effect.void
      })
      yield* Effect.addFinalizer(() => unsub)

      const result = yield* SessionCompaction.use.process({
        parentID: msg.id,
        messages: msgs,
        sessionID: session.id,
        auto: false,
      })

      yield* Deferred.await(done).pipe(Effect.timeout("500 millis"))
      expect(result).toBe("continue")
      expect(seen).toContain(SessionCompaction.Event.Compacted.type)
      expect(seen.filter((type) => type.startsWith("session.next."))).toEqual([])
    }),
  )

  itCompaction.instance(
    "marks summary message as errored on compact result",
    Effect.gen(function* () {
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      const msg = yield* createUserMessage(session.id, "hello")
      const msgs = yield* ssn.messages({ sessionID: session.id })

      const result = yield* SessionCompaction.use.process({
        parentID: msg.id,
        messages: msgs,
        sessionID: session.id,
        auto: false,
      })

      const summary = (yield* ssn.messages({ sessionID: session.id })).find(
        (msg) => msg.info.role === "assistant" && msg.info.summary,
      )

      expect(result).toBe("failed")
      expect(summary?.info.role).toBe("assistant")
      if (summary?.info.role === "assistant") {
        expect(summary.info.finish).toBe("error")
        expect(JSON.stringify(summary.info.error)).toContain("Session too large to compact")
      }
    }).pipe(withCompaction({ result: "compact" })),
  )

  it.instance(
    "adds synthetic continue prompt when auto is enabled",
    Effect.gen(function* () {
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      const msg = yield* createUserMessage(session.id, "hello")
      const msgs = yield* ssn.messages({ sessionID: session.id })

      const result = yield* SessionCompaction.use.process({
        parentID: msg.id,
        messages: msgs,
        sessionID: session.id,
        auto: true,
      })

      const all = yield* ssn.messages({ sessionID: session.id })
      const last = all.at(-1)

      expect(result).toBe("continue")
      expect(last?.info.role).toBe("user")
      expect(last?.parts[0]).toMatchObject({
        type: "text",
        synthetic: true,
        metadata: { compaction_continue: true },
      })
      if (last?.parts[0]?.type === "text") {
        expect(last.parts[0].text).toContain("Continue if you have next steps")
      }
    }),
  )

  itCompaction.instance(
    "persists tail_start_id for retained recent turns",
    Effect.gen(function* () {
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      yield* createUserMessage(session.id, "first")
      const keep = yield* createUserMessage(session.id, "second")
      yield* createUserMessage(session.id, "third")
      yield* createSummaryCompaction(session.id)

      const msgs = yield* ssn.messages({ sessionID: session.id })
      const parent = msgs.at(-1)?.info.id
      expect(parent).toBeTruthy()
      yield* SessionCompaction.use.process({
        parentID: parent!,
        messages: msgs,
        sessionID: session.id,
        auto: false,
      })

      const part = yield* readCompactionPart(session.id)
      expect(part?.type).toBe("compaction")
      expect(part?.tail_start_id).toBe(keep.id)
    }).pipe(withCompaction({ config: cfg({ tail_turns: 2, preserve_recent_tokens: 10_000 }) })),
  )

  itCompaction.instance(
    "shrinks retained tail to fit preserve token budget",
    Effect.gen(function* () {
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      yield* createUserMessage(session.id, "first")
      yield* createUserMessage(session.id, "x".repeat(2_000))
      const keep = yield* createUserMessage(session.id, "tiny")
      yield* createSummaryCompaction(session.id)

      const msgs = yield* ssn.messages({ sessionID: session.id })
      const parent = msgs.at(-1)?.info.id
      expect(parent).toBeTruthy()
      yield* SessionCompaction.use.process({
        parentID: parent!,
        messages: msgs,
        sessionID: session.id,
        auto: false,
      })

      const part = yield* readCompactionPart(session.id)
      expect(part?.type).toBe("compaction")
      expect(part?.tail_start_id).toBe(keep.id)
    }).pipe(withCompaction({ config: cfg({ tail_turns: 2, preserve_recent_tokens: 100 }) })),
  )

  itCompaction.instance(
    "summarizes each stored background-task reminder as written, without the chat request's grouping",
    () => {
      const stub = llm()
      let captured = ""
      stub.push(reply("summary", (input) => (captured = JSON.stringify(input.messages))))
      const runID = "00000000-0000-0000-0000-000000000002"
      const reminder = `<system-reminder>\n[BACKGROUND TASK RESULTS ABOVE]\nA background task notice above still needs your attention.\n<resume-run-id>${runID}</resume-run-id>\n</system-reminder>\n<!-- OMO_INTERNAL_INITIATOR -->`
      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        const burst = yield* createUserMessage(session.id, reminder)
        for (const key of ["c", "d"]) {
          yield* ssn.updatePart({
            id: PartID.ascending(), messageID: burst.id, sessionID: session.id, type: "text", text: reminder,
            metadata: { omoParentWake: key.repeat(64) },
          })
        }
        yield* createSummaryCompaction(session.id)

        const msgs = yield* ssn.messages({ sessionID: session.id })
        yield* SessionCompaction.use.process({ parentID: msgs.at(-1)!.info.id, messages: msgs, sessionID: session.id, auto: false })

        expect(captured.split(`<resume-run-id>${runID}</resume-run-id>`)).toHaveLength(4)
      }).pipe(withCompaction({ llm: stub.llmLayer, config: cfg({ tail_turns: 0 }) }))
    },
    { git: true },
  )

  itCompaction.instance(
    "falls back to full summary when even one recent turn exceeds preserve token budget",
    () => {
      const stub = llm()
      let captured = ""
      stub.push(reply("summary", (input) => (captured = JSON.stringify(input.messages))))
      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        yield* createUserMessage(session.id, "first")
        yield* createUserMessage(session.id, "y".repeat(2_000))
        yield* createSummaryCompaction(session.id)

        const msgs = yield* ssn.messages({ sessionID: session.id })
        const parent = msgs.at(-1)?.info.id
        expect(parent).toBeTruthy()
        yield* SessionCompaction.use.process({ parentID: parent!, messages: msgs, sessionID: session.id, auto: false })

        const part = yield* readCompactionPart(session.id)
        expect(part?.type).toBe("compaction")
        expect(part?.tail_start_id).toBeUndefined()
        expect(captured).toContain("yyyy")
      }).pipe(withCompaction({ llm: stub.llmLayer, config: cfg({ tail_turns: 1, preserve_recent_tokens: 20 }) }))
    },
    { git: true },
  )

  itCompaction.instance(
    "falls back to full summary when retained tail media exceeds preserve token budget",
    () => {
      const stub = llm()
      let captured = ""
      stub.push(reply("summary", (input) => (captured = JSON.stringify(input.messages))))
      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        yield* createUserMessage(session.id, "older")
        const recent = yield* createUserMessage(session.id, "recent image turn")
        yield* ssn.updatePart({
          id: PartID.ascending(),
          messageID: recent.id,
          sessionID: session.id,
          type: "file",
          mime: "image/png",
          filename: "big.png",
          url: `data:image/png;base64,${"a".repeat(4_000)}`,
        })
        yield* createSummaryCompaction(session.id)

        const msgs = yield* ssn.messages({ sessionID: session.id })
        const parent = msgs.at(-1)?.info.id
        expect(parent).toBeTruthy()
        yield* SessionCompaction.use.process({ parentID: parent!, messages: msgs, sessionID: session.id, auto: false })

        const part = yield* readCompactionPart(session.id)
        expect(part?.type).toBe("compaction")
        expect(part?.tail_start_id).toBeUndefined()
        expect(captured).toContain("recent image turn")
        expect(captured).toContain("Attached image/png: big.png")
      }).pipe(withCompaction({ llm: stub.llmLayer, config: cfg({ tail_turns: 1, preserve_recent_tokens: 100 }) }))
    },
    { git: true },
  )

  itCompaction.instance(
    "retains a split turn suffix when a later message fits the preserve token budget",
    () => {
      const stub = llm()
      let captured = ""
      stub.push(reply("summary", (input) => (captured = JSON.stringify(input.messages))))
      return Effect.gen(function* () {
        const test = yield* TestInstance
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        yield* createUserMessage(session.id, "older")
        const recent = yield* createUserMessage(session.id, "recent turn")
        const large = yield* createAssistantMessage(session.id, recent.id, test.directory)
        yield* ssn.updatePart({
          id: PartID.ascending(),
          messageID: large.id,
          sessionID: session.id,
          type: "text",
          text: "z".repeat(2_000),
        })
        const keep = yield* createAssistantMessage(session.id, recent.id, test.directory)
        yield* ssn.updatePart({
          id: PartID.ascending(),
          messageID: keep.id,
          sessionID: session.id,
          type: "text",
          text: "keep tail",
        })
        yield* createSummaryCompaction(session.id)

        const msgs = yield* ssn.messages({ sessionID: session.id })
        const parent = msgs.at(-1)?.info.id
        expect(parent).toBeTruthy()
        yield* SessionCompaction.use.process({ parentID: parent!, messages: msgs, sessionID: session.id, auto: false })

        const part = yield* readCompactionPart(session.id)
        expect(part?.type).toBe("compaction")
        expect(part?.tail_start_id).toBe(keep.id)
        expect(captured).toContain("zzzz")
        expect(captured).not.toContain("keep tail")

        const filtered = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
        expect(filtered.map((msg) => msg.info.id).slice(0, 3)).toEqual([parent!, expect.any(String), keep.id])
        expect(filtered[1]?.info.role).toBe("assistant")
        expect(filtered[1]?.info.role === "assistant" ? filtered[1].info.summary : false).toBe(true)
        expect(filtered.map((msg) => msg.info.id)).not.toContain(large.id)
      }).pipe(withCompaction({ llm: stub.llmLayer, config: cfg({ tail_turns: 1, preserve_recent_tokens: 100 }) }))
    },
    { git: true },
  )

  itCompaction.instance(
    "allows plugins to disable synthetic continue prompt",
    Effect.gen(function* () {
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      const msg = yield* createUserMessage(session.id, "hello")
      const msgs = yield* ssn.messages({ sessionID: session.id })

      const result = yield* SessionCompaction.use.process({
        parentID: msg.id,
        messages: msgs,
        sessionID: session.id,
        auto: true,
      })

      const all = yield* ssn.messages({ sessionID: session.id })
      const last = all.at(-1)

      expect(result).toBe("continue")
      expect(last?.info.role).toBe("assistant")
      expect(
        all.some(
          (msg) =>
            msg.info.role === "user" &&
            msg.parts.some(
              (part) => part.type === "text" && part.synthetic && part.text.includes("Continue if you have next steps"),
            ),
        ),
      ).toBe(false)
    }).pipe(withCompaction({ plugin: autocontinue(false) })),
  )

  itCompaction.instance(
    "moves prompts queued around an in-flight compaction behind the summary",
    () => {
      const stub = llm()
      let captured = ""
      stub.push(reply("summary", (input) => (captured = JSON.stringify(input.messages))))
      return Effect.gen(function* () {
        const test = yield* TestInstance
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        const turn = yield* createMessageAt(session.id, 1_000, { text: "working turn" })
        yield* createInterruptedStep(session.id, turn.id, test.directory, 2_000)
        const before = yield* createMessageAt(session.id, 3_000, { text: "queued before compact" })
        const note = yield* createMessageAt(session.id, 3_500, { text: "plugin note", synthetic: true })
        const compact = yield* createMessageAt(session.id, 4_000, { compaction: true })
        const after = yield* createMessageAt(session.id, 5_000, { text: "queued after compact" })
        yield* ssn.updateMessage({ ...after, noReply: true, profileChosen: true })

        const result = yield* SessionCompaction.use.process({
          parentID: compact.id,
          messages: yield* ssn.messages({ sessionID: session.id }),
          sessionID: session.id,
          auto: false,
          deferQueued: true,
          resume: true,
        })

        const all = yield* ssn.messages({ sessionID: session.id })
        const ids = all.map((msg) => msg.info.id)
        const summary = all.find((msg) => msg.info.role === "assistant" && msg.info.summary)
        const texts = (msg: SessionV1.WithParts | undefined) =>
          msg?.parts.flatMap((part) => (part.type === "text" ? [part.text] : []))

        expect(result).toBe("continue")
        expect(captured).toContain("working turn")
        expect(captured).not.toContain("queued before compact")
        expect(captured).not.toContain("queued after compact")
        expect(summary?.info.role === "assistant" ? summary.info.parentID : undefined).toBe(compact.id)
        expect(ids).not.toContain(before.id)
        expect(ids).not.toContain(after.id)
        expect(ids).toContain(note.id)
        const continued = [expect.stringContaining("Continue if you have next steps")]
        const expected = [continued, ["queued before compact"], ["queued after compact"]]
        expect(all.slice(-3).map(texts)).toEqual(expected)
        expect(all.slice(-2).map(({ info }) => info.role === "user" && info.noReply)).toEqual([undefined, true])
        expect(all.slice(-2).map(({ info }) => info.role === "user" && info.profileChosen)).toEqual([undefined, true])
        expect(all.slice(-3).every((msg) => msg.info.id > summary!.info.id)).toBe(true)
        const filtered = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
        expect(filtered.slice(-3).map(texts)).toEqual(expected)
      }).pipe(withCompaction({ llm: stub.llmLayer }))
    },
    { git: true },
  )

  for (const agent of ["build", "plan"]) {
    itCompaction.instance(
      `moves a queued ${agent} prompt behind the summary without a continuation when a plugin turns that off`,
      Effect.gen(function* () {
        const test = yield* TestInstance
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        const turn = yield* createMessageAt(session.id, 1_000, { text: "working turn" })
        yield* createInterruptedStep(session.id, turn.id, test.directory, 2_000)
        const compact = yield* createMessageAt(session.id, 3_000, { compaction: true })
        yield* createMessageAt(session.id, 4_000, { text: "queued prompt", agent })

        yield* SessionCompaction.use.process({
          parentID: compact.id,
          messages: yield* ssn.messages({ sessionID: session.id }),
          sessionID: session.id,
          auto: false,
          deferQueued: true,
          resume: true,
        })

        const all = yield* ssn.messages({ sessionID: session.id })
        expect(all.at(-1)?.parts[0]).toMatchObject({ type: "text", text: "queued prompt" })
        expect(all.at(-2)?.info).toMatchObject({ role: "assistant", summary: true })
      }).pipe(withCompaction({ plugin: autocontinue(false) })),
      { git: true },
    )
  }

  itCompaction.instance(
    "continues an interrupted turn when only a pause notice is queued behind it",
    Effect.gen(function* () {
      const test = yield* TestInstance
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      const turn = yield* createMessageAt(session.id, 1_000, { text: "working turn" })
      yield* createInterruptedStep(session.id, turn.id, test.directory, 2_000)
      const compact = yield* createMessageAt(session.id, 3_000, { compaction: true })
      const notice = yield* createMessageAt(session.id, 4_000, { text: "Unpaused by the user (TUI)." })
      for (const part of (yield* ssn.messages({ sessionID: session.id })).find(({ info }) => info.id === notice.id)?.parts ?? [])
        if (part.type === "text") yield* ssn.updatePart({ ...part, ignored: true })

      const result = yield* SessionCompaction.use.process({
        parentID: compact.id,
        messages: yield* ssn.messages({ sessionID: session.id }),
        sessionID: session.id,
        auto: true,
        deferQueued: true,
      })

      expect(result).toBe("continue")
      expect((yield* ssn.messages({ sessionID: session.id })).flatMap(({ parts }) =>
        parts.filter((part) => part.type === "text" && part.metadata?.compaction_continue === true))).toHaveLength(1)
    }).pipe(withCompaction()),
    { git: true },
  )

  itCompaction.instance(
    "resumes the interrupted turn after a manual compaction",
    Effect.gen(function* () {
      const test = yield* TestInstance
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      const promptOptions = { priority: "P0", autoSwitch: "off" } as const
      const turn = yield* createMessageAt(session.id, 1_000, {
        text: "working turn",
        variant: "high",
        promptOrigin: origin,
        promptOptions,
      })
      yield* createInterruptedStep(session.id, turn.id, test.directory, 2_000)
      const compact = yield* createMessageAt(session.id, 3_000, { compaction: true })

      const result = yield* SessionCompaction.use.process({
        parentID: compact.id,
        messages: yield* ssn.messages({ sessionID: session.id }),
        sessionID: session.id,
        auto: false,
        deferQueued: true,
        resume: true,
      })

      const last = (yield* ssn.messages({ sessionID: session.id })).at(-1)
      expect(result).toBe("continue")
      expect(last?.info.role === "user" ? last.info.model.variant : undefined).toBe("high")
      expect(last?.info.role === "user" ? last.info.promptOrigin : undefined).toEqual(origin)
      expect(last?.info.role === "user" ? last.info.promptOptions : undefined).toEqual(promptOptions)
      expect(last?.parts[0]).toMatchObject({ type: "text", synthetic: true, metadata: { compaction_continue: true } })
    }).pipe(withCompaction()),
  )

  itCompaction.instance(
    "leaves a manual compaction of an idle session stopped",
    Effect.gen(function* () {
      const test = yield* TestInstance
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      const turn = yield* createMessageAt(session.id, 1_000, { text: "finished turn" })
      yield* createAssistantMessage(session.id, turn.id, test.directory)
      const compact = yield* createMessageAt(session.id, Date.now(), { compaction: true })

      yield* SessionCompaction.use.process({
        parentID: compact.id,
        messages: yield* ssn.messages({ sessionID: session.id }),
        sessionID: session.id,
        auto: false,
      })

      const last = (yield* ssn.messages({ sessionID: session.id })).at(-1)
      expect(last?.info.role === "assistant" && last.info.summary).toBe(true)
    }).pipe(withCompaction()),
  )

  it.instance("automatically continues the referenced work without attributing the compaction marker", () =>
    Effect.gen(function* () {
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      const turn = yield* createUserMessage(session.id, "working turn", origin)
      yield* createUserMessage(session.id, "other work", { ...origin, purpose: "review" })
      yield* SessionCompaction.use.create({
        sessionID: session.id,
        agent: turn.agent,
        model: turn.model,
        auto: true,
        continuationMessageID: turn.id,
      })
      const messages = yield* ssn.messages({ sessionID: session.id })
      const marker = messages.at(-1)
      if (!marker || marker.info.role !== "user") throw new Error("Expected compaction marker")
      expect(marker.info.promptOrigin).toBeUndefined()
      yield* SessionCompaction.use.process({ parentID: marker.info.id, messages, sessionID: session.id, auto: true })
      const continued = (yield* ssn.messages({ sessionID: session.id })).at(-1)
      expect(continued?.info.role === "user" ? continued.info.promptOrigin : undefined).toEqual(origin)
    }),
  )

  it.instance(
    "replays the prior user turn on overflow when earlier context exists",
    Effect.gen(function* () {
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      yield* createUserMessage(session.id, "root")
      const replay = yield* createUserMessage(session.id, "image", origin)
      yield* ssn.updateMessage({ ...replay, promptOptions: { autoReturn: "on" }, noReply: true, profileChosen: true })
      yield* ssn.updatePart({
        id: PartID.ascending(),
        messageID: replay.id,
        sessionID: session.id,
        type: "file",
        mime: "image/png",
        filename: "cat.png",
        url: "https://example.com/cat.png",
      })
      const msg = yield* createUserMessage(session.id, "current")
      const msgs = yield* ssn.messages({ sessionID: session.id })

      const result = yield* SessionCompaction.use.process({
        parentID: msg.id,
        messages: msgs,
        sessionID: session.id,
        auto: true,
        overflow: true,
      })

      const last = (yield* ssn.messages({ sessionID: session.id })).at(-1)

      expect(result).toBe("continue")
      expect(last?.info.role).toBe("user")
      expect(last?.info.role === "user" ? last.info.promptOrigin : undefined).toEqual(origin)
      expect(last?.info.role === "user" ? last.info.promptOptions : undefined).toEqual({ autoReturn: "on" })
      // The replay has to run, so it is no note any more.
      expect(last?.info).toHaveProperty("noReply", false)
      expect(last?.info).not.toHaveProperty("profileChosen")
      expect(last?.parts.some((part) => part.type === "file")).toBe(false)
      expect(
        last?.parts.some((part) => part.type === "text" && part.text.includes("Attached image/png: cat.png")),
      ).toBe(true)
    }),
  )

  for (const [name, image, text, media] of [
    ["explains the missing media", 3_000, "earlier", true],
    ["does not blame media", 0, "earlier", false],
    ["does not blame a small image among much text", 300, "earlier ".repeat(1_000), false],
  ] as const) {
    it.instance(
      `an overflow without a replayable turn ${name}`,
      Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        const earlier = yield* createUserMessage(session.id, text)
        if (image) yield* ssn.updatePart({
          id: PartID.ascending(), messageID: earlier.id, sessionID: session.id,
          type: "file", mime: "image/png", filename: "cat.png", url: `data:image/png;base64,${"A".repeat(image)}`,
        })
        const msg = yield* createUserMessage(session.id, "current")

        const result = yield* SessionCompaction.use.process({
          parentID: msg.id,
          messages: yield* ssn.messages({ sessionID: session.id }),
          sessionID: session.id,
          auto: true,
          overflow: true,
        })

        const last = (yield* ssn.messages({ sessionID: session.id })).at(-1)
        const continuation = last?.parts[0]?.type === "text" ? last.parts[0].text : ""
        expect(result).toBe("continue")
        expect(last?.info.role).toBe("user")
        expect(continuation).toContain("Continue if you have next steps")
        expect(continuation.includes("previous request exceeded the provider's size limit")).toBe(media)
      }),
    )
  }

  itCompaction.instance(
    "stops quickly when aborted during retry backoff",
    () => {
      const stub = llm()
      stub.push(
        Stream.fromAsyncIterable(
          {
            async *[Symbol.asyncIterator]() {
              yield LLMEvent.stepStart({ index: 0 })
              throw new APICallError({
                message: "boom",
                url: "https://example.com/v1/chat/completions",
                requestBodyValues: {},
                statusCode: 503,
                responseHeaders: { "retry-after-ms": "10000" },
                responseBody: '{"error":"boom"}',
                isRetryable: true,
              })
            },
          },
          (err) => err,
        ),
      )

      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const events = yield* EventV2Bridge.Service
        const ready = yield* Deferred.make<void>()
        const session = yield* ssn.create({})
        const msg = yield* createUserMessage(session.id, "hello")
        const msgs = yield* ssn.messages({ sessionID: session.id })
        const off = yield* events.listen((evt) => {
          if (evt.type !== SessionStatus.Event.Status.type) return Effect.void
          const data = evt.data as typeof SessionStatus.Event.Status.data.Type
          if (data.sessionID !== session.id || data.status.type !== "retry") return Effect.void
          Deferred.doneUnsafe(ready, Effect.void)
          return Effect.void
        })
        yield* Effect.addFinalizer(() => off)

        const fiber = yield* SessionCompaction.use
          .process({
            parentID: msg.id,
            messages: msgs,
            sessionID: session.id,
            auto: false,
          })
          .pipe(Effect.forkChild)

        yield* Deferred.await(ready).pipe(Effect.timeout("5 seconds"))
        const start = Date.now()
        yield* Fiber.interrupt(fiber)
        const exit = yield* Fiber.await(fiber).pipe(Effect.timeout("250 millis"))

        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          expect(Cause.hasInterrupts(exit.cause)).toBe(true)
          expect(Date.now() - start).toBeLessThan(250)
        }
      }).pipe(withCompaction({ llm: stub.llmLayer }))
    },
    { git: true },
    { timeout: 10_000 },
  )

  itCompaction.instance(
    "does not leave a summary assistant when aborted before processor setup",
    () =>
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>()
        return yield* Effect.gen(function* () {
          const ssn = yield* SessionNs.Service
          const session = yield* ssn.create({})
          const msg = yield* createUserMessage(session.id, "hello")
          const msgs = yield* ssn.messages({ sessionID: session.id })
          const fiber = yield* SessionCompaction.use
            .process({
              parentID: msg.id,
              messages: msgs,
              sessionID: session.id,
              auto: false,
            })
            .pipe(Effect.forkChild)

          yield* Deferred.await(ready).pipe(Effect.timeout("1 second"))
          yield* Fiber.interrupt(fiber)
          const exit = yield* Fiber.await(fiber).pipe(Effect.timeout("250 millis"))
          const all = yield* ssn.messages({ sessionID: session.id })

          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) expect(Cause.hasInterrupts(exit.cause)).toBe(true)
          expect(all.some((msg) => msg.info.role === "assistant" && msg.info.summary)).toBe(false)
        }).pipe(withCompaction({ plugin: plugin(ready) }))
      }),
    { git: true },
  )

  itCompaction.instance(
    "prices a summary that a fast mode model answered at regular speed as the regular model",
    () => {
      const stub = llm()
      stub.push(
        Stream.make(
          LLMEvent.textStart({ id: "txt-0" }),
          LLMEvent.textDelta({ id: "txt-0", text: "summary" }),
          LLMEvent.textEnd({ id: "txt-0" }),
          LLMEvent.stepFinish({
            index: 0,
            reason: "stop",
            usage: usage({ inputTokens: 1_000_000, outputTokens: 0, totalTokens: 1_000_000 }),
            providerMetadata: { anthropic: { usage: { speed: "standard" } } },
          }),
          LLMEvent.finish({ reason: "stop" }),
        ),
      )
      const regular = { id: ModelV2.ID.make("test-regular"), cost: { input: 4, output: 20, cache: { read: 0, write: 0 } } }
      const fast = createModel({ context: 100_000, output: 32_000, cost: { input: 8, output: 40, cache: { read: 0, write: 0 } } })
      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        const msg = yield* createUserMessage(session.id, "hello")
        const msgs = yield* ssn.messages({ sessionID: session.id })
        yield* SessionCompaction.use.process({ parentID: msg.id, messages: msgs, sessionID: session.id, auto: false })
        const summary = (yield* ssn.messages({ sessionID: session.id })).find(
          (item) => item.info.role === "assistant" && item.info.summary,
        )
        expect(summary?.info).toMatchObject({ modelID: "test-model", effectiveModelID: "test-regular", cost: 4 })
      }).pipe(withCompaction({ llm: stub.llmLayer, provider: ProviderTest.fake({ model: { ...fast, standard: regular } }) }))
    },
    { git: true },
  )

  itCompaction.instance(
    "silently drops reasoning-delta arriving without prior reasoning-start",
    () => {
      // Regression: PR initially auto-created a reasoning Part for orphan deltas (no preceding
      // reasoning-start). Reverted to match dev — drop silently. Pinned here so any future
      // change to processor.ts reasoning-delta handling triggers this test.
      const stub = llm()
      stub.push(
        Stream.make(
          LLMEvent.reasoningDelta({ id: "orphan-1", text: "stray reasoning" }),
          LLMEvent.textStart({ id: "txt-0" }),
          LLMEvent.textDelta({ id: "txt-0", text: "summary" }),
          LLMEvent.textEnd({ id: "txt-0" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop", usage: basicUsage() }),
          LLMEvent.finish({ reason: "stop", usage: basicUsage() }),
        ),
      )
      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        const msg = yield* createUserMessage(session.id, "hello")
        const msgs = yield* ssn.messages({ sessionID: session.id })
        yield* SessionCompaction.use.process({
          parentID: msg.id,
          messages: msgs,
          sessionID: session.id,
          auto: false,
        })

        const summary = (yield* ssn.messages({ sessionID: session.id })).find(
          (item) => item.info.role === "assistant" && item.info.summary,
        )
        expect(summary?.parts.some((part) => part.type === "reasoning")).toBe(false)
        // Sanity: the text part still got through.
        expect(summary?.parts.some((part) => part.type === "text" && part.text === "summary")).toBe(true)
      }).pipe(withCompaction({ llm: stub.llmLayer }))
    },
    { git: true },
  )

  itCompaction.instance(
    "does not allow tool calls while generating the summary",
    () => {
      const stub = llm()
      stub.push(
        Stream.make(
          LLMEvent.toolCall({ id: "call-1", name: "_noop", input: {} }),
          LLMEvent.stepFinish({
            index: 0,
            reason: "tool-calls",
            usage: basicUsage(),
          }),
          LLMEvent.finish({
            reason: "tool-calls",
            usage: basicUsage(),
          }),
        ),
      )
      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        const msg = yield* createUserMessage(session.id, "hello")
        const msgs = yield* ssn.messages({ sessionID: session.id })
        yield* SessionCompaction.use.process({ parentID: msg.id, messages: msgs, sessionID: session.id, auto: false })

        const summary = (yield* ssn.messages({ sessionID: session.id })).find(
          (item) => item.info.role === "assistant" && item.info.summary,
        )

        expect(summary?.info.role).toBe("assistant")
        expect(summary?.parts.some((part) => part.type === "tool")).toBe(false)
      }).pipe(withCompaction({ llm: stub.llmLayer }))
    },
    { git: true },
  )

  itCompaction.instance(
    "summarizes only the head while keeping recent tail out of summary input",
    () => {
      const stub = llm()
      let messages: LLM.StreamInput["messages"] = []
      stub.push(
        reply("summary", (input) => {
          messages = input.messages
        }),
      )
      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        yield* createUserMessage(session.id, "older context")
        yield* createUserMessage(session.id, "keep this turn")
        yield* createUserMessage(session.id, "and this one too")
        yield* createCompactionMarker(session.id)

        const msgs = yield* ssn.messages({ sessionID: session.id })
        const parent = msgs.at(-1)?.info.id
        expect(parent).toBeTruthy()
        yield* SessionCompaction.use.process({
          parentID: parent!,
          messages: msgs,
          sessionID: session.id,
          auto: false,
        })

        const captured = JSON.stringify(messages)
        expect(messages).toHaveLength(1)
        expect(messages[0]?.role).toBe("user")
        expect(captured).toContain("Here is the conversation so far:")
        expect(captured).toContain("<conversation>")
        expect(captured.indexOf("[User]: older context")).toBeLessThan(
          captured.indexOf("Create a new anchored summary"),
        )
        expect(captured).toContain("[User]: older context")
        expect(captured).not.toContain("keep this turn")
        expect(captured).not.toContain("and this one too")
        expect(captured).not.toContain("What did we do so far?")
      }).pipe(
        withCompaction({
          llm: stub.llmLayer,
          config: cfg({ tail_turns: 2, preserve_recent_tokens: 10_000 }),
        }),
      )
    },
    { git: true },
  )

  itCompaction.instance(
    "anchors repeated compactions with the previous summary",
    () => {
      const stub = llm()
      let captured = ""
      stub.push(reply("summary one"))
      stub.push(
        reply("summary two", (input) => {
          captured = JSON.stringify(input.messages)
        }),
      )

      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        yield* createUserMessage(session.id, "older context")
        yield* createUserMessage(session.id, "keep this turn")
        yield* createCompactionMarker(session.id)

        let msgs = yield* ssn.messages({ sessionID: session.id })
        let parent = msgs.at(-1)?.info.id
        expect(parent).toBeTruthy()
        yield* SessionCompaction.use.process({ parentID: parent!, messages: msgs, sessionID: session.id, auto: false })

        yield* createUserMessage(session.id, "latest turn")
        yield* createCompactionMarker(session.id)

        msgs = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
        parent = msgs.at(-1)?.info.id
        expect(parent).toBeTruthy()
        yield* SessionCompaction.use.process({ parentID: parent!, messages: msgs, sessionID: session.id, auto: false })

        expect(captured).toContain("<prior-summary>")
        expect(captured).toContain("summary one")
        expect(captured.match(/summary one/g)?.length).toBe(1)
        expect(captured.indexOf("latest turn")).toBeLessThan(captured.indexOf("<prior-summary>"))
        expect(captured).toContain("summary of the conversation before the <conversation> above")
        expect(captured).toContain("## Important Details")
        expect(captured).toContain("## Work State")
      }).pipe(withCompaction({ llm: stub.llmLayer }))
    },
    { git: true },
  )

  itCompaction.instance(
    "keeps plugin context outside the serialized conversation",
    () => {
      const stub = llm()
      let captured = ""
      stub.push(
        reply("summary", (input) => {
          captured = JSON.stringify(input.messages)
        }),
      )

      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        yield* createUserMessage(session.id, "older context")
        yield* createUserMessage(session.id, "keep this turn")
        yield* createUserMessage(session.id, "and this one too")
        yield* createCompactionMarker(session.id)

        const msgs = yield* ssn.messages({ sessionID: session.id })
        const parent = msgs.at(-1)?.info.id
        expect(parent).toBeTruthy()
        yield* SessionCompaction.use.process({
          parentID: parent!,
          messages: msgs,
          sessionID: session.id,
          auto: false,
        })

        expect(captured).toContain("Prioritize unresolved migration details")
        expect(captured.indexOf("</conversation>")).toBeLessThan(
          captured.indexOf("Prioritize unresolved migration details"),
        )
      }).pipe(
        withCompaction({
          llm: stub.llmLayer,
          plugin: compactionContext("Prioritize unresolved migration details"),
        }),
      )
    },
    { git: true },
  )

  itCompaction.instance(
    "sends the default anchored prompt unchanged when no plugin hooks compaction",
    () =>
      Effect.gen(function* () {
        const result = yield* repeatedCompaction(noHooks)
        expect(result.captured).toContain("<prior-summary>\nsummary one\n</prior-summary>")
        expect(result.captured).toBe(expectedPrompt(result.captured, "summary one"))
      }),
    { git: true },
  )

  itCompaction.instance(
    "passes the prior summary and models to the compacting hook and keeps the prompt byte-identical when untouched",
    () => {
      const seen: { input?: Compacting[0]; output?: Compacting[1] } = {}
      return Effect.gen(function* () {
        const result = yield* repeatedCompaction(
          compactingHook((input, output) => {
            seen.input = input
            seen.output = structuredClone(output)
          }),
        )
        expect(result.captured).toBe(expectedPrompt(result.captured, "summary one"))
        expect(seen.input?.previousSummary).toBe("summary one")
        expect(seen.output).toEqual({ context: [], prompt: undefined, previousSummary: "summary one", stopSequences: [] })
        expect(seen.input?.model).toMatchObject({ providerID: "test", modelID: "test-model" })
        expect(seen.input?.model?.limit.context).toBeGreaterThan(0)
        expect(seen.input?.conversationModel).toMatchObject({ providerID: "test", modelID: "test-model" })
      })
    },
    { git: true },
  )

  itCompaction.instance(
    "anchors the compaction prompt to the prior summary the hook returns without changing the stored one",
    () =>
      Effect.gen(function* () {
        const result = yield* repeatedCompaction(
          compactingHook((_input, output) => {
            output.previousSummary = "projected summary"
          }),
        )
        expect(result.captured).toBe(expectedPrompt(result.captured, "projected summary"))
        expect(result.captured).not.toContain("summary one")
        expect(result.summaries).toEqual(["summary one", "summary two"])
      }),
    { git: true },
  )

  itCompaction.instance(
    "lists what is stored behind the request of an overflow compaction for the compacting hook",
    () => {
      const stub = llm()
      stub.push(reply("summary"))
      let input: Compacting[0] | undefined
      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        yield* createMessageAt(session.id, 1_000, { text: "older context" })
        const refused = yield* createMessageAt(session.id, 2_000, { text: "the refused prompt" })
        const request = yield* createMessageAt(session.id, 3_000, { compaction: true })
        const behind = yield* createMessageAt(session.id, 4_000, { text: "stored behind the request" })
        yield* SessionCompaction.use.process({
          parentID: request.id, messages: yield* ssn.messages({ sessionID: session.id }), sessionID: session.id, auto: true, overflow: true,
        })
        expect(input?.retainedMessages).toEqual([
          { id: behind.id, role: "user", text: "[User]: stored behind the request", rawText: "stored behind the request" },
          { id: refused.id, role: "user", text: "[User]: the refused prompt", rawText: "the refused prompt" },
        ])
      }).pipe(withCompaction({ llm: stub.llmLayer, plugin: compactingHook((value) => { input = value }) }))
    },
    { git: true },
  )

  itCompaction.instance(
    "lists the retained tail for the compacting hook",
    () => {
      const stub = llm()
      stub.push(reply("summary"))
      let input: Compacting[0] | undefined
      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const session = yield* ssn.create({})
        yield* createUserMessage(session.id, "older context")
        const keep = yield* createUserMessage(session.id, "keep this turn")
        const also = yield* createUserMessage(session.id, "and this one too")
        yield* createCompactionMarker(session.id)
        const msgs = yield* ssn.messages({ sessionID: session.id })
        yield* SessionCompaction.use.process({
          parentID: msgs.at(-1)!.info.id,
          messages: msgs,
          sessionID: session.id,
          auto: false,
        })

        expect(input?.previousSummary).toBeUndefined()
        expect(input?.retainedMessages).toEqual([
          { id: keep.id, role: "user", text: "[User]: keep this turn", rawText: "keep this turn" },
          { id: also.id, role: "user", text: "[User]: and this one too", rawText: "and this one too" },
        ])
      }).pipe(
        withCompaction({
          llm: stub.llmLayer,
          config: cfg({ tail_turns: 2, preserve_recent_tokens: 10_000 }),
          plugin: compactingHook((value) => {
            input = value
          }),
        }),
      )
    },
    { git: true },
  )

  itCompaction.instance(
    "serializes repeated compaction history as one user message",
    () => {
      const stub = llm()
      let captured: LLM.StreamInput["messages"] = []
      stub.push(
        reply("summary two", (input) => {
          captured = input.messages
        }),
      )

      return Effect.gen(function* () {
        const ssn = yield* SessionNs.Service
        const test = yield* TestInstance
        const session = yield* ssn.create({})
        const turn = yield* createUserMessage(session.id, "original request")
        const kept = yield* createAssistantMessage(session.id, turn.id, test.directory)
        yield* ssn.updatePart({
          id: PartID.ascending(),
          messageID: kept.id,
          sessionID: session.id,
          type: "tool",
          callID: "read-call",
          tool: "read",
          state: {
            status: "completed",
            input: { filePath: "src/index.ts" },
            output: "file contents",
            title: "src/index.ts",
            metadata: {},
            time: { start: Date.now(), end: Date.now() },
          },
        })

        const previous = yield* ssn.updateMessage({
          id: MessageID.ascending(),
          role: "user",
          model: ref,
          sessionID: session.id,
          agent: "build",
          time: { created: Date.now() },
        })
        yield* ssn.updatePart({
          id: PartID.ascending(),
          messageID: previous.id,
          sessionID: session.id,
          type: "compaction",
          auto: false,
          tail_start_id: kept.id,
        })
        yield* createSummaryAssistantMessage(session.id, previous.id, test.directory, "summary one")
        yield* createCompactionMarker(session.id)

        const msgs = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
        const parent = msgs.at(-1)?.info.id
        expect(parent).toBeTruthy()
        yield* SessionCompaction.use.process({ parentID: parent!, messages: msgs, sessionID: session.id, auto: false })

        expect(captured).toHaveLength(1)
        expect(captured[0]?.role).toBe("user")
        expect(JSON.stringify(captured)).toContain('[Assistant tool call]: read({\\"filePath\\":\\"src/index.ts\\"})')
        expect(JSON.stringify(captured)).toContain("[Tool result]: file contents")
        expect(JSON.stringify(captured)).not.toContain('\\"role\\":\\"assistant\\"')
      }).pipe(withCompaction({ llm: stub.llmLayer, config: cfg({ tail_turns: 0 }) }))
    },
    { git: true },
  )

  // Two compactions waited together and the newer one's tail starts before the older one's request, which is then read
  // behind the newer summary. A third one builds on the newest: what lies between the two tails is in no other place.
  itCompaction.instance("builds on the newest summary when an older one is read behind it", () => {
    const stub = llm()
    let captured = ""
    stub.push(reply("summary three", (input) => { captured = JSON.stringify(input.messages) }))
    return Effect.gen(function* () {
      const ssn = yield* SessionNs.Service
      const test = yield* TestInstance
      const session = yield* ssn.create({})
      yield* createUserMessage(session.id, "older work")
      const kept = yield* createUserMessage(session.id, "a kept prompt")
      const request = (tail?: MessageID) => Effect.gen(function* () {
        const info = yield* ssn.updateMessage({ id: MessageID.ascending(), role: "user", model: ref, sessionID: session.id, agent: "build", time: { created: Date.now() } })
        yield* ssn.updatePart({ id: PartID.ascending(), messageID: info.id, sessionID: session.id, type: "compaction", auto: false, tail_start_id: tail })
        return info.id
      })
      const first = yield* request()
      const second = yield* request(kept.id)
      yield* createSummaryAssistantMessage(session.id, first, test.directory, "summary one")
      yield* createSummaryAssistantMessage(session.id, second, test.directory, "summary two")
      yield* createUserMessage(session.id, "latest turn")
      yield* createCompactionMarker(session.id)
      const msgs = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
      yield* SessionCompaction.use.process({ parentID: msgs.at(-1)!.info.id, messages: msgs, sessionID: session.id, auto: false })
      expect(captured).toContain("summary two")
      expect(captured).not.toContain("summary one")
    }).pipe(withCompaction({ llm: stub.llmLayer }))
  }, { git: true })

  itCompaction.instance("keeps recent pre-compaction turns across repeated compactions", () => {
    const stub = llm()
    stub.push(reply("summary one"))
    stub.push(reply("summary two"))

    return Effect.gen(function* () {
      const ssn = yield* SessionNs.Service
      const session = yield* ssn.create({})
      const u1 = yield* createUserMessage(session.id, "one")
      const u2 = yield* createUserMessage(session.id, "two")
      const u3 = yield* createUserMessage(session.id, "three")
      yield* createCompactionMarker(session.id)

      let msgs = yield* ssn.messages({ sessionID: session.id })
      let parent = msgs.at(-1)?.info.id
      expect(parent).toBeTruthy()
      yield* SessionCompaction.use.process({ parentID: parent!, messages: msgs, sessionID: session.id, auto: false })

      const u4 = yield* createUserMessage(session.id, "four")
      yield* createCompactionMarker(session.id)

      msgs = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
      parent = msgs.at(-1)?.info.id
      expect(parent).toBeTruthy()
      yield* SessionCompaction.use.process({ parentID: parent!, messages: msgs, sessionID: session.id, auto: false })

      const filtered = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
      const ids = filtered.map((msg) => msg.info.id)

      expect(ids).not.toContain(u1.id)
      expect(ids).not.toContain(u2.id)
      expect(ids).toContain(u3.id)
      expect(ids).toContain(u4.id)
      expect(filtered.some((msg) => msg.info.role === "assistant" && msg.info.summary)).toBe(true)
      expect(
        filtered.some((msg) => msg.info.role === "user" && msg.parts.some((part) => part.type === "compaction")),
      ).toBe(true)
    }).pipe(withCompaction({ llm: stub.llmLayer, config: cfg({ tail_turns: 2, preserve_recent_tokens: 10_000 }) }))
  })

  itCompaction.instance(
    "ignores previous summaries when sizing the retained tail",
    Effect.gen(function* () {
      const ssn = yield* SessionNs.Service
      const test = yield* TestInstance
      const session = yield* ssn.create({})
      yield* createUserMessage(session.id, "older")
      const keep = yield* createUserMessage(session.id, "keep this turn")
      const keepReply = yield* createAssistantMessage(session.id, keep.id, test.directory)
      yield* ssn.updatePart({
        id: PartID.ascending(),
        messageID: keepReply.id,
        sessionID: session.id,
        type: "text",
        text: "keep reply",
      })

      yield* createCompactionMarker(session.id)
      const firstCompaction = (yield* ssn.messages({ sessionID: session.id })).at(-1)?.info.id
      expect(firstCompaction).toBeTruthy()
      yield* createSummaryAssistantMessage(session.id, firstCompaction!, test.directory, "summary ".repeat(800))

      const recent = yield* createUserMessage(session.id, "recent turn")
      const recentReply = yield* createAssistantMessage(session.id, recent.id, test.directory)
      yield* ssn.updatePart({
        id: PartID.ascending(),
        messageID: recentReply.id,
        sessionID: session.id,
        type: "text",
        text: "recent reply",
      })

      yield* createCompactionMarker(session.id)
      const msgs = yield* ssn.messages({ sessionID: session.id })
      const parent = msgs.at(-1)?.info.id
      expect(parent).toBeTruthy()
      yield* SessionCompaction.use.process({ parentID: parent!, messages: msgs, sessionID: session.id, auto: false })

      const part = yield* readCompactionPart(session.id)
      expect(part?.type).toBe("compaction")
      expect(part?.tail_start_id).toBe(keep.id)
    }).pipe(withCompaction({ config: cfg({ tail_turns: 2, preserve_recent_tokens: 500 }) })),
  )
})

describe("session.compaction of a conversation larger than the model", () => {
  // 32,000 tokens are left for the request, at two bytes each.
  const limit = 64_000
  const small = () => ProviderTest.fake({ model: createModel({ context: 40_000, output: 8_000 }) })
  const bytes = (text: string) => Buffer.byteLength(text)
  const refuse = (sent: string[], message = "Prompt is too long") => (input: LLM.StreamInput) => {
    sent.push(promptText(input))
    return Stream.fail(new APICallError({
      message, url: "https://example.com", requestBodyValues: {}, statusCode: 400, isRetryable: false,
      responseBody: JSON.stringify({ error: { type: "invalid_request_error", message } }),
    }))
  }
  const addSteps = Effect.fnUntraced(function* (sessionID: SessionID, parentID: MessageID, count: number) {
    const ssn = yield* SessionNs.Service
    for (let i = 0; i < count; i++) {
      const step = yield* createAssistantMessage(sessionID, parentID, "/")
      yield* ssn.updatePart({
        id: PartID.ascending(), messageID: step.id, sessionID, type: "tool", callID: `call-${i}`, tool: "bash",
        state: {
          status: "completed", input: { command: `command ${i} ${"i".repeat(1_500)}` }, output: `output ${i} ${"o".repeat(3_000)}`,
          title: "", metadata: {}, time: { start: 1, end: 2 },
        },
      })
    }
  })
  const run = Effect.fnUntraced(function* (sessionID: SessionID, auto = false, needed = false) {
    const ssn = yield* SessionNs.Service
    yield* SessionCompaction.use.create({ sessionID, agent: "build", model: ref, auto })
    const messages = yield* ssn.messages({ sessionID })
    return yield* SessionCompaction.use.process({ parentID: messages.at(-1)!.info.id, messages, sessionID, auto, needed })
  })
  const answer = Effect.fnUntraced(function* (sessionID: SessionID) {
    const ssn = yield* SessionNs.Service
    const block = "[vibeterm_metadata]\ncall: vibeterm_async_question\n[/vibeterm_metadata]"
    const text = `${block}\n\n---\n\nComment: wait`
    const message = yield* ssn.updateMessage({
      id: MessageID.ascending(), role: "user", sessionID, agent: "build", model: ref, time: { created: Date.now() },
    })
    yield* ssn.updatePart({
      id: PartID.ascending(), messageID: message.id, sessionID, type: "text", text,
      metadata: { vibeterm: { schema: 1, provenance: { block, entries: parseProvenanceBlock(block), modelText: text } } },
    })
  })
  const taskContinuation = Effect.fnUntraced(function* (sessionID: SessionID) {
    const ssn = yield* SessionNs.Service
    const message = yield* ssn.updateMessage({
      id: MessageID.ascending(), role: "user", sessionID, agent: "build", model: ref, time: { created: Date.now() },
    })
    yield* ssn.updatePart({
      id: PartID.ascending(), messageID: message.id, sessionID, type: "text", text: "go on with the task",
      metadata: { omoInternal: true },
    })
  })
  const summaries = (sessionID: SessionID) => SessionNs.use.messages({ sessionID }).pipe(
    Effect.map((all) => all.filter((msg) => msg.info.role === "assistant" && msg.info.summary)),
  )
  const texts = (msg: SessionV1.WithParts) => msg.parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
  /** What says on the request whether an engine is still at it. */
  const marks = (sessionID: SessionID) => SessionNs.use.messages({ sessionID }).pipe(Effect.map((all) => all.flatMap(({ parts }) =>
    parts.flatMap((part) => (part.type === "text" && (part.metadata?.compaction_open || part.metadata?.compaction_closed) ? [part.metadata] : [])))))

  itCompaction.instance("is summarized from a request that fits, with every word a person wrote", () => {
    const stub = llm()
    const sent: string[] = []
    stub.push(reply("the summary", (input) => sent.push(promptText(input))))
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const words = `do the work ${"w".repeat(5_000)}`
      const prompt = yield* createUserMessage(session.id, words)
      yield* addSteps(session.id, prompt.id, 60)

      expect(yield* run(session.id)).toBe("continue")
      expect(sent).toHaveLength(1)
      expect(bytes(sent[0])).toBeLessThanOrEqual(limit)
      expect(sent[0]).toContain(words)
      expect(sent[0]).toContain("command 0 ")
      const [stored, ...others] = yield* summaries(session.id)
      expect(others).toEqual([])
      expect(texts(stored)).toEqual(["the summary", expect.stringMatching(/shortened conversation.*tool results.*Oldest message affected: msg_/)])
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small() }))
  })

  itCompaction.instance("is summarized in parts, and only the last one leaves a finished summary", () => {
    const stub = llm()
    const sent: string[] = []
    const started = Deferred.makeUnsafe<void>()
    const release = Deferred.makeUnsafe<void>()
    const completed: string[] = []
    stub.push(reply("summary of part one", (input) => sent.push(promptText(input))))
    stub.push((input) => Stream.unwrap(Effect.gen(function* () {
      yield* Deferred.succeed(started, undefined)
      yield* Deferred.await(release)
      return reply("summary of both", (input) => sent.push(promptText(input)))(input)
    })))
    const hooks = Layer.mock(Plugin.Service)({
      trigger: <Name extends string, Input, Output>(name: Name, _input: Input, output: Output) => Effect.sync(() => {
        if (name === "experimental.text.complete") completed.push((output as { text: string }).text)
        return output
      }),
      list: () => Effect.succeed([]),
      init: () => Effect.void,
    })
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      yield* createUserMessage(session.id, `pasted ${"p".repeat(90_000)} end of the paste`)
      const fiber = yield* run(session.id).pipe(Effect.forkChild)
      yield* Deferred.await(started)

      // What a kill here would leave behind: no finish and no text, so the compaction still is to be done.
      const [between] = yield* summaries(session.id)
      expect(between.info).toMatchObject({ role: "assistant", finish: undefined, error: undefined })
      expect(texts(between)).toEqual([])

      yield* Deferred.succeed(release, undefined)
      expect(yield* Fiber.join(fiber)).toBe("continue")
      expect(sent).toHaveLength(2)
      for (const text of sent) expect(bytes(text)).toBeLessThanOrEqual(limit)
      expect(sent[1]).toContain("<prior-summary>\nsummary of part one\n</prior-summary>")
      expect(sent[1]).toContain("end of the paste")
      expect((yield* summaries(session.id)).map(texts)).toEqual([["summary of both"]])
      // A plugin that adds to the finished summary adds to that one alone.
      expect(completed).toEqual(["summary of both"])
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small(), plugin: hooks }))
  })

  itCompaction.instance("is asked for in a smaller request when the model refuses it", () => {
    const stub = llm()
    const sent: string[] = []
    const transformInputs: unknown[] = []
    const plugin = Layer.mock(Plugin.Service)({
      trigger: <Name extends string, Input, Output>(name: Name, input: Input, output: Output) => {
        if (name === "experimental.chat.messages.transform") transformInputs.push(input)
        return Effect.succeed(output)
      },
      list: () => Effect.succeed([]),
      init: () => Effect.void,
    })
    stub.push(refuse(sent, "prompt is too long: 64000 tokens > 32000 maximum"))
    stub.push(reply("the summary", (input) => sent.push(promptText(input))))
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const prompt = yield* createUserMessage(session.id, "do the work")
      yield* addSteps(session.id, prompt.id, 30)
      const errors: string[] = []
      const events = yield* EventV2Bridge.Service
      const off = yield* events.listen((event) => Effect.sync(() => { if (event.type === SessionNs.Event.Error.type) errors.push(event.type) }))
      yield* Effect.addFinalizer(() => off)

      expect(yield* run(session.id)).toBe("continue")
      expect(sent).toHaveLength(2)
      expect(transformInputs).toEqual([{}])
      expect(bytes(sent[1])).toBeLessThanOrEqual(bytes(sent[0]) * 0.45)
      const [stored, ...others] = yield* summaries(session.id)
      expect(others).toEqual([])
      expect(stored.info).toMatchObject({ finish: "stop", error: undefined })
      expect(texts(stored)[0]).toBe("the summary")
      expect(errors).toEqual([])
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small(), plugin }))
  })

  // Meridian makes a request fit by leaving out its oldest messages, and says so.
  const cut = (sent: string[], text: string) => (input: LLM.StreamInput) => {
    sent.push(promptText(input))
    const fetch = MeridianTiming.observe(async () =>
      new Response(null, { headers: { [MeridianTiming.OMITTED_HEADER]: "messages=2;of=9;tokens=70" } }))
    return Stream.unwrap(Effect.promise(async () => {
      await fetch("http://127.0.0.1:1/v1/messages", { headers: { "x-request-id": input.requestID ?? "" } })
      return reply(text)(input)
    }))
  }

  itCompaction.instance("is asked for in a smaller request when Meridian left part of the conversation out of it", () => {
    const stub = llm()
    const sent: string[] = []
    stub.push(cut(sent, "a summary of the rest"))
    stub.push(reply("the whole summary", (input) => sent.push(promptText(input))))
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const prompt = yield* createUserMessage(session.id, "do the work")
      yield* addSteps(session.id, prompt.id, 30)

      expect(yield* run(session.id)).toBe("continue")
      expect(sent).toHaveLength(2)
      expect(bytes(sent[1])).toBeLessThan(bytes(sent[0]))
      const [stored, ...others] = yield* summaries(session.id)
      expect(others).toEqual([])
      expect(stored.info).toMatchObject({ finish: "stop", error: undefined })
      expect(stored.info).not.toHaveProperty("historyOmitted")
      expect(texts(stored)[0]).toBe("the whole summary")
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small() }))
  })

  const wideModel = () => ProviderTest.fake({ model: createModel({ context: 400_000, output: 8_000 }) })
  const invalid = (sent: string[], message = "messages: invalid request", statusCode = 400) => (input: LLM.StreamInput) => {
    sent.push(promptText(input))
    return Stream.fail(new APICallError({
      message, url: "https://example.com", requestBodyValues: {}, statusCode, isRetryable: false,
      responseBody: JSON.stringify({ error: { type: "invalid_request_error", message } }),
    }))
  }
  /** What the plugins were told at the end of each compaction, and which messages each try would keep. */
  const settledHook = () => {
    const told: Parameters<Required<Hooks>["experimental.compaction.settled"]>[0][] = []
    const kept: number[] = []
    const layer = Layer.mock(Plugin.Service)({
      trigger: <Name extends string, Input, Output>(name: Name, input: Input, output: Output) => Effect.sync(() => {
        if (name === "experimental.compaction.settled") told.push(input as (typeof told)[number])
        if (name === "experimental.session.compacting") kept.push((input as Compacting[0]).retainedMessages?.length ?? 0)
        return output
      }),
      list: () => Effect.succeed([]),
      init: () => Effect.void,
    })
    return { told, kept, layer }
  }
  const watchErrors = Effect.gen(function* () {
    const errors: string[] = []
    const events = yield* EventV2Bridge.Service
    const off = yield* events.listen((event) => Effect.sync(() => { if (event.type === SessionNs.Event.Error.type) errors.push(event.type) }))
    yield* Effect.addFinalizer(() => off)
    return errors
  })
  /** The commands the summarizer was shown, by their number. */
  const commands = (text: string) => [...text.matchAll(/"command (\d+) /g)].map((match) => Number(match[1]))

  itCompaction.instance("holds nothing of a request that was refused in the middle of its text", () => {
    const stub = llm()
    const sent: string[] = []
    stub.push((input) => Stream.make(
      LLMEvent.reasoningStart({ id: "why" }),
      LLMEvent.reasoningDelta({ id: "why", text: "half a thought" }),
      LLMEvent.textStart({ id: "half" }),
      LLMEvent.textDelta({ id: "half", text: "half a summary" }),
    ).pipe(Stream.concat(refuse(sent)(input))))
    stub.push(reply("the summary", (input) => sent.push(promptText(input))))
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const prompt = yield* createUserMessage(session.id, "do the work")
      yield* addSteps(session.id, prompt.id, 30)

      expect(yield* run(session.id)).toBe("continue")
      expect(sent).toHaveLength(2)
      const [stored, ...others] = yield* summaries(session.id)
      expect(others).toEqual([])
      expect(stored.info).toMatchObject({ finish: "stop", error: undefined })
      expect(texts(stored)[0]).toBe("the summary")
      expect(JSON.stringify(stored.parts)).not.toContain("half a")
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small() }))
  })

  itCompaction.instance("never replaces a conversation that every request had to leave part of out", () => {
    const stub = llm()
    const sent: string[] = []
    for (let i = 0; i < 40; i++) stub.push(cut(sent, "a summary of the rest"))
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const prompt = yield* createUserMessage(session.id, "do the work")
      yield* addSteps(session.id, prompt.id, 60)

      expect(yield* run(session.id)).toBe("failed")
      expect(sent.length).toBeGreaterThan(6)
      const [stored] = yield* summaries(session.id)
      expect(stored.info).toMatchObject({
        finish: "error", error: { name: "ContextOverflowError", data: { message: expect.stringContaining("Meridian left part") } },
      })
      expect(texts(stored)).toEqual([])
      expect(MessageV2.newestSummary(yield* SessionNs.use.messages({ sessionID: session.id }))).toBeUndefined()
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: wideModel() }))
  })

  itCompaction.instance("fails once the whole, the older half and the oldest quarter were each refused at every size", () => {
    const stub = llm()
    const sent: string[] = []
    const hook = settledHook()
    for (let i = 0; i < 40; i++) stub.push(refuse(sent))
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const prompt = yield* createUserMessage(session.id, "do the work")
      yield* addSteps(session.id, prompt.id, 60)
      const errors = yield* watchErrors

      expect(yield* run(session.id)).toBe("failed")
      // Four requests are the first try. No later one is larger than the one refused before it.
      expect(sent.length).toBeGreaterThan(6)
      const sizes = sent.map(bytes)
      for (const [index, size] of sizes.slice(1, 5).entries()) expect(size).toBeLessThan(sizes[index])
      expect(Math.max(...sizes.slice(4))).toBeLessThan(sizes[3])
      const [stored, ...others] = yield* summaries(session.id)
      expect(others).toEqual([])
      expect(stored.info).toMatchObject({ finish: "error", error: { name: "ContextOverflowError" } })
      expect(errors).toHaveLength(1)
      expect(hook.told).toEqual([{
        sessionID: session.id, model: { providerID: "test", modelID: "test-model" }, outcome: "failed", attempts: 4,
        error: expect.stringContaining("Prompt is too long"), firstFailedAt: expect.any(Number), failedAt: expect.any(Number),
      }] as never)
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: wideModel(), plugin: hook.layer }))
  })

  itCompaction.instance("is asked for once more at once when it failed for another reason, with nothing left of the first try", () => {
    const stub = llm()
    const sent: string[] = []
    const hook = settledHook()
    stub.push(invalid(sent))
    stub.push(reply("the summary", (input) => sent.push(promptText(input))))
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const prompt = yield* createUserMessage(session.id, "do the work")
      yield* addSteps(session.id, prompt.id, 6)
      const errors = yield* watchErrors

      expect(yield* run(session.id)).toBe("continue")
      expect(sent).toHaveLength(2)
      expect(sent[1]).toBe(sent[0])
      expect(yield* marks(session.id)).toEqual([{ compaction_closed: true, compaction_finished_by: expect.anything() }])
      const [stored, ...others] = yield* summaries(session.id)
      expect(others).toEqual([])
      expect(stored.info).toMatchObject({ finish: "stop", error: undefined })
      expect(texts(stored)).toEqual(["the summary"])
      expect(errors).toEqual([])
      expect(hook.told).toEqual([{ sessionID: session.id, model: { providerID: "test", modelID: "test-model" }, outcome: "succeeded" }] as never)
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small(), plugin: hook.layer }))
  })

  itCompaction.instance("keeps nothing of a try that broke off in the middle of its text", () => {
    const stub = llm()
    stub.push(Stream.concat(
      Stream.make(LLMEvent.textStart({ id: "txt-0" }), LLMEvent.textDelta({ id: "txt-0", text: "half a summ" })),
      Stream.fail(new APICallError({ message: "invalid request", url: "https://example.com", requestBodyValues: {}, statusCode: 400, isRetryable: false })),
    ))
    stub.push(reply("the summary"))
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      yield* createUserMessage(session.id, "do the work")
      expect(yield* run(session.id)).toBe("continue")
      const [stored, ...others] = yield* summaries(session.id)
      expect(others).toEqual([])
      expect(texts(stored)).toEqual(["the summary"])
      expect(stored.info).toMatchObject({ finish: "stop", error: undefined })
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small() }))
  })

  // What a kill leaves behind while plugins still decide about the continuation.
  itCompaction.instance("counts as done only once what stays behind it is stored too", () => {
    const stub = llm()
    const sent: string[] = []
    for (let i = 0; i < 2; i++) stub.push(invalid(sent))
    stub.push(reply("the summary"))
    const asked = Deferred.makeUnsafe<void>()
    const release = Deferred.makeUnsafe<void>()
    const hooks = Layer.mock(Plugin.Service)({
      trigger: <Name extends string, Input, Output>(name: Name, _input: Input, output: Output) =>
        name === "experimental.compaction.autocontinue"
          ? Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(release)), Effect.as(output))
          : Effect.succeed(output),
      list: () => Effect.succeed([]),
      init: () => Effect.void,
    })
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const prompt = yield* createUserMessage(session.id, "do the work")
      yield* addSteps(session.id, prompt.id, 10)
      const fiber = yield* run(session.id, true).pipe(Effect.forkChild)
      yield* Deferred.await(asked)
      const read = Effect.gen(function* () {
        return MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
      })
      const [unfinished] = yield* summaries(session.id)
      expect(unfinished?.info).toMatchObject({ role: "assistant", finish: undefined, error: undefined })
      expect(unfinished?.info.role === "assistant" && unfinished.info.time.completed).toBeUndefined()
      expect((yield* read)[0]?.info.id).toBe(prompt.id)

      yield* Deferred.succeed(release, undefined)
      expect(yield* Fiber.join(fiber)).toBe("continue")
      expect((yield* summaries(session.id))[0]?.info).toMatchObject({ finish: "stop", time: { completed: expect.any(Number) } })
      expect((yield* read).some((msg) => msg.info.id === prompt.id)).toBe(false)
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small(), plugin: hooks }))
  }, 10_000)

  itCompaction.instance("is read without what a killed engine left of an earlier one, text and note included", () => {
    const stub = llm()
    const sent: string[] = []
    for (let i = 0; i < 2; i++) stub.push(invalid(sent))
    stub.push(reply("the lost summary"))
    stub.push(reply("the summary", (input) => sent.push(promptText(input))))
    const asked = Deferred.makeUnsafe<void>()
    let killed = false
    const hooks = Layer.mock(Plugin.Service)({
      trigger: <Name extends string, Input, Output>(name: Name, _input: Input, output: Output) =>
        name === "experimental.compaction.autocontinue" && !killed
          ? Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never), Effect.as(output))
          : Effect.succeed(output),
      list: () => Effect.succeed([]),
      init: () => Effect.void,
    })
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const prompt = yield* createUserMessage(session.id, "do the work")
      yield* addSteps(session.id, prompt.id, 10)
      const fiber = yield* run(session.id, true).pipe(Effect.forkChild)
      yield* Deferred.await(asked)
      yield* Fiber.interrupt(fiber)
      killed = true
      expect((yield* summaries(session.id)).map(texts)).toEqual([["the lost summary"]])

      const messages = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
      const request = messages.find((msg) => msg.parts.some((part) => part.type === "compaction"))!
      expect(yield* SessionCompaction.use.process({ parentID: request.info.id, messages, sessionID: session.id, auto: true })).toBe("continue")
      expect(sent.at(-1)).not.toContain("the lost summary")
      const read = JSON.stringify(yield* MessageV2.toModelMessagesEffect(
        MessageV2.filterCompacted(yield* MessageV2.stream(session.id)), createModel({ context: 100_000, output: 32_000 }),
      ))
      expect(read).toContain("the summary")
      expect(read).not.toContain("the lost summary")
      expect(read).not.toContain("held_back_messages")
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small(), plugin: hooks }))
  }, 10_000)

  for (const [name, failures, share] of [["older half", 2, 1 / 2], ["oldest quarter", 3, 1 / 4]] as const)
    itCompaction.instance(`covers only the ${name} after ${failures} tries failed, and the rest stays word for word`, () => {
      const stub = llm()
      const sent: string[] = []
      const hook = settledHook()
      for (let i = 0; i < failures; i++) stub.push(invalid(sent))
      stub.push(reply("the summary", (input) => sent.push(promptText(input))))
      return Effect.gen(function* () {
        const session = yield* SessionNs.use.create({})
        const prompt = yield* createUserMessage(session.id, "do the work")
        yield* addSteps(session.id, prompt.id, 40)
        const before = yield* SessionNs.use.messages({ sessionID: session.id })

        expect(yield* run(session.id)).toBe("continue")
        expect(sent).toHaveLength(failures + 1)
        const all = commands(sent[0])
        const older = commands(sent[failures])
        expect(older).toEqual(all.slice(0, older.length))
        expect(older.length / all.length).toBeGreaterThan(share - 0.1)
        expect(older.length / all.length).toBeLessThanOrEqual(share)
        const kept = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
        // One message is the prompt, which the summary covers.
        const rest = before.slice(older.length + 1)
        expect(kept.slice(2, 2 + rest.length)).toEqual(rest)
        expect(kept[0].parts.find(MessageV2.isCompactionNote)).toMatchObject({ text: expect.stringContaining(`held_back_messages: ${rest.length}\n`) })
        // The plugins knew for each try what it would keep.
        expect(hook.kept.at(-1)).toBe(rest.length)
        expect(hook.kept).toHaveLength(failures + 1)
        expect(hook.told).toMatchObject([{ outcome: "succeeded" }])
      }).pipe(withCompaction({ llm: stub.llmLayer, provider: wideModel(), plugin: hook.layer, config: cfg({ tail_turns: 0 }) }))
    })

  itCompaction.instance("goes on to the older half at once when the whole would take too many requests", () => {
    const stub = llm()
    const sent: string[] = []
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const old = yield* createUserMessage(session.id, "the old request")
      yield* addSteps(session.id, old.id, 1)
      yield* createUserMessage(session.id, `pasted ${"p".repeat(2_000_000)}`)
      stub.push(reply("the summary", (input) => sent.push(promptText(input))))

      expect(yield* run(session.id)).toBe("continue")
      expect(sent).toHaveLength(1)
      expect(sent[0]).toContain("the old request")
      expect(sent[0]).not.toContain("pasted")
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small() }))
  })

  for (const [name, status, message] of [
    ["a login that ended", 401, "authentication_error"],
    ["an account without credit", 402, "payment required"],
    ["no account left", 429, "No routable Claude account: 3 accounts spent"],
  ] as const) itCompaction.instance(`uses up no tries on ${name}`, () => {
    const stub = llm()
    const sent: string[] = []
    const hook = settledHook()
    stub.push(invalid(sent, message, status))
    stub.push(reply("not asked for"))
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const prompt = yield* createUserMessage(session.id, "do the work")
      yield* addSteps(session.id, prompt.id, 6)
      const errors = yield* watchErrors

      expect(yield* run(session.id)).toBe("stop")
      expect(sent).toHaveLength(1)
      expect(yield* marks(session.id)).toEqual([{ compaction_closed: true }])
      expect(errors).toHaveLength(1)
      expect(hook.told).toEqual([])
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small(), plugin: hook.layer }))
  })

  for (const [name, waits] of [["while a later try is under way", true], ["before a later try starts", false]] as const)
    itCompaction.instance(`ends its tries when the session is paused ${name}, and waits as if none had been made`, () => {
      const stub = llm()
      const sent: string[] = []
      const hook = settledHook()
      const started = Deferred.makeUnsafe<void>()
      const release = Deferred.makeUnsafe<void>()
      const held = (input: LLM.StreamInput) => Stream.unwrap(Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)), Effect.map(() => invalid(sent)(input))))
      if (waits) stub.push(invalid(sent))
      stub.push(held)
      stub.push(reply("not asked for", (input) => sent.push(promptText(input))))
      return Effect.gen(function* () {
        const pauses = yield* SessionPause.Service
        const session = yield* SessionNs.use.create({})
        const prompt = yield* createUserMessage(session.id, "do the work")
        yield* addSteps(session.id, prompt.id, 6)
        const errors = yield* watchErrors
        const fiber = yield* run(session.id, true, true).pipe(Effect.forkChild)
        yield* Deferred.await(started)
        yield* pauses.write(session.id, { at: 1, mode: "soft", state: "pending", source: { kind: "tui" } })
        // A first try is the step at hand, which a pause lets finish.
        if (!waits) yield* Deferred.succeed(release, undefined)

        expect(yield* Fiber.join(fiber)).toBe("paused")
        expect(sent).toHaveLength(1)
        expect(yield* marks(session.id)).toEqual([{ compaction_closed: true }])
        expect(yield* summaries(session.id)).toEqual([])
        expect(errors).toEqual([])
        expect(hook.told).toEqual([])
      }).pipe(withCompaction({ llm: stub.llmLayer, provider: small(), plugin: hook.layer }))
    }, 10_000)

  itCompaction.instance("ends a later part of its first try that is under way when the session is paused", () => {
    const stub = llm()
    const started = Deferred.makeUnsafe<void>()
    stub.push(reply("summary of part one"))
    stub.push(() => Stream.unwrap(Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never))))
    return Effect.gen(function* () {
      const pauses = yield* SessionPause.Service
      const session = yield* SessionNs.use.create({})
      yield* createUserMessage(session.id, `pasted ${"p".repeat(90_000)} end of the paste`)
      const fiber = yield* run(session.id, true).pipe(Effect.forkChild)
      yield* Deferred.await(started)
      // A person's prompt does not end it: it was never refused.
      yield* createUserMessage(session.id, "wait, one more thing")
      expect(yield* summaries(session.id)).toMatchObject([{ info: { error: undefined } }])
      yield* pauses.write(session.id, { at: 1, mode: "soft", state: "pending", source: { kind: "tui" } })

      expect(yield* Fiber.join(fiber)).toBe("paused")
      expect(yield* summaries(session.id)).toEqual([])
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small() }))
  }, 10_000)

  itCompaction.instance("does not wait for its snapshots when it is paused, nor leaves a failed one to the next tool", () => {
    const stub = llm()
    const started = Deferred.makeUnsafe<void>()
    const finish = Deferred.makeUnsafe<void>()
    stub.push(reply("summary of part one"))
    stub.push(() => Stream.unwrap(Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never))))
    const snapshot = Layer.mock(Snapshot.Service, {
      track: () => Deferred.await(finish).pipe(Effect.as("a".repeat(40))),
      patch: (hash) => Effect.succeed({ hash, files: [] }),
    })
    return Effect.gen(function* () {
      const pauses = yield* SessionPause.Service
      const processors = yield* SessionProcessorModule.SessionProcessor.Service
      const session = yield* SessionNs.use.create({})
      const asked = yield* createUserMessage(session.id, `pasted ${"p".repeat(90_000)} end of the paste`)
      const fiber = yield* run(session.id, true).pipe(Effect.forkChild)
      yield* Deferred.await(started)
      yield* pauses.write(session.id, { at: 1, mode: "soft", state: "pending", source: { kind: "tui" } })
      expect(yield* Fiber.join(fiber)).toBe("paused")
      expect(yield* summaries(session.id)).toEqual([])

      // The turn goes on at once, and its first tool that writes waits for every snapshot that is still under way.
      const step = yield* createInterruptedStep(session.id, asked.id, (yield* TestInstance).directory, Date.now())
      if (step.role !== "assistant") throw new Error("expected an assistant message")
      const next = yield* processors.create({ assistantMessage: step, sessionID: session.id, model: createModel({ context: 100_000, output: 32_000 }) })
      const source = next.waitForSnapshots
      const waiting = yield* (typeof source === "function" ? source(new AbortController().signal).wait : source).pipe(
        Effect.forkChild({ startImmediately: true }),
      )
      yield* Deferred.succeed(finish, undefined)
      expect(Exit.isSuccess(yield* Fiber.await(waiting))).toBe(true)
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small(), snapshot }))
  }, 10_000)

  itCompaction.instance("asks for no other part once the session is paused", () => {
    const stub = llm()
    const sent: string[] = []
    const started = Deferred.makeUnsafe<void>()
    const release = Deferred.makeUnsafe<void>()
    stub.push((input) => {
      sent.push(promptText(input))
      return Stream.unwrap(Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)), Effect.map(() => reply("summary of part one")(input))))
    })
    stub.push(reply("not asked for", (input) => sent.push(promptText(input))))
    return Effect.gen(function* () {
      const pauses = yield* SessionPause.Service
      const session = yield* SessionNs.use.create({})
      yield* createUserMessage(session.id, `pasted ${"p".repeat(90_000)} end of the paste`)
      const fiber = yield* run(session.id).pipe(Effect.forkChild)
      yield* Deferred.await(started)
      yield* pauses.write(session.id, { at: 1, mode: "soft", state: "pending", source: { kind: "tui" } })
      yield* Deferred.succeed(release, undefined)

      expect(yield* Fiber.join(fiber)).toBe("paused")
      expect(sent).toHaveLength(1)
      expect(yield* summaries(session.id)).toEqual([])
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small() }))
  }, 10_000)

  itCompaction.instance("ends its second try when the session is paused while a plugin still prepares it", () => {
    const stub = llm()
    const sent: string[] = []
    const preparing = Deferred.makeUnsafe<void>()
    let prepared = 0
    stub.push(invalid(sent))
    stub.push(reply("not asked for", (input) => sent.push(promptText(input))))
    const hooks = Layer.mock(Plugin.Service)({
      trigger: <Name extends string, Input, Output>(name: Name, _input: Input, output: Output) =>
        name === "experimental.session.compacting" && ++prepared === 2
          ? Deferred.succeed(preparing, undefined).pipe(Effect.andThen(Effect.never), Effect.as(output))
          : Effect.succeed(output),
      list: () => Effect.succeed([]),
      init: () => Effect.void,
    })
    return Effect.gen(function* () {
      const pauses = yield* SessionPause.Service
      const session = yield* SessionNs.use.create({})
      yield* createUserMessage(session.id, "do the work")
      const fiber = yield* run(session.id).pipe(Effect.forkChild)
      yield* Deferred.await(preparing)
      yield* pauses.write(session.id, { at: 1, mode: "soft", state: "pending", source: { kind: "tui" } })

      expect(yield* Fiber.join(fiber)).toBe("paused")
      expect(sent).toHaveLength(1)
      expect(yield* summaries(session.id)).toEqual([])
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small(), plugin: hooks }))
  }, 10_000)

  itCompaction.instance("is put off when a person writes during its second try", () => {
    const stub = llm()
    const sent: string[] = []
    const hook = settledHook()
    const started = Deferred.makeUnsafe<void>()
    stub.push(invalid(sent))
    stub.push(() => Stream.unwrap(Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never))))
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const prompt = yield* createUserMessage(session.id, "do the work")
      yield* addSteps(session.id, prompt.id, 6)
      const fiber = yield* run(session.id, true).pipe(Effect.forkChild)
      yield* Deferred.await(started)
      yield* createUserMessage(session.id, "wait, one more thing")

      expect(yield* Fiber.join(fiber)).toBe("stop")
      const [stored] = yield* summaries(session.id)
      expect(stored.info).toMatchObject({ finish: "error", error: { data: { message: SessionCompaction.PUT_OFF } } })
      expect(yield* marks(session.id)).toEqual([{ compaction_closed: true }])
      expect(hook.told).toEqual([])
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small(), plugin: hook.layer }))
  }, 10_000)

  itCompaction.instance("fails as before when a plugin cannot prepare a later try", () => {
    const stub = llm()
    const sent: string[] = []
    const hook = settledHook()
    stub.push(invalid(sent))
    stub.push(reply("not asked for", (input) => sent.push(promptText(input))))
    let prepared = 0
    const broken = Layer.effect(Plugin.Service, Effect.map(Plugin.Service, (plugin) => Plugin.Service.of({
      ...plugin,
      trigger: (name, input, output) => name === "experimental.session.compacting" && ++prepared > 1
        ? Effect.die(new Error("the plugin is gone"))
        : plugin.trigger(name, input, output),
    }))).pipe(Layer.provide(hook.layer))
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      yield* createUserMessage(session.id, "do the work")
      expect(yield* run(session.id)).toBe("failed")
      expect(sent).toHaveLength(1)
      expect(yield* marks(session.id)).toEqual([{ compaction_closed: true }])
      expect(hook.told).toMatchObject([{ outcome: "failed", error: expect.stringContaining("invalid request") }])
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small(), plugin: broken }))
  })

  itCompaction.instance("still fails as one when a plugin cannot take the news", () => {
    const stub = llm()
    const sent: string[] = []
    for (let i = 0; i < 2; i++) stub.push(invalid(sent))
    const broken = Layer.mock(Plugin.Service)({
      trigger: <Name extends string, Input, Output>(name: Name, _input: Input, output: Output) =>
        name === "experimental.compaction.settled" ? Effect.die(new Error("the question store is gone")) : Effect.succeed(output),
      list: () => Effect.succeed([]),
      init: () => Effect.void,
    })
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      yield* createUserMessage(session.id, "do the work")
      expect(yield* run(session.id)).toBe("failed")
      expect(sent).toHaveLength(2)
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small(), plugin: broken }))
  })

  for (const [name, { auto, needed, write, stops }] of Object.entries({
    "is put off once a person sends a prompt": { auto: true, needed: false, write: undefined, stops: true },
    "is put off once a person's answer is delivered": { auto: true, needed: false, write: answer, stops: true },
    "goes on being asked for after a prompt when the turn needs it": { auto: true, needed: true, write: undefined, stops: false },
    "goes on being asked for after a prompt when a person wanted it": { auto: false, needed: false, write: undefined, stops: false },
  })) itCompaction.instance(
    name,
    () => {
      const stub = llm()
      const sent: string[] = []
      const started = Deferred.makeUnsafe<void>()
      const release = Deferred.makeUnsafe<void>()
      stub.push(refuse(sent))
      stub.push((input) => {
        sent.push(promptText(input))
        return Stream.unwrap(Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(release)), Effect.as(reply("the summary")(input)),
        ))
      })
      return Effect.gen(function* () {
        const session = yield* SessionNs.use.create({})
        const prompt = yield* createUserMessage(session.id, "do the work")
        yield* addSteps(session.id, prompt.id, 30)
        const errors: unknown[] = []
        const events = yield* EventV2Bridge.Service
        const off = yield* events.listen((event) => Effect.sync(() => { if (event.type === SessionNs.Event.Error.type) errors.push(event.data) }))
        yield* Effect.addFinalizer(() => off)
        const fiber = yield* run(session.id, auto, needed).pipe(Effect.forkChild)
        yield* Deferred.await(started)
        yield* write ? write(session.id) : createUserMessage(session.id, "wait, one more thing")
        if (!stops) yield* Deferred.succeed(release, undefined)

        expect(yield* Fiber.join(fiber)).toBe(stops ? "stop" : "continue")
        expect(sent).toHaveLength(2)
        const [stored] = yield* summaries(session.id)
        // It says why it stopped, and nothing announces an abort or a failure.
        if (stops) expect(stored.info).toMatchObject({
          finish: "error", error: { data: { message: expect.stringContaining("put off because you sent a message") } },
        })
        expect(errors).toEqual([])
      }).pipe(withCompaction({ llm: stub.llmLayer, provider: small() }))
    },
    10_000,
  )

  // The message arrives while the first request is open, so what it means is settled before a smaller one is due.
  for (const [name, write, stops] of [
    ["is put off when a person's answer came during the refused request", answer, true],
    ["is asked for in a smaller request when OMO continued a background task during the refused one", taskContinuation, false],
  ] as const) itCompaction.instance(name, () => {
    const stub = llm()
    const sent: string[] = []
    const started = Deferred.makeUnsafe<void>()
    const release = Deferred.makeUnsafe<void>()
    stub.push((input) => Stream.unwrap(Deferred.succeed(started, undefined).pipe(
      Effect.andThen(Deferred.await(release)), Effect.as(refuse(sent)(input)),
    )))
    stub.push(reply("the summary", (input) => sent.push(promptText(input))))
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const prompt = yield* createUserMessage(session.id, "do the work")
      yield* addSteps(session.id, prompt.id, 30)
      const fiber = yield* run(session.id, true).pipe(Effect.forkChild)
      yield* Deferred.await(started)
      yield* write(session.id)
      yield* Deferred.succeed(release, undefined)

      expect(yield* Fiber.join(fiber)).toBe(stops ? "stop" : "continue")
      expect(sent).toHaveLength(stops ? 1 : 2)
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small() }))
  })

  itCompaction.instance("is not asked for again after an interruption", () => {
    const stub = llm()
    const sent: string[] = []
    const started = Deferred.makeUnsafe<void>()
    stub.push(refuse(sent))
    stub.push((input) => {
      sent.push(promptText(input))
      return Stream.unwrap(Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)))
    })
    return Effect.gen(function* () {
      const session = yield* SessionNs.use.create({})
      const prompt = yield* createUserMessage(session.id, "do the work")
      yield* addSteps(session.id, prompt.id, 30)
      const fiber = yield* run(session.id, true).pipe(Effect.forkChild)
      yield* Deferred.await(started)
      yield* Fiber.interrupt(fiber)

      expect(sent).toHaveLength(2)
      const [stored] = yield* summaries(session.id)
      expect(stored.info).toMatchObject({ error: { name: "MessageAbortedError" } })
      expect(texts(stored)).toEqual([])
    }).pipe(withCompaction({ llm: stub.llmLayer, provider: small() }))
  })
})

describe("session.compaction with a chosen cut", () => {
  const messageText = (messages: readonly { role: string; content: unknown }[]) =>
    messages.map((message) => `${message.role}: ${JSON.stringify(message.content)}`)

  // user "old" -> answer | user "cut here" -> tool step -> failed compaction -> user "typed while stuck"
  const stuckSession = Effect.fnUntraced(function* () {
    const ssn = yield* SessionNs.Service
    const test = yield* TestInstance
    const session = yield* ssn.create({})
    const old = yield* createUserMessage(session.id, "old request")
    const oldAnswer = yield* createAssistantMessage(session.id, old.id, test.directory)
    yield* ssn.updatePart({
      id: PartID.ascending(),
      messageID: oldAnswer.id,
      sessionID: session.id,
      type: "text",
      text: "old answer",
    })
    const cut = yield* createUserMessage(session.id, "cut here")
    const step = yield* createAssistantMessage(session.id, cut.id, test.directory)
    yield* ssn.updatePart({
      id: PartID.ascending(),
      messageID: step.id,
      sessionID: session.id,
      type: "reasoning",
      text: "signed thought",
      time: { start: Date.now(), end: Date.now() },
      metadata: { anthropic: { signature: "sig-original" } },
    })
    yield* ssn.updatePart({
      id: PartID.ascending(),
      messageID: step.id,
      sessionID: session.id,
      type: "text",
      text: "x".repeat(5_000),
    })
    yield* createCompactionMarker(session.id)
    const failedRequest = (yield* ssn.messages({ sessionID: session.id })).at(-1)!.info
    const failedAttempt = yield* createSummaryAssistantMessage(session.id, failedRequest.id, test.directory, "")
    yield* ssn.updateMessage({
      ...failedAttempt,
      finish: "error",
      error: new SessionV1.ContextOverflowError({ message: "Session too large to compact" }).toObject(),
    } as SessionV1.Assistant)
    const typed = yield* createUserMessage(session.id, "typed while stuck")
    return { session, old, oldAnswer, cut, step, failedRequest, failedAttempt, typed }
  })

  const compactAt = Effect.fnUntraced(function* (sessionID: SessionID, cut: MessageID) {
    yield* SessionCompaction.use.cut({ sessionID, agent: "build", model: ref, messageID: cut, side: "before" })
    const messages = MessageV2.filterCompacted(yield* MessageV2.stream(sessionID))
    const request = messages.findLast((msg) => msg.parts.some((part) => part.type === "compaction"))!
    return yield* SessionCompaction.use.process({
      parentID: request.info.id,
      messages,
      sessionID,
      auto: false,
    })
  })

  itCompaction.instance("summarizes what came before the cut and keeps the rest in place, however large", () => {
    const stub = llm()
    const prompts: string[] = []
    stub.push(reply("the summary", (input) => prompts.push(promptText(input))))
    return Effect.gen(function* () {
      const { session, old, oldAnswer, cut, step, typed } = yield* stuckSession()
      expect(yield* compactAt(session.id, cut.id)).toBe("continue")

      expect(prompts).toHaveLength(1)
      expect(prompts[0]).toContain("old request")
      expect(prompts[0]).toContain("old answer")
      expect(prompts[0]).not.toContain("cut here")

      const kept = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
      const ids = kept.map((msg) => msg.info.id)
      expect(ids).not.toContain(old.id)
      expect(ids).not.toContain(oldAnswer.id)
      expect(ids.indexOf(cut.id)).toBe(2)
      expect(ids.indexOf(step.id)).toBeGreaterThan(ids.indexOf(cut.id))
      expect(ids.indexOf(typed.id)).toBeGreaterThan(ids.indexOf(step.id))
      expect(kept.find((msg) => msg.info.id === step.id)?.parts.find((part) => part.type === "reasoning")).toMatchObject({
        metadata: { anthropic: { signature: "sig-original" } },
      })
    }).pipe(withCompaction({ llm: stub.llmLayer, config: cfg({ tail_turns: 1, preserve_recent_tokens: 10 }) }))
  })

  itCompaction.instance("tells the model what was held back, between the summary and the backlog", () => {
    const stub = llm()
    stub.push(reply("the summary"))
    return Effect.gen(function* () {
      const { session, cut, typed } = yield* stuckSession()
      yield* compactAt(session.id, cut.id)

      const model = createModel({ context: 100_000, output: 32_000 })
      const sent = messageText(
        yield* MessageV2.toModelMessagesEffect(MessageV2.filterCompacted(yield* MessageV2.stream(session.id)), model),
      )
      const at = (text: string) => sent.findIndex((message) => message.includes(text))
      expect(at("the summary")).toBeGreaterThanOrEqual(0)
      expect(at("[vibeterm_metadata]")).toBe(at("the summary") + 1)
      expect(at("cut here")).toBe(at("[vibeterm_metadata]") + 1)
      expect(at("typed while stuck")).toBeGreaterThan(at("cut here"))
      const note = sent[at("[vibeterm_metadata]")]
      expect(note).toStartWith("user:")
      expect(note).toContain("held_back_messages: 3")
      expect(note).toContain(`first_held_back: ${cut.id}`)
      expect(note).toContain(`last_held_back: ${typed.id}`)
      expect(note).toContain("failed_compactions_left_out: 1")
      // The failed attempt adds nothing: only the completed compaction asks for a summary.
      expect(sent.filter((message) => message.includes("What did we do so far?"))).toHaveLength(1)
    }).pipe(withCompaction({ llm: stub.llmLayer }))
  })

  itCompaction.instance("counts only the failed compactions among the messages held back", () => {
    const stub = llm()
    stub.push(reply("the summary"))
    return Effect.gen(function* () {
      const { session, typed } = yield* stuckSession()
      yield* compactAt(session.id, typed.id)
      const note = MessageV2.filterCompacted(yield* MessageV2.stream(session.id))
        .flatMap((msg) => msg.parts)
        .find(MessageV2.isCompactionNote)
      // Read first: bun's toMatchObject writes its matchers into the object it checks.
      const instant = (key: string) =>
        (note?.type === "text" && note.text.match(new RegExp(`^${key}: (\\S+)`, "m"))?.[1]) || ""
      expect(instant("compacted_at_local")).toMatch(/[+-]\d{2}:\d{2}$/)
      expect(Date.parse(instant("compacted_at_local"))).toBe(Date.parse(instant("compacted_at")))
      expect(note).toMatchObject({ text: expect.stringContaining("held_back_messages: 1\n") })
      expect(note).not.toMatchObject({ text: expect.stringContaining("failed_compactions_left_out") })
    }).pipe(withCompaction({ llm: stub.llmLayer }))
  })

  itCompaction.instance("cuts between two steps of a turn without parting a tool call from its result", () => {
    const stub = llm()
    stub.push(reply("the summary"))
    return Effect.gen(function* () {
      const ssn = yield* SessionNs.Service
      const test = yield* TestInstance
      const session = yield* ssn.create({})
      const prompt = yield* createUserMessage(session.id, "one long turn")
      const steps = yield* Effect.forEach(["call-1", "call-2", "call-3"], (callID) =>
        Effect.gen(function* () {
          const step = yield* createAssistantMessage(session.id, prompt.id, test.directory)
          yield* ssn.updatePart({
            id: PartID.ascending(),
            messageID: step.id,
            sessionID: session.id,
            type: "tool",
            tool: "bash",
            callID,
            state: {
              status: "completed",
              input: { command: callID },
              output: `output of ${callID}`,
              title: callID,
              metadata: {},
              time: { start: 1, end: 2 },
            },
          })
          return step
        }),
      )
      yield* compactAt(session.id, steps[1].id)

      const sent = yield* MessageV2.toModelMessagesEffect(
        MessageV2.filterCompacted(yield* MessageV2.stream(session.id)),
        createModel({ context: 100_000, output: 32_000 }),
      )
      const ids = (type: string) =>
        sent.flatMap((message) =>
          Array.isArray(message.content)
            ? message.content.flatMap((part) => (part.type === type && "toolCallId" in part ? [part.toolCallId] : []))
            : [],
        )
      expect(ids("tool-call")).toEqual(["call-2", "call-3"])
      expect(ids("tool-result")).toEqual(["call-2", "call-3"])
    }).pipe(withCompaction({ llm: stub.llmLayer }))
  })

  itCompaction.instance("keeps an earlier compaction in force when a cut compaction fails", () => {
    return Effect.gen(function* () {
      const ssn = yield* SessionNs.Service
      const test = yield* TestInstance
      const session = yield* ssn.create({})
      const old = yield* createUserMessage(session.id, "old request")
      yield* createCompactionMarker(session.id)
      const first = (yield* ssn.messages({ sessionID: session.id })).at(-1)!.info
      yield* createSummaryAssistantMessage(session.id, first.id, test.directory, "first summary")
      const later = yield* createUserMessage(session.id, "later")
      const newest = yield* createUserMessage(session.id, "newest")
      expect(yield* compactAt(session.id, newest.id)).toBe("failed")

      const ids = MessageV2.filterCompacted(yield* MessageV2.stream(session.id)).map((msg) => msg.info.id)
      expect(ids[0]).toBe(first.id)
      expect(ids).toContain(later.id)
      expect(ids).not.toContain(old.id)
    }).pipe(withCompaction({ result: "compact" }))
  })

  itCompaction.instance("refuses a cut with nothing before it or outside the active context, and stores no request", () =>
    Effect.gen(function* () {
      const { session, old, cut, step } = yield* stuckSession()
      const ssn = yield* SessionNs.Service
      const before = (yield* ssn.messages({ sessionID: session.id })).length
      const refusal = (messageID: MessageID, side: "before" | "after") =>
        SessionCompaction.use
          .cut({ sessionID: session.id, agent: "build", model: ref, messageID, side })
          .pipe(Effect.flip, Effect.map((error) => error._tag))
      expect(yield* refusal(old.id, "before")).toBe("CompactionCutUnavailable")
      expect(yield* refusal(MessageID.ascending(), "before")).toBe("CompactionCutUnavailable")
      expect((yield* ssn.messages({ sessionID: session.id })).length).toBe(before)

      yield* SessionCompaction.use.cut({
        sessionID: session.id,
        agent: "build",
        model: ref,
        messageID: cut.id,
        side: "after",
      })
      const request = (yield* ssn.messages({ sessionID: session.id })).at(-1)
      expect(request?.parts[0]).toMatchObject({ type: "compaction", cut: step.id })
    }).pipe(withCompaction()),
  )

  itCompaction.instance("counts a pending revert as applied when it checks a cut", () =>
    Effect.gen(function* () {
      const { session, old, cut, step, typed } = yield* stuckSession()
      const ssn = yield* SessionNs.Service
      const check = (messageID: MessageID, side: "before" | "after") =>
        SessionCompaction.use
          .checkCut({ sessionID: session.id, messageID, side })
          .pipe(Effect.match({ onSuccess: () => "ok", onFailure: (error) => error._tag }))
      yield* ssn.setRevert({ sessionID: session.id, revert: { messageID: step.id }, summary: undefined })
      expect(yield* check(cut.id, "after")).toBe("ok")
      expect(yield* check(step.id, "before")).toBe("CompactionCutUnavailable")
      expect(yield* check(typed.id, "before")).toBe("CompactionCutUnavailable")

      // A revert to a part keeps the start of its message; one into summarized history leaves nothing to judge by.
      const partID = PartID.ascending()
      yield* ssn.setRevert({ sessionID: session.id, revert: { messageID: step.id, partID }, summary: undefined })
      expect(yield* check(step.id, "before")).toBe("ok")
      yield* ssn.setRevert({ sessionID: session.id, revert: { messageID: old.id }, summary: undefined })
      expect(yield* check(cut.id, "after")).toBe("CompactionCutUnavailable")

      // Applying a revert whose message is gone removes nothing.
      yield* ssn.setRevert({ sessionID: session.id, revert: { messageID: MessageID.ascending() }, summary: undefined })
      expect(yield* check(typed.id, "before")).toBe("ok")
    }).pipe(withCompaction()),
  )
})

describe("util.token.estimate", () => {
  test("estimates tokens from text (4 chars per token)", () => {
    const text = "x".repeat(4000)
    expect(Token.estimate(text)).toBe(1000)
  })

  test("estimates tokens from larger text", () => {
    const text = "y".repeat(20_000)
    expect(Token.estimate(text)).toBe(5000)
  })

  test("returns 0 for empty string", () => {
    expect(Token.estimate("")).toBe(0)
  })
})

describe("SessionNs.getUsage", () => {
  test("normalizes standard usage to token format", () => {
    const model = createModel({ context: 100_000, output: 32_000 })
    const result = SessionNs.getUsage({
      model,
      usage: usage({ inputTokens: 1000, outputTokens: 500, totalTokens: 1500 }),
    })

    expect(result.tokens.input).toBe(1000)
    expect(result.tokens.output).toBe(500)
    expect(result.tokens.reasoning).toBe(0)
    expect(result.tokens.cache.read).toBe(0)
    expect(result.tokens.cache.write).toBe(0)
  })

  test("extracts cached tokens to cache.read", () => {
    const model = createModel({ context: 100_000, output: 32_000 })
    const result = SessionNs.getUsage({
      model,
      usage: usage({ inputTokens: 1000, outputTokens: 500, totalTokens: 1500, cacheReadInputTokens: 200 }),
    })

    expect(result.tokens.input).toBe(800)
    expect(result.tokens.cache.read).toBe(200)
  })

  test("handles anthropic cache write metadata", () => {
    const model = createModel({ context: 100_000, output: 32_000 })
    const result = SessionNs.getUsage({
      model,
      usage: usage({ inputTokens: 1000, outputTokens: 500, totalTokens: 1500 }),
      metadata: {
        anthropic: {
          cacheCreationInputTokens: 300,
        },
      },
    })

    expect(result.tokens.cache.write).toBe(300)
  })

  test("subtracts cached tokens for anthropic provider", () => {
    const model = createModel({ context: 100_000, output: 32_000 })
    // AI SDK v6 normalizes inputTokens to include cached tokens for all providers
    const result = SessionNs.getUsage({
      model,
      usage: usage({ inputTokens: 1000, outputTokens: 500, totalTokens: 1500, cacheReadInputTokens: 200 }),
      metadata: {
        anthropic: {},
      },
    })

    expect(result.tokens.input).toBe(800)
    expect(result.tokens.cache.read).toBe(200)
  })

  test("separates reasoning tokens from output tokens", () => {
    const model = createModel({ context: 100_000, output: 32_000 })
    const result = SessionNs.getUsage({
      model,
      usage: usage({ inputTokens: 1000, outputTokens: 500, reasoningTokens: 100, totalTokens: 1500 }),
    })

    expect(result.tokens.input).toBe(1000)
    expect(result.tokens.output).toBe(400)
    expect(result.tokens.reasoning).toBe(100)
    expect(result.tokens.total).toBe(1500)
  })

  test("does not double count reasoning tokens in cost", () => {
    const model = createModel({
      context: 100_000,
      output: 32_000,
      cost: {
        input: 0,
        output: 15,
        cache: { read: 0, write: 0 },
      },
    })
    const result = SessionNs.getUsage({
      model,
      usage: usage({ inputTokens: 0, outputTokens: 1_000_000, reasoningTokens: 250_000, totalTokens: 1_000_000 }),
    })

    expect(result.tokens.output).toBe(750_000)
    expect(result.tokens.reasoning).toBe(250_000)
    expect(result.cost).toBe(15)
  })

  test("handles undefined optional values gracefully", () => {
    const model = createModel({ context: 100_000, output: 32_000 })
    const result = SessionNs.getUsage({
      model,
      usage: usage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
    })

    expect(result.tokens.input).toBe(0)
    expect(result.tokens.output).toBe(0)
    expect(result.tokens.reasoning).toBe(0)
    expect(result.tokens.cache.read).toBe(0)
    expect(result.tokens.cache.write).toBe(0)
    expect(Number.isNaN(result.cost)).toBe(false)
  })

  test("ignores malformed cost fields", () => {
    const model = createModel({
      context: 100_000,
      output: 32_000,
      cost: { input: 3, output: 15, cache: { read: 0.3, write: 3.75 } },
    })
    Object.assign(model.cost, { input: {} })

    const result = SessionNs.getUsage({
      model,
      usage: usage({ inputTokens: 1_000_000, outputTokens: 100_000, totalTokens: 1_100_000 }),
    })

    expect(result.cost).toBe(1.5)
  })

  test("calculates cost correctly", () => {
    const model = createModel({
      context: 100_000,
      output: 32_000,
      cost: {
        input: 3,
        output: 15,
        cache: { read: 0.3, write: 3.75 },
      },
    })
    const result = SessionNs.getUsage({
      model,
      usage: usage({ inputTokens: 1_000_000, outputTokens: 100_000, totalTokens: 1_100_000 }),
    })

    expect(result.cost).toBe(3 + 1.5)
  })

  test("uses authoritative Copilot billed cost when provided", () => {
    const result = SessionNs.getUsage({
      model: createModel({
        context: 100_000,
        output: 32_000,
        cost: { input: 3, output: 15, cache: { read: 0.3, write: 0.3 } },
      }),
      usage: usage({ inputTokens: 11_774, outputTokens: 39, totalTokens: 11_813 }),
      metadata: { copilot: { totalNanoAiu: 4_473_525_000 } },
    })

    expect(result.cost).toBe(0.04473525)
  })

  test("uses matching context cost tier before over-200k fallback", () => {
    const model = createModel({
      context: 1_000_000,
      output: 32_000,
      cost: {
        input: 1,
        output: 2,
        cache: { read: 0.1, write: 0.5 },
        tiers: [
          {
            input: 3,
            output: 4,
            cache: { read: 0.3, write: 1.5 },
            tier: { type: "context", size: 200_000 },
          },
          {
            input: 5,
            output: 6,
            cache: { read: 0.5, write: 2.5 },
            tier: { type: "context", size: 500_000 },
          },
        ],
        experimentalOver200K: {
          input: 100,
          output: 100,
          cache: { read: 100, write: 100 },
        },
      },
    })
    const result = SessionNs.getUsage({
      model,
      usage: usage({
        inputTokens: 650_000,
        outputTokens: 100_000,
        totalTokens: 750_000,
        cacheReadInputTokens: 100_000,
      }),
    })

    expect(result.tokens.input).toBe(550_000)
    expect(result.cost).toBe(2.75 + 0.6 + 0.05)
  })

  test("a model with cost tiers of its own is never priced by the over-200k rates", () => {
    const model = createModel({
      context: 1_000_000,
      output: 32_000,
      cost: {
        input: 1,
        output: 2,
        cache: { read: 0.1, write: 0.5 },
        tiers: [
          {
            input: 5,
            output: 6,
            cache: { read: 0.5, write: 2.5 },
            tier: { type: "context", size: 500_000 },
          },
        ],
        experimentalOver200K: {
          input: 3,
          output: 4,
          cache: { read: 0.3, write: 1.5 },
        },
      },
    })
    const result = SessionNs.getUsage({
      model,
      usage: usage({ inputTokens: 300_000, outputTokens: 100_000, totalTokens: 400_000 }),
    })

    expect(result.cost).toBe(0.3 + 0.2)
  })

  test("over-200k rates price a model without cost tiers", () => {
    const model = createModel({
      context: 1_000_000,
      output: 32_000,
      cost: {
        input: 1,
        output: 2,
        cache: { read: 0.1, write: 0.5 },
        experimentalOver200K: { input: 3, output: 4, cache: { read: 0.3, write: 1.5 } },
      },
    })
    const cost = (inputTokens: number) => SessionNs.getUsage({ model, usage: usage({ inputTokens, outputTokens: 0 }) }).cost

    expect(cost(200_000)).toBe(0.2)
    expect(cost(300_000)).toBe(0.9)
  })

  test.each(["@ai-sdk/anthropic", "@ai-sdk/amazon-bedrock", "@ai-sdk/google-vertex/anthropic"])(
    "computes total from components for %s models",
    (npm) => {
      const model = createModel({ context: 100_000, output: 32_000, npm })
      // AI SDK v6: inputTokens includes cached tokens for all providers
      const item = usage({
        inputTokens: 1000,
        outputTokens: 500,
        totalTokens: 1500,
        cacheReadInputTokens: 200,
      })
      if (npm === "@ai-sdk/amazon-bedrock") {
        const result = SessionNs.getUsage({
          model,
          usage: item,
          metadata: {
            bedrock: {
              usage: {
                cacheWriteInputTokens: 300,
              },
            },
          },
        })

        // inputTokens (1000) includes cache, so adjusted = 1000 - 200 - 300 = 500
        expect(result.tokens.input).toBe(500)
        expect(result.tokens.cache.read).toBe(200)
        expect(result.tokens.cache.write).toBe(300)
        // total = adjusted (500) + output (500) + cacheRead (200) + cacheWrite (300)
        expect(result.tokens.total).toBe(1500)
        return
      }

      const result = SessionNs.getUsage({
        model,
        usage: item,
        metadata: {
          anthropic: {
            cacheCreationInputTokens: 300,
          },
        },
      })

      // inputTokens (1000) includes cache, so adjusted = 1000 - 200 - 300 = 500
      expect(result.tokens.input).toBe(500)
      expect(result.tokens.cache.read).toBe(200)
      expect(result.tokens.cache.write).toBe(300)
      // total = adjusted (500) + output (500) + cacheRead (200) + cacheWrite (300)
      expect(result.tokens.total).toBe(1500)
    },
  )

  test("extracts cache write tokens from vertex metadata key", () => {
    const model = createModel({ context: 100_000, output: 32_000, npm: "@ai-sdk/google-vertex/anthropic" })
    const result = SessionNs.getUsage({
      model,
      usage: usage({ inputTokens: 1000, outputTokens: 500, totalTokens: 1500, cacheReadInputTokens: 200 }),
      metadata: {
        vertex: {
          cacheCreationInputTokens: 300,
        },
      },
    })

    expect(result.tokens.input).toBe(500)
    expect(result.tokens.cache.read).toBe(200)
    expect(result.tokens.cache.write).toBe(300)
  })
})
