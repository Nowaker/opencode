import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { eq } from "drizzle-orm"
import path from "node:path"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { MCP } from "@/mcp"
import { Session } from "@/session/session"
import { SessionPause } from "@/session/pause"
import { SessionPrompt } from "@/session/prompt"
import { SessionSummary } from "@/session/summary"
import { MessageID, PartID, type SessionID } from "@/session/schema"
import { SessionTurnRoute } from "@/session/turn-route"
import { TestInstance } from "../fixture/fixture"
import { pollWithTimeout, testEffect } from "../lib/effect"
import { TestLLMServer } from "../lib/llm-server"
import { testProviderConfig } from "../lib/test-provider"

const it = testEffect(LayerNode.compile(
  LayerNode.group([
    SessionPrompt.node,
    SessionPause.node,
    SessionProjector.node,
    Session.node,
    Database.node,
    FSUtil.node,
    LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] }),
  ]),
  [
    [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true })],
    [MCP.node, Layer.mock(MCP.Service, {
      tools: () => Effect.succeed({}),
      instructions: () => Effect.succeed([]),
      clients: () => Effect.succeed({}),
    })],
    [SessionSummary.node, Layer.mock(SessionSummary.Service, { summarize: () => Effect.void })],
  ],
))

const model = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test-model") }
const alternate = { ...model, modelID: ModelV2.ID.make("alternate-model") }
const setup = Effect.fn("turnRouteLifecycle.setup")(function* () {
  const instance = yield* TestInstance
  const llm = yield* TestLLMServer
  const fs = yield* FSUtil.Service
  const config = testProviderConfig(llm.url)
  const provider = config.provider.test
  yield* fs.writeWithDirs(path.join(instance.directory, "opencode.json"), JSON.stringify({
    ...config,
    provider: { test: { ...provider, models: {
      ...provider.models,
      [alternate.modelID]: { ...provider.models["test-model"], id: alternate.modelID, name: "Alternate Model" },
    } } },
  }))
  const sessions = yield* Session.Service
  const prompt = yield* SessionPrompt.Service
  const chat = yield* sessions.create({ title: "Route lifecycle" })
  const input = yield* prompt.prompt({
    sessionID: chat.id,
    agent: "build",
    model,
    noReply: true,
    parts: [{ type: "text", text: "unfinished local input" }],
  })
  const binding = {
    sessionID: chat.id,
    messageID: input.info.id,
    ...(process.env.VIBETERM_MACHINE_ID && { machineID: process.env.VIBETERM_MACHINE_ID }),
    selection: { agent: "build", model: alternate },
    kind: "manual",
    pending: true,
  } satisfies SessionTurnRoute.Binding
  expect(yield* sessions.setTurnRoute(chat.id, undefined, binding)).toBe(true)
  expect((yield* sessions.get(chat.id)).metadata?.turnRoute).toEqual(binding)
  return { sessions, prompt, llm, sessionID: chat.id, binding }
})

const importBinding = Effect.fn("turnRouteLifecycle.importBinding")(function* (sessionID: SessionID, binding: SessionTurnRoute.Binding) {
  const database = yield* Database.Service
  const sessions = yield* Session.Service
  const existing = yield* sessions.get(sessionID)
  // Represent an already-imported row, not a call to Vibeterm copy or sync.
  yield* database.db.update(SessionTable)
    .set({ metadata: { ...existing.metadata, turnRoute: binding } })
    .where(eq(SessionTable.id, sessionID))
    .run()
    .pipe(Effect.orDie)
  expect((yield* sessions.get(sessionID)).metadata?.turnRoute).toEqual(binding)
})

for (const ending of ["idle abort", "paused abort", "archive"] as const) {
  it.instance(`${ending} retires the persisted route with a null tombstone`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const later = ending === "paused abort" ? yield* Effect.gen(function* () {
        const pauses = yield* SessionPause.Service
        const { pause } = yield* ctx.prompt.pause({ sessionID: ctx.sessionID })
        yield* pauses.write(ctx.sessionID, { ...pause, error: {
          code: "no_routable_account", message: "No routable account", model: alternate,
          api_error: { name: "APIError", statusCode: 429 }, retryMessageID: ctx.binding.messageID,
        } })
        const queued = yield* ctx.prompt.prompt({
          sessionID: ctx.sessionID, agent: "build", model: alternate,
          parts: [{ type: "text", text: "later queued input B" }],
        })
        expect(yield* pauses.get(ctx.sessionID)).toMatchObject({
          state: "paused", error: { retryMessageID: ctx.binding.messageID },
          held: [expect.objectContaining({ messageID: queued.info.id })],
        })
        return queued.info.id
      }) : undefined

      if (ending === "archive") {
        yield* ctx.sessions.setArchived({ sessionID: ctx.sessionID, time: Date.now() })
      } else {
        yield* ctx.prompt.cancel(ctx.sessionID)
      }

      expect((yield* ctx.sessions.get(ctx.sessionID)).metadata?.turnRoute).toBeNull()
      expect(yield* ctx.llm.calls).toBe(0)
      if (later) {
        const messages = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
        expect(messages.map((message) => message.info)).toContainEqual(expect.objectContaining({
          role: "assistant",
          parentID: ctx.binding.messageID,
          finish: "error",
          time: expect.objectContaining({ completed: expect.any(Number) }),
          error: expect.objectContaining({ name: "MessageAbortedError" }),
        }))
        const pauses = yield* SessionPause.Service
        expect((yield* pauses.get(ctx.sessionID))?.error?.retryMessageID).toBeUndefined()
        expect((yield* pauses.get(ctx.sessionID))?.held?.map((entry) => entry.messageID)).toEqual([later])
        yield* ctx.llm.text("answer B")
        yield* ctx.prompt.unpause({ sessionID: ctx.sessionID })
        const replies = yield* pollWithTimeout(ctx.sessions.messages({ sessionID: ctx.sessionID }).pipe(
          Effect.map((rows) => {
            const assistants = rows.flatMap(({ info }) => info.role === "assistant" ? [info] : [])
            return assistants.some((info) => info.parentID === later && info.time.completed) ? assistants : undefined
          }),
        ), "plain unpause did not finish B")
        expect(replies.map((info) => info.parentID)).toEqual([ctx.binding.messageID, later])
        const requests = yield* ctx.llm.inputs
        expect(requests).toHaveLength(1)
        expect(requests[0].model).toBe(alternate.modelID)
        expect(JSON.stringify(requests[0])).toContain("later queued input B")
      }
    }),
  )
}

it.instance("generic metadata updates cannot restore a retired route", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    yield* ctx.prompt.cancel(ctx.sessionID)
    expect((yield* ctx.sessions.get(ctx.sessionID)).metadata?.turnRoute).toBeNull()

    yield* ctx.sessions.setMetadata({ sessionID: ctx.sessionID, metadata: { turnRoute: ctx.binding, custom: "updated" } })

    expect((yield* ctx.sessions.get(ctx.sessionID)).metadata).toMatchObject({ turnRoute: null, custom: "updated" })
  }),
)

it.instance("native fork strips the parent's active binding without retiring it on the parent", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()

    const child = yield* ctx.sessions.fork({ sessionID: ctx.sessionID })

    expect((yield* ctx.sessions.get(child.id)).metadata?.turnRoute).toBeUndefined()
    expect((yield* ctx.sessions.get(ctx.sessionID)).metadata?.turnRoute).toEqual(ctx.binding)
  }),
)

it.instance("archive and unarchive do not retry the retired bound input when a fresh prompt uses its route", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const pauses = yield* SessionPause.Service
    const { pause } = yield* ctx.prompt.pause({ sessionID: ctx.sessionID })
    yield* pauses.write(ctx.sessionID, { ...pause, error: {
      code: "no_routable_account", message: "No routable account", model: alternate,
      api_error: { name: "APIError", statusCode: 429 }, retryMessageID: ctx.binding.messageID,
    } })
    yield* ctx.sessions.setArchived({ sessionID: ctx.sessionID, time: Date.now() })
    yield* ctx.sessions.setArchived({ sessionID: ctx.sessionID })
    yield* ctx.llm.text("fresh after archive")
    const fresh = MessageID.ascending()
    yield* ctx.prompt.prompt({ sessionID: ctx.sessionID, messageID: fresh, agent: "build", model: alternate,
      unpause: true, parts: [{ type: "text", text: "new work after archive" }],
    })
    const requests = yield* ctx.llm.inputs
    expect(requests.map((request) => request.model)).toEqual([alternate.modelID])
    expect(JSON.stringify(requests[0]?.messages)).toContain("new work after archive")
    expect(JSON.stringify(requests[0]?.messages)).not.toContain("unfinished local input")
    expect((yield* ctx.sessions.messages({ sessionID: ctx.sessionID })).at(-1)?.info).toMatchObject({ parentID: fresh })
  }),
)

for (const state of ["continue", "stop", "prepared", "unfinished summary", "unfinished continuation"] as const) {
it.instance(`native fork copies only finalized historical compaction checkpoints (${state})`, () =>
  Effect.gen(function* () {
    const { sessions, sessionID, binding } = yield* setup()
    const { directory } = yield* TestInstance
    const anchorID = binding.messageID
    const tailID = MessageID.ascending()
    const markerID = MessageID.ascending()
    const summaryID = MessageID.ascending()
    const time = { created: Date.now() }
    for (const id of [tailID, markerID]) {
      yield* sessions.updateMessage({ id, sessionID, role: "user", agent: "build", model, time })
    }
    yield* sessions.updatePart({
      id: PartID.ascending(), messageID: markerID, sessionID, type: "compaction", auto: false,
      tail_start_id: tailID, continuation_message_id: anchorID,
    })
    yield* sessions.updatePart({
      id: PartID.ascending(), messageID: markerID, sessionID, type: "text", text: "checkpoint",
      ignored: true, synthetic: true,
      metadata: { turnRouteCompaction: { sessionID, anchorID, tailID, state: state.startsWith("unfinished") ? "continue" : state } },
    })
    yield* sessions.updateMessage({
      id: summaryID, sessionID, role: "assistant", parentID: markerID, agent: "compaction", mode: "compaction",
      ...model, path: { cwd: directory, root: directory }, cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: state === "unfinished summary" ? time : { ...time, completed: time.created }, summary: true, finish: "end_turn",
    })
    yield* sessions.updatePart({ id: PartID.ascending(), messageID: summaryID, sessionID, type: "text", text: "summary" })
    if (state === "continue") {
      const id = MessageID.ascending()
      yield* sessions.updateMessage({
        id, sessionID, role: "assistant", parentID: anchorID, agent: "build", mode: "build",
        ...model, path: { cwd: directory, root: directory }, cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { ...time, completed: time.created }, finish: "stop",
      })
    }

    const child = yield* sessions.fork({ sessionID })

    const rows = yield* sessions.messages({ sessionID: child.id })
    const [anchor, tail, marker] = rows.map((row) => row.info.id)
    expect(rows).toHaveLength(state === "continue" ? 5 : 4)
    expect(rows.every((row) => row.info.sessionID === child.id)).toBe(true)
    expect(rows.some((row) => [anchorID, tailID, markerID, summaryID].includes(row.info.id))).toBe(false)
    expect((yield* sessions.get(child.id)).metadata?.turnRoute).toBeUndefined()
    if (state === "unfinished summary") {
      expect(rows[2].parts.some((part) => part.type === "text" && part.metadata?.turnRouteCompaction !== undefined)).toBe(false)
    } else {
      expect(SessionTurnRoute.compaction(rows[2].parts)).toMatchObject({
        sessionID: child.id, anchorID: anchor, tailID: tail, state: state === "continue" ? "continue" : "stop", part: { messageID: marker },
      })
    }
    expect(rows[2].parts.find((part) => part.type === "compaction")).toMatchObject({
      tail_start_id: tail, continuation_message_id: anchor,
    })
    expect(rows[3].info).toMatchObject({ role: "assistant", summary: true, parentID: marker })
  }),
)
}

for (const copy of ["local control", "native fork"] as const) {
  it.instance(`engine runs the intended model after a journal copy (${copy})`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = copy === "native fork"
        ? (yield* ctx.sessions.fork({ sessionID: ctx.sessionID })).id
        : ctx.sessionID
      yield* ctx.llm.text("finished locally")

      const result = yield* ctx.prompt.loop({ sessionID })

      expect(result.info).toMatchObject({
        role: "assistant",
        modelID: copy === "local control" ? alternate.modelID : model.modelID,
      })
      expect(yield* ctx.llm.calls).toBe(1)
    }),
  )
}

it.instance("an imported route bound to a different session cannot start ordinary provider work", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const child = yield* ctx.sessions.fork({ sessionID: ctx.sessionID })
    yield* importBinding(child.id, ctx.binding)
    yield* ctx.llm.text("must not be sent")
    yield* ctx.prompt.loop({ sessionID: child.id })
    const pauses = yield* SessionPause.Service
    expect(yield* pauses.get(child.id)).toBeDefined()
    expect(yield* ctx.llm.calls).toBe(0)
  }),
)

it.instance("a same-ID route imported from another machine parks without calling any provider", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const pauses = yield* SessionPause.Service
    yield* importBinding(ctx.sessionID, { ...ctx.binding, machineID: (ctx.binding.machineID ?? "") + "-remote" })
    expect(yield* pauses.get(ctx.sessionID)).toBeUndefined()
    yield* ctx.llm.text("unexpected provider fallback")

    yield* ctx.prompt.loop({ sessionID: ctx.sessionID })

    expect((yield* pauses.get(ctx.sessionID))?.state).toBe("paused")
    expect(yield* ctx.llm.calls).toBe(0)
  }),
)
