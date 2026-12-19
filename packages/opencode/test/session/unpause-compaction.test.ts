import { expect } from "bun:test"
import path from "node:path"
import { Context, Deferred, Effect, Layer } from "effect"
import { eq } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import { WriteHold } from "@opencode-ai/core/database/write-hold"
import { EventTable } from "@opencode-ai/core/event/sql"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Plugin } from "@/plugin"
import { InstanceStore } from "@/project/instance-store"
import { LiveEvents } from "@/session/live-events"
import { SessionCompaction } from "@/session/compaction"
import { MessageV2 } from "@/session/message-v2"
import { SessionPause } from "@/session/pause"
import { SessionPrompt } from "@/session/prompt"
import { SessionRunState } from "@/session/run-state"
import { MessageID, PartID, type SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { SessionTurnRoute } from "@/session/turn-route"
import { TestInstance } from "../fixture/fixture"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"
import { reply, TestLLMServer } from "../lib/llm-server"

const AfterSummary = Context.Reference<Effect.Effect<void>>("test/AfterSummary", { defaultValue: () => Effect.void })
const gatedPlugin = LayerNode.make({
  service: Plugin.Service,
  deps: [EventV2Bridge.node, Config.node, RuntimeFlags.node, Session.node, LiveEvents.node, SessionStatus.node, Database.node],
  layer: Layer.effect(Plugin.Service, Effect.gen(function* () {
    const real = yield* Plugin.Service
    return Plugin.Service.of({
      ...real,
      trigger: (name, input, output) => name === "experimental.compaction.autocontinue"
        ? Effect.flatMap(AfterSummary, (gate) => gate.pipe(Effect.andThen(real.trigger(name, input, output))))
        : real.trigger(name, input, output),
    })
  })).pipe(Layer.provide(Plugin.node.implementation as Layer.Layer<Plugin.Service>)),
})
const it = testEffect(LayerNode.compile(LayerNode.group([
  Database.node,
  SessionPrompt.node,
  SessionCompaction.node,
  SessionPause.node,
  Session.node,
  SessionProjector.node,
  SessionStatus.node,
  SessionRunState.node,
  FSUtil.node,
  LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] }),
]), [
  [Plugin.node, gatedPlugin],
  [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true })],
]))

const model = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test-model") }
const input = (sessionID: SessionID, text: string) => ({
  sessionID, messageID: MessageID.ascending(), agent: "build", model,
  parts: [{ type: "text" as const, id: PartID.ascending(), text }],
})

const providerFixture = Effect.fnUntraced(function* () {
  const { directory } = yield* TestInstance
  const llm = yield* TestLLMServer
  const fs = yield* FSUtil.Service
  yield* fs.writeWithDirs(path.join(directory, "opencode.json"), JSON.stringify({
    enabled_providers: [model.providerID],
    provider: { test: {
      name: "Test", env: [], npm: "@ai-sdk/openai-compatible",
      options: { apiKey: "test-key", baseURL: llm.url },
      models: { "test-model": { name: "Test", tool_call: true, limit: { context: 100000, output: 10000 } } },
    } },
  }))
  return { directory, llm }
})

const start = Effect.fnUntraced(function* (
  afterSummary: Effect.Effect<void> = Effect.void,
  options?: { readonly earlier?: true; readonly queued?: true },
) {
  const { directory, llm } = yield* providerFixture()
  const sessions = yield* Session.Service
  const prompt = yield* SessionPrompt.Service
  const compaction = yield* SessionCompaction.Service
  const { id: sessionID } = yield* sessions.create({ title: "Pinned compaction fixture", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
  const earlier = options?.earlier ? 1 : 0
  if (earlier) {
    yield* llm.text("Earlier completed answer about the blue notebook")
    yield* prompt.prompt(input(sessionID, "Remember the blue notebook context"))
  }
  const marker = path.join(directory, "tool-runs.txt")
  const { pause } = yield* prompt.pause({ sessionID })
  const work = input(sessionID, "Run the tool, then finish the task")
  yield* prompt.prompt(work)
  const toolGate = yield* Deferred.make<void>()
  const summaryGate = yield* Deferred.make<void>()
  yield* llm.push(reply().tool("bash", { command: `printf x >> ${JSON.stringify(marker)}`, description: "Record one tool run" })
    .wait(Effect.runPromise(Deferred.await(toolGate))))
  yield* llm.push(reply().text("Persisted regression summary").wait(Effect.runPromise(Deferred.await(summaryGate))))
  yield* prompt.unpause({ sessionID, expectedPauseAt: pause.at, expectedPauseSource: pause.source, selection: { agent: "build", model } })
    .pipe(Effect.provideService(AfterSummary, afterSummary))
  yield* awaitWithTimeout(llm.wait(earlier + 1), "selected turn never reached the provider", "10 seconds")
  const queued = options?.queued ? yield* prompt.prompt({ ...input(sessionID, "Queued B was not summarized"), noReply: true }) : undefined
  yield* compaction.create({ sessionID, agent: "build", model, auto: false })
  yield* Deferred.succeed(toolGate, undefined)
  yield* awaitWithTimeout(llm.wait(earlier + 2), "summary never reached the provider", "10 seconds")
  return { directory, llm, sessions, prompt, sessionID, marker, summaryGate, anchor: work.messageID, queued }
})

it.instance("reload recovers a persisted bound summary without another summary or tool execution", () => Effect.gen(function* () {
  const reached = yield* Deferred.make<void>()
  const ctx = yield* start(Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never)))
  const pauses = yield* SessionPause.Service
  const store = yield* InstanceStore.Service
  const status = yield* SessionStatus.Service
  yield* Deferred.succeed(ctx.summaryGate, undefined)
  yield* awaitWithTimeout(Deferred.await(reached), "summary never reached the pre-continuation hook", "10 seconds")
  const before = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
  const summaries = before.filter(({ info }) => info.role === "assistant" && info.summary)
  expect(summaries).toHaveLength(1)
  expect(summaries[0]?.info).toMatchObject({ time: { completed: expect.any(Number) } })
  expect(summaries[0]?.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Persisted regression summary" }))
  expect(SessionTurnRoute.read(yield* ctx.sessions.get(ctx.sessionID))?.messageID).toBe(ctx.anchor)
  const { db } = yield* Database.Service
  const updates = yield* db.select({ data: EventTable.data }).from(EventTable)
    .where(eq(EventTable.aggregate_id, ctx.sessionID)).all()
  expect(updates.length).toBeGreaterThan(0)
  expect(JSON.stringify(updates)).not.toContain('"turnRoute"')
  expect(before.some(({ parts }) => parts.some((part) => part.type === "text" && part.metadata?.compaction_continue))).toBe(false)
  expect(yield* Effect.promise(() => Bun.file(ctx.marker).text())).toBe("x")

  yield* ctx.prompt.pause({ sessionID: ctx.sessionID })
  yield* awaitWithTimeout(store.reload({ directory: ctx.directory }), "reload did not stop the original runner", "10 seconds")
  expect(yield* pauses.get(ctx.sessionID)).toBeDefined()
  const persisted = (yield* ctx.sessions.messages({ sessionID: ctx.sessionID })).find(({ info }) => info.id === summaries[0]?.info.id)
  expect(persisted?.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Persisted regression summary" }))
  yield* ctx.llm.text("Finished the original turn")
  yield* ctx.prompt.unpause({ sessionID: ctx.sessionID })
  yield* awaitWithTimeout(ctx.llm.wait(3), "the interrupted bound turn never continued", "10 seconds")
  yield* pollWithTimeout(status.get(ctx.sessionID).pipe(Effect.map((state) => state.type === "idle" || undefined)), "resumed turn stayed busy")
  const after = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
  expect(after.filter(({ info }) => info.role === "assistant" && info.summary).map(({ info }) => info.id)).toEqual(summaries.map(({ info }) => info.id))
  expect(after.at(-1)?.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Finished the original turn" }))
  expect(yield* ctx.llm.calls).toBe(3)
  expect(JSON.stringify((yield* ctx.llm.inputs)[2]?.messages)).toContain("Persisted regression summary")
  expect(yield* Effect.promise(() => Bun.file(ctx.marker).text())).toBe("x")
  expect(yield* pauses.get(ctx.sessionID)).toBeUndefined()
}), { git: true }, 30_000)

it.instance("bound compaction preserves a multi-page queue without a queue-sized writer transaction", () => Effect.gen(function* () {
  const ctx = yield* start()
  const queue = Array.from({ length: 144 }, (_, index) => {
    const prompt = input(ctx.sessionID, `queued prompt ${index}`)
    return { ...prompt, parts: [...prompt.parts, { type: "text" as const, id: PartID.ascending(), text: `queued detail ${index}` }] }
  })
  for (const queued of queue) {
    const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
    yield* ctx.prompt.prompt(queued, admitted).pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(admitted), `queue admission stalled at ${queued.messageID}`, "10 seconds")
  }
  const ids = new Set(queue.map((queued) => queued.messageID))
  const queuedRows = ctx.sessions.messages({ sessionID: ctx.sessionID }).pipe(
    Effect.map((rows) => rows.filter(({ info }) => ids.has(info.id))),
  )
  const before = yield* queuedRows
  expect(before.map(({ info, parts }) => ({ id: info.id, parts: parts.map((part) => part.type === "text" && [part.id, part.text]) })))
    .toEqual(queue.map((queued) => ({ id: queued.messageID, parts: queued.parts.map((part) => [part.id, part.text]) })))

  const continuationGate = yield* Deferred.make<void>()
  yield* ctx.llm.push(reply().text("Finished the original turn").wait(Effect.runPromise(Deferred.await(continuationGate))))
  const holds: WriteHold.Released[] = []
  const stop = WriteHold.observe((hold) => holds.push(hold))
  yield* Effect.gen(function* () {
    yield* Deferred.succeed(ctx.summaryGate, undefined)
    yield* awaitWithTimeout(ctx.llm.wait(3), "continuation never reached the provider", "10 seconds")
  }).pipe(Effect.ensuring(Effect.sync(stop)))
  const [after, calls] = yield* Effect.all([queuedRows, ctx.llm.inputs]).pipe(
    Effect.ensuring(ctx.prompt.cancel(ctx.sessionID).pipe(Effect.ensuring(Deferred.succeed(continuationGate, undefined)))),
  )
  expect(JSON.stringify(calls[2]?.messages)).not.toContain("queued prompt")
  expect(holds.length).toBeGreaterThan(0)
  expect(Math.max(...holds.map((hold) => hold.statements))).toBeLessThanOrEqual(80)
  expect(after).toEqual(before)
}), { git: true }, 30_000)

for (const action of ["exact abort", "archive"] as const) {
it.instance(`${action} after a persisted summary preserves unrelated context after reload`, () => Effect.gen(function* () {
  const previous = process.env.VIBETERM_MACHINE_ID
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
    else process.env.VIBETERM_MACHINE_ID = previous
  }))
  const machineId = "unpause-exact-abort-fixture"
  process.env.VIBETERM_MACHINE_ID = machineId
  const reached = yield* Deferred.make<void>()
  const ctx = yield* start(Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never)), { earlier: true })
  const runners = yield* SessionRunState.Service
  yield* Deferred.succeed(ctx.summaryGate, undefined)
  yield* awaitWithTimeout(Deferred.await(reached), "summary was not persisted before exact abort", "10 seconds")
  if (action === "archive") {
    yield* ctx.sessions.setArchived({ sessionID: ctx.sessionID, time: Date.now() })
  } else {
    const target = yield* runners.exactTarget(ctx.sessionID)
    if (!target) throw new Error("the summarizing runner lost its exact target")
    expect(yield* runners.exactAbort(ctx.sessionID, target, {
      machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs: Date.now() + 5000,
    })).toEqual({ kind: "accepted" })
  }
  yield* pollWithTimeout(ctx.sessions.get(ctx.sessionID).pipe(Effect.map((session) =>
    session.metadata?.turnRoute === null ? true : undefined)), "exact abort failed to retire the selected route")
  const retired = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
  expect(retired.flatMap((msg) => SessionTurnRoute.compaction(msg.parts)?.state ?? [])).toEqual(["stop"])
  const store = yield* InstanceStore.Service
  yield* store.reload({ directory: ctx.directory })
  if (action === "archive") yield* ctx.sessions.setArchived({ sessionID: ctx.sessionID })
  yield* ctx.llm.text("Fresh input answered")
  const fresh = input(ctx.sessionID, "Fresh input only")
  yield* awaitWithTimeout(ctx.prompt.prompt(fresh), "fresh input did not finish after exact abort", "10 seconds")
  const history = yield* ctx.sessions.messages({ sessionID: ctx.sessionID })
  expect(history.findLast(({ info }) => info.role === "assistant")?.info).toMatchObject({ parentID: fresh.messageID })
  expect(yield* ctx.llm.calls).toBe(4)
  const wire = JSON.stringify((yield* ctx.llm.inputs)[3]?.messages)
  expect(wire).toContain("Fresh input only")
  expect(wire).toContain("Remember the blue notebook context")
  expect(wire).toContain("Earlier completed answer about the blue notebook")
  expect(wire).not.toContain("Run the tool, then finish the task")
  expect(wire).not.toContain("Persisted regression summary")
  expect(yield* Effect.promise(() => Bun.file(ctx.marker).text())).toBe("x")
}), { git: true }, 30_000)
}

it.instance("native fork keeps queued B behind a completed summary without copying resume authority", () => Effect.gen(function* () {
  const reached = yield* Deferred.make<void>()
  const ctx = yield* start(Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never)), { queued: true })
  yield* Deferred.succeed(ctx.summaryGate, undefined)
  yield* awaitWithTimeout(Deferred.await(reached), "source summary was not persisted", "10 seconds")
  const child = yield* ctx.sessions.fork({ sessionID: ctx.sessionID, history: "context" })
  expect((yield* ctx.sessions.get(child.id)).metadata?.turnRoute).toBeUndefined()
  const history = yield* ctx.sessions.messages({ sessionID: child.id })
  expect(history.flatMap((msg) => SessionTurnRoute.compaction(msg.parts)?.state ?? [])).not.toContain("prepared")
  const queued = history.find(({ parts }) => parts.some((part) => part.type === "text" && part.text === "Queued B was not summarized"))
  expect(queued?.info.id).toBeDefined()
  yield* ctx.llm.text("answered only B")
  const result = yield* ctx.prompt.loop({ sessionID: child.id })
  expect(result.info).toMatchObject({ role: "assistant", parentID: queued?.info.id })
  const requests = yield* ctx.llm.inputs
  expect(requests).toHaveLength(3)
  const wire = JSON.stringify(requests[2]?.messages)
  expect(wire).toContain("Persisted regression summary")
  expect(wire).toContain("Queued B was not summarized")
  expect(wire).not.toContain("Run the tool, then finish the task")
  expect(yield* Effect.promise(() => Bun.file(ctx.marker).text())).toBe("x")
  yield* ctx.prompt.cancel(ctx.sessionID)
}), { git: true }, 30_000)

it.instance("recovery refuses another checkpoint even when it names the same input", () => Effect.gen(function* () {
  const reached = yield* Deferred.make<void>()
  const ctx = yield* start(Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never)))
  yield* Deferred.succeed(ctx.summaryGate, undefined)
  yield* awaitWithTimeout(Deferred.await(reached), "source summary was not persisted", "10 seconds")
  yield* ctx.prompt.pause({ sessionID: ctx.sessionID })
  const store = yield* InstanceStore.Service
  yield* store.reload({ directory: ctx.directory })
  const binding = SessionTurnRoute.read(yield* ctx.sessions.get(ctx.sessionID))
  if (!binding?.checkpointID) throw new Error("expected a persisted binding with an exact checkpoint")
  expect(yield* ctx.sessions.setTurnRoute(ctx.sessionID, binding, { ...binding, checkpointID: MessageID.ascending() })).toBe(true)
  const pauses = yield* SessionPause.Service
  const pause = yield* pauses.get(ctx.sessionID)
  yield* ctx.llm.text("wrong checkpoint must not resume")
  const result = yield* ctx.prompt.unpause({ sessionID: ctx.sessionID }).pipe(Effect.result)
  expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "PauseChangedError" } })
  expect(yield* pauses.get(ctx.sessionID)).toEqual(pause)
  expect(yield* ctx.llm.calls).toBe(2)
  expect(yield* Effect.promise(() => Bun.file(ctx.marker).text())).toBe("x")
}), { git: true }, 30_000)

it.instance("a retained tail cannot restore raw text already summarized by an earlier bound checkpoint", () => Effect.gen(function* () {
  const { llm } = yield* providerFixture()
  const sessions = yield* Session.Service
  const prompt = yield* SessionPrompt.Service
  const { id: sessionID } = yield* sessions.create({ title: "Repeated compaction" })
  const user = (text: string, created: number) => Effect.gen(function* () {
    const id = MessageID.ascending()
    yield* sessions.createMessage({ role: "user", sessionID, id, time: { created }, agent: "build", model })
    yield* sessions.updatePart({ id: PartID.ascending(), sessionID, messageID: id, type: "text", text })
    return id
  })
  const summarize = (anchorID: MessageID, created: number, tailID?: MessageID, state: "continue" | "stop" = "continue") => Effect.gen(function* () {
    const marker = MessageID.ascending()
    yield* sessions.createMessage({ role: "user", sessionID, id: marker, time: { created }, agent: "build", model })
    yield* sessions.updatePart({ type: "compaction", sessionID, id: PartID.ascending(), messageID: marker, auto: true })
    yield* sessions.updatePart({ type: "text", text: "", ignored: true, synthetic: true, sessionID,
      id: PartID.ascending(), messageID: marker,
      metadata: { turnRouteCompaction: { sessionID, anchorID, ...(tailID && { tailID }), state } },
    })
    const summary = MessageID.ascending()
    yield* sessions.createMessage({ role: "assistant", sessionID, id: summary, parentID: marker, summary: true,
      time: { created: created + 1, completed: created + 2 }, agent: "compaction", mode: "compaction", ...model,
      path: { cwd: "/", root: "/" }, finish: "stop", cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    yield* sessions.updatePart({ type: "text", id: PartID.ascending(), sessionID, messageID: summary, text: `summary-${created}` })
  })
  const first = yield* user("raw first anchor must stay compacted", 1)
  const waiting = yield* user("queued B before A's tool result", 2)
  const tool = MessageID.ascending()
  yield* sessions.createMessage({ role: "assistant", sessionID, id: tool, parentID: first,
    time: { created: 3, completed: 4 }, agent: "build", mode: "build", ...model,
    path: { cwd: "/", root: "/" }, finish: "tool-calls", cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  yield* sessions.updatePart({ type: "tool", id: PartID.ascending(), sessionID, messageID: tool,
    callID: "summarized-call", tool: "bash", state: {
      status: "completed", input: { command: "fixture" }, output: "raw tool result already summarized",
      title: "fixture", metadata: {}, time: { start: 3, end: 4 },
    },
  })
  yield* summarize(first, 5, undefined, "stop")
  const second = yield* user("raw second anchor must stay compacted", 8)
  const queued = yield* user("queued after the second anchor", 9)
  yield* summarize(second, 10, waiting)

  const messages = yield* MessageV2.filterCompactedEffect(sessionID)
  const text = messages.flatMap(({ parts }) => parts.flatMap((part) => part.type === "text" && !part.ignored ? [part.text] : []))
  expect(text).toContain("summary-10")
  expect(messages.flatMap(({ parts }) => parts)).not.toContainEqual(expect.objectContaining({ callID: "summarized-call" }))
  expect(text).not.toContain("raw first anchor must stay compacted")
  expect(text).not.toContain("raw second anchor must stay compacted")
  expect(text).toContain("queued B before A's tool result")
  expect(messages.find(({ info }) => info.id === queued)?.parts).toContainEqual(expect.objectContaining({ text: "queued after the second anchor" }))

  yield* llm.text("final reply after two compactions")
  const fresh = input(sessionID, "fresh request after both compactions")
  const result = yield* prompt.prompt(fresh)
  expect(result.info).toMatchObject({ role: "assistant", parentID: fresh.messageID })
  const requests = yield* llm.inputs
  expect(requests.map((request) => request.model)).toEqual([model.modelID])
  const wire = JSON.stringify(requests[0]?.messages)
  expect(wire).toContain("fresh request after both compactions")
  expect(wire).not.toContain("raw tool result already summarized")
  expect(wire).not.toContain("raw first anchor must stay compacted")
}), { git: true })
