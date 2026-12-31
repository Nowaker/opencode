import type { StepFailure, StepFailureDecision, StepRetry } from "@opencode-ai/plugin"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { Database as Sqlite } from "bun:sqlite"
import { beforeEach, expect } from "bun:test"
import { Deferred, Effect, Fiber, Layer } from "effect"
import { hostname } from "os"
import path from "path"
import { GlobalBus, type GlobalEvent } from "@/bus/global"
import { Config } from "@/config/config"
import { EventV2Bridge } from "@/event-v2-bridge"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { BackgroundJob } from "@/background/job"
import { BackgroundTask } from "@/session/background-task"
import { Session } from "@/session/session"
import { ShellAdoption } from "@/tool/shell/adoption"
import { LiveEvents } from "../../src/session/live-events"
import { Plugin } from "../../src/plugin"
import { SessionPause } from "../../src/session/pause"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionRevert } from "../../src/session/revert"
import { MessageID, SessionID } from "../../src/session/schema"
import { SessionRunState } from "../../src/session/run-state"
import { SessionStatus } from "../../src/session/status"
import { SessionSummary } from "../../src/session/summary"
import { TestInstance, tmpdirScoped } from "../fixture/fixture"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"
import { httpError, reply, TestLLMServer } from "../lib/llm-server"

// The plugin under test: `decide` answers for it, once `ready` lets it, and `asked` keeps what opencode told it.
const plugin: {
  decide: (failure: StepFailure) => StepFailureDecision | undefined
  ready: Effect.Effect<void>
  after: Effect.Effect<void>
  /** Runs before every message opencode stores, its own notices too. */
  message: Effect.Effect<void>
  asked: StepFailure[]
  /** Answers before a wait's time ends it. */
  retry: (input: StepRetry, output: { postpone?: string }) => void
} = {
  retry: () => {},
  decide: () => undefined,
  message: Effect.void,
  ready: Effect.void,
  after: Effect.void,
  asked: [],
}
// `ready` runs between a run being asked for and its runner being there, `over` once that run has ended.
const runner: { ready: Effect.Effect<void>; over: Effect.Effect<void> } = { ready: Effect.void, over: Effect.void }
beforeEach(() => {
  runner.ready = Effect.void
  runner.over = Effect.void
  release.ready = Effect.void
  history.look = Effect.void
  release.look = Effect.void
  release.looked = Effect.void
  guarded.tries = 0
  plugin.decide = () => undefined
  plugin.ready = Effect.void
  plugin.after = Effect.void
  plugin.message = Effect.void
  plugin.asked = []
  plugin.retry = () => {}
})
const decidingPlugin = LayerNode.make({
  service: Plugin.Service,
  layer: Layer.effect(
    Plugin.Service,
    Effect.gen(function* () {
      const real = yield* Plugin.Service
      return Plugin.Service.of({
        ...real,
        trigger: (name, input, output) =>
          name === "experimental.session.step.retry" ? Effect.sync(() => {
            plugin.retry(input as StepRetry, output as { postpone?: string })
            return output
          }) : name !== "experimental.session.step.failed"
            ? Effect.suspend(() => (name === "chat.message" ? plugin.message : Effect.void)).pipe(Effect.andThen(real.trigger(name, input, output)))
            : Effect.gen(function* () {
                const failure = input as StepFailure
                plugin.asked.push(failure)
                yield* plugin.ready
                const decision = plugin.decide(failure)
                Object.assign(output as object, decision && { decision })
                yield* plugin.after
                return output
              }),
      })
    }),
  ).pipe(Layer.provide(Plugin.node.implementation as Layer.Layer<Plugin.Service>)),
  deps: [EventV2Bridge.node, Config.node, RuntimeFlags.node, Session.node, LiveEvents.node, SessionStatus.node, Database.node],
})

// `ready` runs between the end of a session's pause and the release of whoever waits in it, `look` once, as a pause is
// read next: set as a run is asked for, that is the run's own first look, before it has a step.
// `looked` runs once right after that read.
const release: { ready: Effect.Effect<void>; look: Effect.Effect<void>; looked: Effect.Effect<void> } =
  { ready: Effect.void, look: Effect.void, looked: Effect.void }
// Unpauses that may only end the very pause they name, as a wait's own timer does.
const guarded: { tries: number } = { tries: 0 }
const gatedPause = LayerNode.make({
  service: SessionPause.Service,
  layer: Layer.effect(SessionPause.Service, Effect.map(SessionPause.Service, (real) => SessionPause.Service.of({
    ...real,
    get: (sessionID) => Effect.suspend(() => {
      const { look } = release
      release.look = Effect.void
      return look
    }).pipe(Effect.andThen(real.get(sessionID)), Effect.tap(() => Effect.suspend(() => {
      const { looked } = release
      release.looked = Effect.void
      return looked
    }))),
    mutate: (input, f) => Effect.suspend(() => {
      if (input.expectedPauseAt !== undefined) guarded.tries++
      return real.mutate(input, f)
    }),
    inherited: (...args) => Effect.suspend(() => release.ready).pipe(Effect.andThen(real.inherited(...args))),
  }))).pipe(Layer.provide(SessionPause.node.implementation as Layer.Layer<SessionPause.Service>)),
  deps: [Session.node, SessionStatus.node, LiveEvents.node, EventV2Bridge.node, Database.node],
})

const gatedRunState = LayerNode.make({
  service: SessionRunState.Service,
  layer: Layer.effect(SessionRunState.Service, Effect.map(SessionRunState.Service, (real) => SessionRunState.Service.of({
    ...real,
    ensureRunning: (...args) => Effect.suspend(() => runner.ready).pipe(
      Effect.andThen(real.ensureRunning(...args)), Effect.ensuring(Effect.suspend(() => runner.over))),
  }))).pipe(Layer.provide(SessionRunState.node.implementation as Layer.Layer<SessionRunState.Service>)),
  deps: [BackgroundJob.node, ShellAdoption.node, SessionStatus.node, Session.node, Database.node],
})

// `look` runs once, before the history is next searched for a message.
const history: { look: Effect.Effect<void> } = { look: Effect.void }
const gatedSession = LayerNode.make({
  service: Session.Service,
  layer: Layer.effect(Session.Service, Effect.map(Session.Service, (real) => Session.Service.of({
    ...real,
    findMessage: (...args) => Effect.suspend(() => {
      const { look } = history
      history.look = Effect.void
      return look
    }).pipe(Effect.andThen(real.findMessage(...args))),
  }))).pipe(Layer.provide(Session.node.implementation as Layer.Layer<Session.Service>)),
  deps: [BackgroundJob.node, RuntimeFlags.node, Database.node, EventV2Bridge.node, LiveEvents.node],
})

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const root = LayerNode.group([
  SessionPrompt.node,
  SessionRevert.node,
  SessionPause.node,
  Session.node,
  SessionProjector.node,
  SessionStatus.node,
  Database.node,
  FSUtil.node,
  LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] }),
])
const replacements = [
  [SessionSummary.node, summary],
  [Plugin.node, decidingPlugin],
  [SessionRunState.node, gatedRunState],
  [SessionPause.node, gatedPause],
  [Session.node, gatedSession],
  [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true, experimentalBackgroundSubagents: true })],
] as const
const it = testEffect(LayerNode.compile(root, replacements))
const fileBacked = testEffect(LayerNode.compile(root, [
  ...replacements,
  [Database.node, Layer.unwrap(tmpdirScoped().pipe(Effect.map((dir) => Database.layerFromPath(path.join(dir, "held.sqlite")))))
    .pipe(Layer.provide(LayerNode.compile(CrossSpawnSpawner.node)), Layer.orDie)],
]))

const ref = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test-model") }
const other = { ...ref, modelID: ModelV2.ID.make("other-model") }
const HOUR = 3_600_000
const REASON = "The connection to the provider failed."

const setup = Effect.fn("test.setup")(function* () {
  const { directory } = yield* TestInstance
  const llm = yield* TestLLMServer
  const fs = yield* FSUtil.Service
  const model = (id: string) => ({
    id, name: id, attachment: false, reasoning: false, temperature: false, tool_call: true, release_date: "2025-01-01",
    limit: { context: 100_000, output: 10_000 }, cost: { input: 0, output: 0 }, options: {}, variants: { high: {} },
  })
  yield* fs.writeWithDirs(path.join(directory, "opencode.json"), JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    provider: {
      test: {
        name: "Test", id: "test", env: [], npm: "@ai-sdk/openai-compatible",
        models: { "test-model": model("test-model"), "other-model": model("other-model") },
        options: { apiKey: "test-key", baseURL: llm.url },
      },
    },
  }))
  const sessions = yield* Session.Service
  const chat = yield* sessions.create({ title: "Failing", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
  return { directory, llm, sessions, sessionID: chat.id, prompt: yield* SessionPrompt.Service, pauses: yield* SessionPause.Service }
})
type Context = Effect.Success<ReturnType<typeof setup>>

const ask = (sessionID: SessionID, value = "do the work", extra?: Partial<SessionPrompt.PromptInput>) => ({
  sessionID, messageID: MessageID.ascending(), agent: "build", model: ref,
  parts: [{ type: "text" as const, text: value }], ...extra,
})
// Nothing opencode tries again by itself.
const broken = () => httpError(400, { error: { message: "the upstream is gone" } })

const steps = (llm: Context["llm"]) => llm.inputs.pipe(Effect.map((inputs) =>
  inputs.filter((input) => !JSON.stringify(input).includes("Generate a title for this conversation"))))
const answered = (llm: Context["llm"], count: number) => pollWithTimeout(
  steps(llm).pipe(Effect.map((inputs) => inputs.length >= count || undefined)), `the model was not called ${count} times`, "10 seconds")
const idle = (sessionID: SessionID) => pollWithTimeout(
  SessionStatus.Service.use((status) => status.get(sessionID)).pipe(Effect.map((status) => status.type === "idle" || undefined)),
  `session ${sessionID} never became idle`, "10 seconds")
const waits = (ctx: Context, sessionID = ctx.sessionID) => pollWithTimeout(
  ctx.pauses.get(sessionID).pipe(Effect.map((pause) => (pause?.stoppedAt !== undefined ? pause : undefined))),
  "the session never waited", "10 seconds")
const replies = (messages: SessionV1.WithParts[]) => messages.flatMap(({ info, parts }) =>
  info.role === "assistant" ? [{ info, text: parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("") }] : [])
const lines = (messages: SessionV1.WithParts[]) => messages.flatMap(({ parts }) =>
  parts.flatMap((part) => (part.type === "text" && part.ignored ? [part.text] : [])))

const errorsOf = Effect.fnUntraced(function* () {
  const errors: unknown[] = []
  const on = (event: GlobalEvent) => { if (event.payload.type === "session.error") errors.push(event.payload.properties) }
  GlobalBus.on("event", on)
  yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", on)))
  return errors
})

it.instance("a failed step without a decision ends its turn with the error, as before", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const errors = yield* errorsOf()
    yield* ctx.llm.push(broken())
    const input = ask(ctx.sessionID)
    yield* ctx.prompt.prompt(input)
    expect(plugin.asked).toMatchObject([{
      version: 1, sessionID: ctx.sessionID, messageID: input.messageID, toolCalled: false,
      route: { agent: "build", ...ref, variant: null }, error: { name: "APIError" },
    }])
    expect(plugin.asked[0]).not.toHaveProperty("lastStepAt")
    expect(yield* ctx.pauses.get(ctx.sessionID)).toBeUndefined()
    expect(replies(yield* ctx.sessions.messages({ sessionID: ctx.sessionID }))[0]?.info.error?.name).toBe("APIError")
    expect(errors).toHaveLength(1)
  }), { git: true }, 30_000)

for (const [name, decide] of [
  ["throws", () => { throw new Error("the plugin broke") }],
  ["answers nonsense", () => ({ kind: "wait", reason: "" }) as const],
  ["names a model opencode does not have", () => ({ kind: "reroute", model: { providerID: "test", modelID: "gone" }, reason: "moved" }) as const],
  ["names an effort the model does not have", () => ({ kind: "reroute", model: { ...other, variant: "huge" }, reason: "moved" }) as const],
  ["names the model that failed", () => ({ kind: "reroute", model: ref, reason: "moved" }) as const],
] as const) {
  it.instance(`a plugin that ${name} leaves the turn to end with its error`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      plugin.decide = decide
      yield* ctx.llm.push(broken())
      yield* ctx.prompt.prompt(ask(ctx.sessionID))
      expect(yield* ctx.pauses.get(ctx.sessionID)).toBeUndefined()
      expect(replies(yield* ctx.sessions.messages({ sessionID: ctx.sessionID }))[0]?.info.error?.name).toBe("APIError")
      expect(yield* steps(ctx.llm)).toHaveLength(1)
    }), { git: true }, 30_000)
}

it.instance("a decision of a plugin that breaks afterwards does not count", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
    plugin.after = Effect.die(new Error("the plugin broke"))
    yield* ctx.llm.push(broken())
    yield* ctx.prompt.prompt(ask(ctx.sessionID))
    expect(yield* ctx.pauses.get(ctx.sessionID)).toBeUndefined()
    expect(replies(yield* ctx.sessions.messages({ sessionID: ctx.sessionID }))[0]?.info.error?.name).toBe("APIError")
  }), { git: true }, 30_000)

it.instance("a plugin that changes what it was told changes neither the error nor the route", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    plugin.decide = (failure) => {
      Object.assign(failure.error.data as object, { message: "changed", statusCode: 200 })
      Object.assign(failure.route, { modelID: "changed" })
      return undefined
    }
    yield* ctx.llm.push(broken())
    yield* ctx.prompt.prompt(ask(ctx.sessionID))
    expect(plugin.asked).toMatchObject([{ route: { modelID: "changed" }, error: { data: { message: "changed" } } }])
    expect(replies(yield* ctx.sessions.messages({ sessionID: ctx.sessionID }))).toMatchObject([
      { info: { modelID: ref.modelID, error: { name: "APIError", data: { statusCode: 400 } } } },
    ])
  }), { git: true }, 30_000)

it.instance("a wait drops the step without telling anybody of an error, and tries the same request at its time", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const errors = yield* errorsOf()
    const { sessionID } = ctx
    const tries: number[] = []
    plugin.decide = () => ({ kind: "wait", until: Date.now() + 40, reason: `${REASON} Try ${tries.push(Date.now())}.` })
    yield* ctx.llm.push(broken(), broken(), reply().text("done").stop())
    yield* ctx.prompt.prompt(ask(sessionID))
    yield* answered(ctx.llm, 3)
    yield* pollWithTimeout(ctx.sessions.messages({ sessionID }).pipe(Effect.map((all) => replies(all).some(({ text }) => text === "done") || undefined)),
      "the third try was not answered", "10 seconds")
    yield* idle(sessionID)

    expect(errors).toEqual([])
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    const inputs = yield* steps(ctx.llm)
    expect(inputs[1]?.messages).toEqual(inputs[0]?.messages)
    expect(inputs[2]?.messages).toEqual(inputs[0]?.messages)
    const messages = yield* ctx.sessions.messages({ sessionID })
    expect(replies(messages)).toMatchObject([{ text: "done", info: { finish: "stop" } }])
    // One line for both failures, and none for the wait's end.
    expect(lines(messages)).toEqual([`${REASON} Try 2. /unpause tries it now.`])
  }), { git: true }, 30_000)

it.instance("a waiting session shows why and until when, and a person's unpause tries at once", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const until = Date.now() + HOUR
    plugin.decide = () => ({ kind: "wait", until, reason: REASON })
    yield* ctx.llm.push(broken(), reply().text("done").stop())
    const input = ask(ctx.sessionID)
    yield* ctx.prompt.prompt(input)
    const pause = yield* ctx.pauses.get(ctx.sessionID)
    expect(pause).toMatchObject({
      state: "paused", resumeAt: until, reason: REASON, source: { kind: "api", client: "step_failed" },
      error: { code: "step_failed", message: REASON, retryMessageID: input.messageID, api_error: { name: "APIError", statusCode: 400 } },
    })
    expect(pause?.error).not.toHaveProperty("model")
    expect((yield* SessionStatus.Service.use((status) => status.get(ctx.sessionID))).paused?.resumeAt).toBe(until)

    yield* ctx.prompt.unpause({ sessionID: ctx.sessionID, source: { kind: "tui" } })
    yield* answered(ctx.llm, 2)
    yield* idle(ctx.sessionID)
    expect(replies(yield* ctx.sessions.messages({ sessionID: ctx.sessionID }))).toMatchObject([{ text: "done" }])
  }), { git: true }, 30_000)

it.instance("a step that called a tool is kept: the tool never runs again, and the turn goes on from its result", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID } = ctx
    plugin.decide = () => ({ kind: "wait", until: Date.now() + 40, reason: REASON })
    const gate = yield* Deferred.make<void>()
    const step = reply().tool("bash", { command: "echo ran >> marker; printf 'ran once'", description: "run" }).item()
    if (step.type !== "sse") throw new Error("expected a streamed step")
    yield* ctx.llm.push(
      { ...step, head: [...step.head, ...step.tail.slice(0, 2)], wait: Effect.runPromise(Deferred.await(gate)), tail: [{ error: { message: "the upstream is gone" } }] },
      reply().text("done").stop(),
    )
    const turn = yield* ctx.prompt.prompt(ask(sessionID)).pipe(Effect.forkChild)
    yield* pollWithTimeout(ctx.sessions.messages({ sessionID }).pipe(Effect.map((all) => all.flatMap(({ parts }) => parts)
      .some((part) => part.type === "tool" && part.state.status === "completed") || undefined)), "the tool never completed", "10 seconds")
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.join(turn)
    yield* answered(ctx.llm, 2)
    yield* idle(sessionID)

    expect(plugin.asked).toMatchObject([{ toolCalled: true }])
    expect(yield* Effect.promise(() => Bun.file(path.join(ctx.directory, "marker")).text())).toBe("ran\n")
    expect(JSON.stringify((yield* steps(ctx.llm))[1]?.messages)).toContain("ran once")
    expect(replies(yield* ctx.sessions.messages({ sessionID })).map(({ info }) => [info.finish, info.error?.name])).toEqual([
      ["tool-calls", undefined], ["stop", undefined],
    ])
  }), { git: true }, 30_000)

it.instance("a step tried again after a wait is sent once a try, without opencode's own quick retries", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID } = ctx
    plugin.decide = () => plugin.asked.length === 1 ? { kind: "wait", until: Date.now() + 40, reason: REASON } : undefined
    // By itself opencode repeats a 502 five times.
    yield* ctx.llm.push(broken(), httpError(502, { error: { message: "Bad Gateway" } }))
    yield* ctx.prompt.prompt(ask(sessionID))
    yield* pollWithTimeout(ctx.sessions.messages({ sessionID }).pipe(Effect.map((all) => replies(all).some(({ info }) => info.error) || undefined)),
      "the second try did not end the turn", "10 seconds")
    expect(yield* steps(ctx.llm)).toHaveLength(2)
    expect(plugin.asked).toHaveLength(2)
  }), { git: true }, 30_000)

fileBacked.instance("while another process holds the database, the failed step is kept in memory and waits once it is free", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID } = ctx
    const { db } = yield* Database.Service
    const file = (yield* db.all<{ file: string }>("PRAGMA database_list").pipe(Effect.orDie))[0]!.file
    // opencode then waits in Effect and does not block the thread that also holds the other connection.
    yield* db.run("PRAGMA busy_timeout = 0").pipe(Effect.orDie)
    const holder = new Sqlite(file)
    yield* Effect.addFinalizer(() => Effect.sync(() => holder.close()))
    const blocked = yield* Deferred.make<void>()
    yield* Effect.acquireRelease(
      Effect.sync(() => DatabaseTransaction.observeWait(() => {
        Deferred.doneUnsafe(blocked, Effect.void)
        return () => {}
      })),
      (stop) => Effect.sync(stop),
    )
    plugin.decide = () => {
      holder.run("BEGIN IMMEDIATE")
      return { kind: "wait", until: Date.now() + HOUR, reason: REASON }
    }
    yield* ctx.llm.push(broken(), reply().text("done").stop())
    const turn = yield* ctx.prompt.prompt(ask(sessionID)).pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(blocked), "the failed step never waited for the database", "10 seconds")
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    holder.run("ROLLBACK")
    yield* Fiber.join(turn)
    expect(yield* ctx.pauses.get(sessionID)).toMatchObject({ reason: REASON })

    yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
    yield* answered(ctx.llm, 2)
    yield* idle(sessionID)
    expect(replies(yield* ctx.sessions.messages({ sessionID }))).toMatchObject([{ text: "done" }])
  }), { git: true }, 30_000)

it.instance("no program pushes a waiting session: its prompt is held, whatever model it names", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
    yield* ctx.llm.push(broken())
    yield* ctx.prompt.prompt(ask(ctx.sessionID))
    const pushed = [ask(ctx.sessionID, "continue"), ask(ctx.sessionID, "continue elsewhere", { model: other })]
    for (const input of pushed) yield* ctx.prompt.prompt(input)
    yield* ctx.prompt.loop({ sessionID: ctx.sessionID })
    expect((yield* ctx.pauses.get(ctx.sessionID))?.held?.map(({ messageID }) => messageID)).toEqual(pushed.map(({ messageID }) => messageID))
    expect(yield* steps(ctx.llm)).toHaveLength(1)
  }), { git: true }, 30_000)

it.instance("a Stop ends the wait and its turn, and the next prompt is answered alone", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID } = ctx
    plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
    yield* ctx.llm.push(broken(), reply().text("the next answer").stop())
    const stopped = ask(sessionID)
    yield* ctx.prompt.prompt(stopped)
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    const messages = yield* ctx.sessions.messages({ sessionID })
    expect(replies(messages)).toMatchObject([{ info: { parentID: stopped.messageID, ended: "cancel", error: { name: "MessageAbortedError" } } }])
    expect(lines(messages)).toEqual(["Stopped. The failed step is not tried again."])

    const next = ask(sessionID, "something else")
    yield* ctx.prompt.prompt(next)
    expect(yield* steps(ctx.llm)).toHaveLength(2)
    expect(replies(yield* ctx.sessions.messages({ sessionID })).at(-1)).toMatchObject({ text: "the next answer", info: { parentID: next.messageID } })
  }), { git: true }, 30_000)

// What a Stop leaves of a wait in which these prompts came in: a pause that holds them, and nothing that tries the step again.
const holdsOnly = (pause: SessionPause.Info | undefined, prompts: { messageID: MessageID }[]) => {
  expect(pause?.held?.map(({ messageID }) => messageID)).toEqual(prompts.map(({ messageID }) => messageID))
  expect(Object.keys(pause ?? {}).toSorted()).toEqual(["at", "held", "mode", "reason", "source", "state"])
  expect(pause).toMatchObject({ state: "paused", source: { kind: "tui" } })
}

for (const waiting of ["session", "subagent"] as const)
  it.instance(`a Stop that ends the wait of a ${waiting} keeps the prompts held in it, and an unpause answers them`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const sessionID = waiting === "session" ? ctx.sessionID : yield* child(ctx)
      plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
      yield* ctx.llm.push(broken(), reply().text("the held answer").stop())
      const stopped = ask(sessionID)
      const turn = yield* ctx.prompt.prompt(stopped).pipe(Effect.forkChild)
      yield* waits(ctx, sessionID)
      const held = ask(sessionID, "from another agent")
      yield* ctx.prompt.prompt(held)

      yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
      yield* awaitWithTimeout(Fiber.await(turn), "the stopped turn never ended", "10 seconds")
      holdsOnly(yield* ctx.pauses.get(sessionID), [held])
      expect(yield* steps(ctx.llm)).toHaveLength(1)

      yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
      yield* answered(ctx.llm, 2)
      yield* idle(sessionID)
      expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
      const messages = replies(yield* ctx.sessions.messages({ sessionID }))
      expect(messages).toHaveLength(2)
      expect(messages.find(({ info }) => info.parentID === stopped.messageID)).toMatchObject({ info: { ended: "cancel", error: { name: "MessageAbortedError" } } })
      expect(messages.find(({ info }) => info.parentID === held.messageID)).toMatchObject({ text: "the held answer" })
      expect(yield* steps(ctx.llm)).toHaveLength(2)
    }), { git: true }, 30_000)

for (const [when, by, gate] of [
  ["a wait's time came, before its run is there", "time", "run"],
  ["an unpause ended a wait, before its run is there", "unpause", "run"],
  ["an unpause ended a wait, before a run is asked for", "unpause", "release"],
  ["another prompt ended a wait, before a run is asked for", "prompt", "release"],
  ["another prompt ended a wait, before its run has a step", "prompt", "step"],
] as const) {
  it.instance(`a Stop just after ${when}, still ends the turn`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const { sessionID } = ctx
      const [asked, ready] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()]
      const hold = () => {
        const held = Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(ready)))
        if (gate === "run") runner.ready = held
        else if (gate === "step") runner.ready = Effect.sync(() => { release.look = held })
        else release.ready = held
      }
      plugin.decide = () => {
        // Long enough for the run to stop first: one still going when the time comes just goes on.
        if (by === "time") hold()
        return { kind: "wait", until: Date.now() + (by === "time" ? 2_000 : HOUR), reason: REASON }
      }
      yield* ctx.llm.push(broken(), reply().text("the next answer").stop())
      const stopped = ask(sessionID)
      yield* ctx.prompt.prompt(stopped)
      if (by !== "time") hold()
      const lifting = yield* (by === "time" ? Effect.void : by === "unpause" ? Effect.asVoid(ctx.prompt.unpause({ sessionID, source: { kind: "tui" } }))
        : Effect.asVoid(ctx.prompt.prompt(ask(sessionID, "go on", { unpause: true })))).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(asked), "the wait never ended", "10 seconds")
      expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
      yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
      const ended = [{ info: { parentID: stopped.messageID, error: { name: "MessageAbortedError" } } }]
      expect(replies(yield* ctx.sessions.messages({ sessionID }))).toMatchObject(ended)
      // Nor does the same prompt bring it back when its sender sends it twice.
      if (by === "unpause" && gate === "release") {
        yield* ctx.prompt.prompt(stopped)
        expect(yield* steps(ctx.llm)).toHaveLength(1)
      }
      yield* Deferred.succeed(ready, undefined)
      yield* Fiber.join(lifting)
      expect(replies(yield* ctx.sessions.messages({ sessionID }))).toMatchObject(ended)

      const next = ask(sessionID, "something else")
      yield* ctx.prompt.prompt(next)
      expect(yield* steps(ctx.llm)).toHaveLength(2)
      expect(replies(yield* ctx.sessions.messages({ sessionID })).at(-1)).toMatchObject({ text: "the next answer", info: { parentID: next.messageID } })
    }), { git: true }, 30_000)
}

for (const by of ["its time", "an unpause", "another prompt"] as const)
  it.instance(`a Stop just after ${by} ended a wait, before its run is there, keeps the prompts held in it`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const { sessionID } = ctx
      const [asked, ready] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()]
      const hold = () => { runner.ready = Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(ready))) }
      plugin.decide = () => {
        if (by === "its time") hold()
        return { kind: "wait", until: Date.now() + (by === "its time" ? 2_000 : HOUR), reason: REASON }
      }
      yield* ctx.llm.push(broken(), reply().text("the held answer").stop())
      const stopped = ask(sessionID)
      yield* ctx.prompt.prompt(stopped)
      const held = ask(sessionID, "from another agent")
      yield* ctx.prompt.prompt(held)
      if (by !== "its time") hold()
      const lifting = yield* (by === "its time" ? Effect.void : by === "an unpause" ? Effect.asVoid(ctx.prompt.unpause({ sessionID, source: { kind: "tui" } }))
        : Effect.asVoid(ctx.prompt.prompt(ask(sessionID, "go on", { unpause: true })))).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(asked), "the wait never ended", "10 seconds")
      expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
      yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
      yield* Deferred.succeed(ready, undefined)
      yield* Fiber.join(lifting)
      yield* idle(sessionID)
      holdsOnly(yield* ctx.pauses.get(sessionID), [held])
      expect(yield* steps(ctx.llm)).toHaveLength(1)

      runner.ready = Effect.void
      yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
      yield* answered(ctx.llm, 2)
      yield* idle(sessionID)
      const messages = replies(yield* ctx.sessions.messages({ sessionID }))
      expect(messages.filter(({ info }) => info.parentID === stopped.messageID)).toMatchObject([{ info: { error: { name: "MessageAbortedError" } } }])
      expect(messages.at(-1)).toMatchObject({ text: "the held answer" })
      expect(yield* steps(ctx.llm)).toHaveLength(2)
    }), { git: true }, 30_000)

for (const since of ["unqueued one of them", "paused the session"] as const)
  it.instance(`a Stop just after a wait ended puts its prompts back as they are, also when somebody ${since} since`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const { sessionID } = ctx
      const [asked, ready] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()]
      plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
      yield* ctx.llm.push(broken(), reply().text("the held answer").stop(), reply().text("another one").stop())
      const stopped = ask(sessionID)
      yield* ctx.prompt.prompt(stopped)
      const held = [ask(sessionID, "from another agent"), ask(sessionID, "from a third one")]
      for (const prompt of held) yield* ctx.prompt.prompt(prompt)
      const hold = Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(ready)))
      // Only a run lets go of a prompt, so that one is there already. It has no step yet.
      runner.ready = since === "paused the session" ? hold : Effect.sync(() => { release.look = hold })
      const lifting = yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } }).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(asked), "the wait never ended", "10 seconds")
      if (since === "paused the session") yield* ctx.prompt.pause({ sessionID, source: { kind: "tool", tool: "vibeterm_pause_turn", sessionID: "ses_boss" } })
      else yield* ctx.prompt.unqueue({ sessionID, messageID: held[0].messageID })
      const before = yield* ctx.pauses.get(sessionID)
      yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
      yield* Deferred.succeed(ready, undefined)
      yield* Fiber.join(lifting)
      yield* idle(sessionID)
      const pause = yield* ctx.pauses.get(sessionID)
      if (since === "paused the session") {
        expect(pause).toMatchObject({ at: before?.at, source: { kind: "tool", sessionID: "ses_boss" } })
        expect(pause?.held?.map(({ messageID }) => messageID)).toEqual(held.map(({ messageID }) => messageID))
      } else holdsOnly(pause, [held[1]])
      expect(yield* steps(ctx.llm)).toHaveLength(1)

      runner.ready = Effect.void
      yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
      yield* answered(ctx.llm, 2)
      yield* idle(sessionID)
      expect(JSON.stringify((yield* steps(ctx.llm)).slice(1))).toContain("from a third one")
      const messages = replies(yield* ctx.sessions.messages({ sessionID }))
      expect(messages.filter(({ info }) => info.parentID === stopped.messageID)).toMatchObject([{ info: { error: { name: "MessageAbortedError" } } }])
      expect(messages.at(-1)).toMatchObject({ info: { parentID: held[1].messageID } })
    }), { git: true }, 30_000)

it.instance("a Stop of the step that a wait's end started puts nothing back", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID } = ctx
    plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
    yield* ctx.llm.push(broken(), reply().hang())
    yield* ctx.prompt.prompt(ask(sessionID))
    yield* ctx.prompt.prompt(ask(sessionID, "from another agent"))
    yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
    yield* answered(ctx.llm, 2)
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* idle(sessionID)
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    expect(yield* steps(ctx.llm)).toHaveLength(2)
  }), { git: true }, 30_000)

for (const [who, source] of [
  ["a person", { kind: "tui" }],
  ["another session", { kind: "tool", tool: "vibeterm_pause_turn", sessionID: "ses_boss" }],
] as const) {
  it.instance(`a pause by ${who} takes a wait over, which then never ends by itself`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
      yield* ctx.llm.push(broken(), reply().text("done").stop())
      const input = ask(ctx.sessionID)
      yield* ctx.prompt.prompt(input)
      const taken = yield* ctx.prompt.pause({ sessionID: ctx.sessionID, source, reason: "hold on" })
      expect(taken).toMatchObject({ changed: true, pause: { source, reason: "hold on", error: { retryMessageID: input.messageID } } })
      expect(taken.pause).not.toHaveProperty("resumeAt")

      yield* ctx.prompt.unpause({ sessionID: ctx.sessionID, source })
      yield* answered(ctx.llm, 2)
      yield* idle(ctx.sessionID)
      expect(replies(yield* ctx.sessions.messages({ sessionID: ctx.sessionID }))).toMatchObject([{ text: "done" }])
    }), { git: true }, 30_000)
}

for (const by of ["its time", "a person"] as const) {
  it.instance(`an undo just after ${by} ended a wait, before its run is there, stays open`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const { sessionID } = ctx
      const [asked, ready, over] = [yield* Deferred.make<void>(), yield* Deferred.make<void>(), yield* Deferred.make<void>()]
      const hold = () => { runner.ready = Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(ready))) }
      plugin.decide = () => {
        if (by === "its time") hold()
        return { kind: "wait", until: Date.now() + (by === "its time" ? 2_000 : HOUR), reason: REASON }
      }
      yield* ctx.llm.push(broken(), reply().text("too late").stop())
      const input = ask(sessionID)
      yield* ctx.prompt.prompt(input)
      if (by === "a person") {
        hold()
        yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
      }
      yield* awaitWithTimeout(Deferred.await(asked), "the wait never ended", "10 seconds")
      runner.over = Effect.asVoid(Deferred.succeed(over, undefined))
      yield* (yield* SessionRevert.Service).revert({ sessionID, messageID: input.messageID })
      yield* Deferred.succeed(ready, undefined)
      yield* awaitWithTimeout(Deferred.await(over), "the run never ended", "10 seconds")
      expect((yield* ctx.sessions.get(sessionID)).revert).toMatchObject({ messageID: input.messageID })
      expect((yield* ctx.sessions.messages({ sessionID })).some(({ info }) => info.id === input.messageID)).toBe(true)
      expect(yield* steps(ctx.llm)).toHaveLength(1)
    }), { git: true }, 30_000)
}

it.instance("a note sent now beside an undo is answered, also when a wait ended just before the undo", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID } = ctx
    const [asked, ready] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()]
    plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
    yield* ctx.llm.push(broken(), reply().text("answer to the note").stop())
    const input = ask(sessionID)
    yield* ctx.prompt.prompt(input)
    // Holds the run of the wait alone: the one asked for by the person comes first.
    runner.ready = Effect.suspend(() => {
      runner.ready = Effect.void
      return Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(ready)))
    })
    yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
    yield* awaitWithTimeout(Deferred.await(asked), "the wait never ended", "10 seconds")
    yield* (yield* SessionRevert.Service).revert({ sessionID, messageID: input.messageID })
    const note = ask(sessionID, "a note", { noReply: true })
    yield* ctx.prompt.prompt(note)
    yield* ctx.prompt.sendNow(sessionID, note.messageID)
    yield* pollWithTimeout(ctx.sessions.messages({ sessionID }).pipe(Effect.map((all) =>
      replies(all).some(({ text }) => text === "answer to the note") || undefined)), "the note was never answered", "10 seconds")
    yield* Deferred.succeed(ready, undefined)
  }), { git: true }, 30_000)

it.instance("a plugin puts off the try whose time has come: the wait stays as it is, and a person still ends it at once", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID } = ctx
    const asked = yield* Deferred.make<StepRetry>()
    plugin.retry = (input, output) => {
      output.postpone = "the session is being moved"
      Deferred.doneUnsafe(asked, Effect.succeed(input))
    }
    plugin.decide = () => ({ kind: "wait", until: Date.now() + 1_500, reason: REASON })
    yield* ctx.llm.push(broken())
    const input = ask(sessionID)
    yield* ctx.prompt.prompt(input)
    const pause = yield* ctx.pauses.get(sessionID)
    guarded.tries = 0
    expect(yield* awaitWithTimeout(Deferred.await(asked), "the plugin was never asked", "10 seconds")).toEqual({ version: 1, sessionID, messageID: input.messageID })
    // Another session's whole turn takes longer than the try would.
    const { id: another } = yield* ctx.sessions.create({ title: "Another" })
    yield* ctx.llm.push(reply().text("another").stop())
    yield* ctx.prompt.prompt(ask(another))
    expect(guarded.tries).toBe(0)
    expect(yield* ctx.pauses.get(sessionID)).toEqual(pause)

    yield* ctx.llm.push(reply().text("done").stop())
    yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
    yield* answered(ctx.llm, 3)
    yield* idle(sessionID)
    expect(replies(yield* ctx.sessions.messages({ sessionID })).at(-1)).toMatchObject({ info: { parentID: input.messageID, finish: "stop" } })
  }), { git: true }, 30_000)

it.instance("a plugin that breaks when asked puts nothing off", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    plugin.retry = (_, output) => {
      output.postpone = "half an answer"
      throw new Error("the plugin broke")
    }
    plugin.decide = () => ({ kind: "wait", until: Date.now() + 40, reason: REASON })
    yield* ctx.llm.push(broken(), reply().text("done").stop())
    yield* ctx.prompt.prompt(ask(ctx.sessionID))
    yield* answered(ctx.llm, 2)
    yield* idle(ctx.sessionID)
    expect(replies(yield* ctx.sessions.messages({ sessionID: ctx.sessionID }))).toMatchObject([{ text: "done" }])
  }), { git: true }, 30_000)

// An undo that takes back what a wait ended for, between that end and its run.
const undoneAfterWait = Effect.fnUntraced(function* (ctx: Context, lift: (sessionID: SessionID) => Effect.Effect<unknown, unknown>) {
  const { sessionID } = ctx
  const [asked, ready] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()]
  yield* ctx.llm.push(reply().text("an older answer").stop())
  yield* ctx.prompt.prompt(ask(sessionID, "earlier work"))
  plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
  yield* ctx.llm.push(broken())
  const input = ask(sessionID)
  yield* ctx.prompt.prompt(input)
  runner.ready = Effect.suspend(() => {
    runner.ready = Effect.void
    return Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(ready)))
  })
  const lifting = yield* lift(sessionID).pipe(Effect.forkChild)
  yield* awaitWithTimeout(Deferred.await(asked), "the wait never ended", "10 seconds")
  yield* (yield* SessionRevert.Service).revert({ sessionID, messageID: input.messageID })
  return { lifting, ready }
})

// Sends a prompt that joins the run held by `ready` once that has decided to leave the undo open. Answers what the prompt got.
const joinLeaving = Effect.fnUntraced(function* (ctx: Context, sessionID: SessionID, ready: Deferred.Deferred<void>) {
  const [left, joined] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()]
  // The run looks for the answer it returns.
  history.look = Deferred.succeed(left, undefined).pipe(Effect.andThen(Deferred.await(joined)))
  yield* Deferred.succeed(ready, undefined)
  yield* awaitWithTimeout(Deferred.await(left), "the run never left the undo", "10 seconds")
  // Shortly after the prompt has asked for its run. Were it later than that, it would get a run of its own, and an answer too.
  runner.ready = Effect.asVoid(Deferred.succeed(joined, undefined).pipe(Effect.delay("50 millis"), Effect.forkIn(yield* Effect.scope)))
  const next = ask(sessionID, "something else")
  // Not by its text: a parent that hears of it meanwhile asks the same model.
  expect(yield* awaitWithTimeout(ctx.prompt.prompt(next), "the prompt never came back", "10 seconds")).toMatchObject({
    info: { role: "assistant", parentID: next.messageID, finish: "stop" } })
})

it.instance("a prompt that joins a run which leaves an undo open is answered, and the one that run was for gets no answer of its", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const prompt = ask(ctx.sessionID, "go on", { unpause: true })
    const { lifting, ready } = yield* undoneAfterWait(ctx, () => ctx.prompt.prompt(prompt))
    yield* joinLeaving(ctx, ctx.sessionID, ready)
    expect(yield* awaitWithTimeout(Fiber.join(lifting), "the first prompt never came back", "10 seconds")).toMatchObject({
      info: { id: prompt.messageID, role: "user" }, parts: [{ type: "text", text: "go on" }] })
  }), { git: true }, 30_000)

it.instance("a prompt that ended a wait and was undone before its run comes back itself, not an older answer", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const prompt = ask(ctx.sessionID, "go on", { unpause: true })
    const { lifting, ready } = yield* undoneAfterWait(ctx, () => ctx.prompt.prompt(prompt))
    yield* Deferred.succeed(ready, undefined)
    expect(yield* awaitWithTimeout(Fiber.join(lifting), "the prompt never came back", "10 seconds")).toMatchObject({
      info: { id: prompt.messageID, role: "user" } })
    expect((yield* ctx.sessions.get(ctx.sessionID)).revert).toBeDefined()
  }), { git: true }, 30_000)

const child = Effect.fnUntraced(function* (ctx: Context) {
  return (yield* ctx.sessions.create({ parentID: ctx.sessionID, title: "Child" })).id
})

for (const [when, change] of [
  ["its session is archived", (ctx: Context) => ctx.sessions.setArchived({ sessionID: ctx.sessionID, time: Date.now() })],
  ["its prompt is undone", (ctx: Context, messageID: MessageID) =>
    ctx.sessions.setRevert({ sessionID: ctx.sessionID, revert: { messageID }, summary: { additions: 0, deletions: 0, files: 0 } })],
] as const) {
  it.instance(`a wait whose time comes while ${when} tries nothing`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const { sessionID } = ctx
      plugin.decide = () => ({ kind: "wait", until: Date.now() + 1_500, reason: REASON })
      yield* ctx.llm.push(broken(), reply().text("done").stop())
      const input = ask(sessionID)
      yield* ctx.prompt.prompt(input)
      const pause = yield* ctx.pauses.get(sessionID)
      if (!pause) throw new Error("the session does not wait")
      yield* change(ctx, input.messageID)
      const due = yield* Deferred.make<void>()
      release.look = Effect.asVoid(Deferred.succeed(due, undefined))
      guarded.tries = 0
      yield* awaitWithTimeout(Deferred.await(due), "the wait's time never came", "10 seconds")
      // Another session's whole turn, model and all, takes longer than the timer's try would.
      const { id: another } = yield* ctx.sessions.create({ title: "Another" })
      yield* ctx.prompt.prompt(ask(another))
      expect(guarded.tries).toBe(0)
      expect(yield* ctx.pauses.get(sessionID)).toMatchObject({ at: pause.at })
      expect(yield* steps(ctx.llm)).toHaveLength(2)
    }), { git: true }, 30_000)
}

it.instance("a subagent waits inside its turn, so its caller only ever sees the answer", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = yield* child(ctx)
    // What happened in order: a pause this short may be over before a poll sees it.
    const seen: string[] = []
    const on = ({ payload }: GlobalEvent) => {
      const { sessionID: id, status } = payload.properties ?? {}
      if (payload.type === "session.status" && id === sessionID && status.paused?.source.client === "step_failed") seen.push("paused")
    }
    GlobalBus.on("event", on)
    yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", on)))
    // Before the loop waits, opencode writes the line about the failure. Another engine may lift the pause already then.
    const waiters: unknown[] = []
    plugin.message = Effect.suspend(() => ctx.pauses.get(sessionID)).pipe(
      Effect.map((pause) => { if (pause) waiters.push(pause.waiter?.pid) }))
    plugin.decide = () => ({ kind: "wait", until: Date.now() + 200, reason: REASON })
    yield* ctx.llm.push(broken(), reply().text("done").stop())
    const result = yield* awaitWithTimeout(ctx.prompt.prompt(ask(sessionID)), "the subagent never answered", "10 seconds")
    expect(seen).toContain("paused")
    expect(waiters).toEqual([process.pid])
    expect(plugin.asked).toMatchObject([{ parentSessionID: ctx.sessionID }])
    expect(replies([result])).toMatchObject([{ text: "done" }])
  }), { git: true }, 30_000)

it.instance("a subagent waiting without a time goes on once it is unpaused, and a Stop ends its wait", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    plugin.decide = () => ({ kind: "wait", reason: REASON })
    const [resumed, stopped] = [yield* child(ctx), yield* child(ctx)]
    yield* ctx.llm.push(broken())
    const first = yield* ctx.prompt.prompt(ask(resumed)).pipe(Effect.forkChild)
    expect(yield* waits(ctx, resumed)).not.toHaveProperty("resumeAt")
    yield* ctx.llm.push(broken())
    const second = yield* ctx.prompt.prompt(ask(stopped)).pipe(Effect.forkChild)
    yield* waits(ctx, stopped)

    yield* ctx.prompt.cancel(stopped, { requester: "api" })
    yield* awaitWithTimeout(Fiber.await(second), "the stopped subagent never ended", "10 seconds")
    expect(yield* ctx.pauses.get(stopped)).toBeUndefined()
    yield* ctx.llm.push(reply().text("done").stop())
    yield* ctx.prompt.unpause({ sessionID: resumed })
    expect(replies([yield* awaitWithTimeout(Fiber.join(first), "the subagent never went on", "10 seconds")])).toMatchObject([{ text: "done" }])
    expect(yield* steps(ctx.llm)).toHaveLength(3)
  }), { git: true }, 30_000)

it.instance("a Stop just after a subagent's wait was ended, before it hears of that, still ends its turn", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = yield* child(ctx)
    const [asked, ready] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()]
    plugin.decide = () => ({ kind: "wait", reason: REASON })
    yield* ctx.llm.push(broken(), reply().text("too late").stop())
    const input = ask(sessionID)
    const turn = yield* ctx.prompt.prompt(input).pipe(Effect.forkChild)
    yield* waits(ctx, sessionID)
    release.ready = Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(ready)))
    const lifting = yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } }).pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(asked), "the wait never ended", "10 seconds")
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* Deferred.succeed(ready, undefined)
    yield* Fiber.join(lifting)
    yield* awaitWithTimeout(Fiber.await(turn), "the subagent never ended", "10 seconds")
    expect(yield* steps(ctx.llm)).toHaveLength(1)
    expect(replies(yield* ctx.sessions.messages({ sessionID }))).toMatchObject([
      { info: { parentID: input.messageID, error: { name: "MessageAbortedError" } } }])
  }), { git: true }, 30_000)

// A subagent whose turn waits in an engine that lives and is not this one: the parent process stands for it.
const waitsElsewhere = Effect.fnUntraced(function* (ctx: Context, existing?: SessionID) {
  const sessionID = existing ?? (yield* child(ctx))
  plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
  yield* ctx.llm.push(broken())
  const input = ask(sessionID)
  const turn = yield* ctx.prompt.prompt(input).pipe(Effect.forkChild)
  const pause = yield* waits(ctx, sessionID)
  yield* Fiber.interrupt(turn)
  yield* ctx.prompt.cancel(sessionID)
  for (const { info } of yield* ctx.sessions.messages({ sessionID }))
    if (info.role === "assistant" && info.parentID === input.messageID) yield* ctx.sessions.removeMessage({ sessionID, messageID: info.id })
  yield* ctx.pauses.write(sessionID, { ...pause, waiter: { owner: "another", pid: process.ppid, host: hostname() } })
  const counted = { runs: 0 }
  runner.ready = Effect.sync(() => { counted.runs++ })
  return { sessionID, input, pause, counted }
})

it.instance("a wait in another engine is made due by an unpause here, and stays until that engine takes it up", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID, pause, counted } = yield* waitsElsewhere(ctx)
    expect(yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })).toMatchObject({ changed: true })
    const due = yield* ctx.pauses.get(sessionID)
    expect(due).toMatchObject({ at: pause.at, source: pause.source, waiter: { owner: "another" } })
    expect(due?.resumeAt).toBeLessThanOrEqual(Date.now())

    // Prompts wait for that engine too, also one that asks to go on: a run here would take the same input up.
    const prompts = [ask(sessionID, "more"), ask(sessionID, "go on", { unpause: true })]
    for (const prompt of prompts) expect(yield* ctx.prompt.prompt(prompt)).toMatchObject({ info: { id: prompt.messageID } })
    expect((yield* ctx.pauses.get(sessionID))?.held?.map(({ messageID }) => messageID)).toEqual(prompts.map(({ messageID }) => messageID))
    expect(counted.runs).toBe(0)
    expect(yield* steps(ctx.llm)).toHaveLength(1)
  }), { git: true }, 30_000)

for (const guard of [false, true]) {
  it.instance(`an unpause here ${guard ? "of such a pause " : ""}does not end a wait that began in another engine since it looked`, () =>
    Effect.gen(function* () {
      const ctx = yield* setup()
      const { sessionID } = yield* waitsElsewhere(ctx)
      const pause = yield* ctx.pauses.get(sessionID)
      yield* ctx.pauses.write(sessionID, undefined)
      release.looked = ctx.pauses.write(sessionID, pause)
      const exit = yield* ctx.prompt.unpause({
        sessionID, source: { kind: "tui" }, ...(guard && { expectedPauseSource: { kind: "api", client: "step_failed" } }),
      }).pipe(Effect.exit)
      expect(exit._tag).toBe("Failure")
      expect(yield* ctx.pauses.get(sessionID)).toEqual(pause)
    }), { git: true }, 30_000)
}

it.instance("the input of a wait in another engine cannot be undone here", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID, input } = yield* waitsElsewhere(ctx)
    const undo = yield* SessionRevert.Service
    const refused = yield* undo.revert({ sessionID, messageID: input.messageID }).pipe(Effect.flip)
    expect(refused).toMatchObject({ _tag: "SessionBusyError" })
    expect((yield* ctx.sessions.get(sessionID)).revert).toBeUndefined()
  }), { git: true }, 30_000)

it.instance("a prompt that ends an undo of what a wait in another engine was about leaves that engine only the prompt", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID, input } = yield* waitsElsewhere(ctx)
    // Undone before that engine began to wait.
    yield* ctx.sessions.setRevert({ sessionID, revert: { messageID: input.messageID }, summary: { additions: 0, deletions: 0, files: 0 } })
    const next = ask(sessionID, "something else", { unpause: true })
    yield* ctx.prompt.prompt(next)
    const pause = yield* ctx.pauses.get(sessionID)
    expect(pause?.held?.map(({ messageID }) => messageID)).toEqual([next.messageID])
    expect(pause?.error).toMatchObject({ code: "step_failed" })
    expect(pause?.error?.retryMessageID).toBeUndefined()
    expect(yield* steps(ctx.llm)).toHaveLength(1)
  }), { git: true }, 30_000)

for (const { redone, joined, stopped, prompted, also } of [
  { also: "" }, { redone: true, also: ", also when a redo follows at once" }, { joined: true, also: ", also when another run comes first" },
  { redone: true, joined: true, also: ", also when a redo follows another run" }, { stopped: true, also: ", also when its turn before was stopped" },
  { prompted: true, also: ", also when a prompt joins its run" },
  { joined: true, prompted: true, also: ", also when a prompt joins its run after another one" },
] as { redone?: true; joined?: true; stopped?: true; prompted?: true; also: string }[]) it.instance(`an undo just as a subagent of an engine that is gone goes on here stays open, and its parent hears that nothing comes${also}`, () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = yield* child(ctx)
    yield* ctx.llm.push(reply().text("an older answer").stop())
    const earlier = yield* ctx.prompt.prompt(ask(sessionID, "earlier work"))
    if (stopped && earlier.info.role === "assistant") yield* ctx.sessions.updateMessage({ ...earlier.info, ended: "cancel" })
    yield* BackgroundTask.write(ctx.sessions, (yield* Database.Service).db, sessionID, { parentSessionID: ctx.sessionID, description: "the work" })
    const { input, pause } = yield* waitsElsewhere(ctx, sessionID)
    // No process has this number.
    yield* ctx.pauses.write(sessionID, { ...pause, waiter: { owner: "another", pid: 2 ** 30, host: hostname() } })
    const [asked, ready] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()]
    runner.ready = Effect.suspend(() => {
      runner.ready = Effect.void
      return Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(ready)))
    })
    yield* ctx.prompt.unpause({ sessionID, source: pause.source, expectedPauseAt: pause.at, expectedPauseSource: pause.source })
    yield* awaitWithTimeout(Deferred.await(asked), "the subagent never went on", "10 seconds")
    const undo = yield* SessionRevert.Service
    yield* undo.revert({ sessionID, messageID: input.messageID })
    if (joined) yield* ctx.prompt.loop({ sessionID })
    // Right as the run has ended, before anybody looks at what came of it.
    const redo = undo.unrevert({ sessionID }).pipe(Effect.orDie, Effect.asVoid)
    if (redone && joined) yield* redo
    else if (redone) runner.over = redo
    if (prompted) yield* joinLeaving(ctx, sessionID, ready)
    yield* Deferred.succeed(ready, undefined)
    const told = yield* pollWithTimeout(ctx.sessions.messages({ sessionID: ctx.sessionID }).pipe(Effect.map((messages) =>
      messages.flatMap(({ parts }) => parts.flatMap((part) => part.type === "text" && part.text.includes("Background task") ? [part.text] : []))[0])),
      "the parent never heard of it", "10 seconds")
    expect(told).toContain("Background task failed: the work")
    expect(told).toContain("Undone before it was finished")
    expect(told).not.toContain("an older answer")
    // Its prompt ended the undo.
    if (prompted) return
    // The parent, told by now, may have asked the model itself.
    const own = (yield* steps(ctx.llm)).filter((request) => !JSON.stringify(request).includes("Background task failed"))
    expect(own).toHaveLength(2)
    // Nor does a run that nobody asked for end the undo later on.
    if (!redone) yield* ctx.prompt.loop({ sessionID })
    if (!redone) expect((yield* ctx.sessions.get(sessionID)).revert).toMatchObject({ messageID: input.messageID })
    expect((yield* ctx.sessions.messages({ sessionID })).some(({ info }) => info.id === input.messageID)).toBe(true)
  }), { git: true }, 30_000)

it.instance("a Stop here just after an unpause here still ends a wait in another engine", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID, input } = yield* waitsElsewhere(ctx)
    yield* ctx.prompt.unpause({ sessionID, source: { kind: "tui" } })
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    expect(replies(yield* ctx.sessions.messages({ sessionID }))).toMatchObject([
      { info: { parentID: input.messageID, ended: "cancel", error: { name: "MessageAbortedError" } } }])
  }), { git: true }, 30_000)

it.instance("a Stop here keeps the prompts that wait for a subagent's turn in another engine", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID, input, counted } = yield* waitsElsewhere(ctx)
    const prompts = [ask(sessionID, "more"), ask(sessionID, "go on", { unpause: true })]
    for (const prompt of prompts) yield* ctx.prompt.prompt(prompt)
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    holdsOnly(yield* ctx.pauses.get(sessionID), prompts)
    expect(replies(yield* ctx.sessions.messages({ sessionID }))).toMatchObject([
      { info: { parentID: input.messageID, ended: "cancel", error: { name: "MessageAbortedError" } } }])
    expect(counted.runs).toBe(0)
  }), { git: true }, 30_000)

it.instance("the reply with which a Stop ends a wait is no older than that wait, also once the clock was set back", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID, pause } = yield* waitsElsewhere(ctx)
    const at = Date.now() + HOUR
    yield* ctx.pauses.write(sessionID, { ...pause, at })
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    // By that the engine that waits knows it for the end of its turn.
    expect(replies(yield* ctx.sessions.messages({ sessionID })).at(-1)?.info.time.created).toBeGreaterThanOrEqual(at)
  }), { git: true }, 30_000)

it.instance("a parent unpaused here keeps nothing of a subagent whose wait it took over in another engine", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID, counted } = yield* waitsElsewhere(ctx)
    yield* ctx.prompt.pause({ sessionID: ctx.sessionID, source: { kind: "tui" } })
    expect(yield* ctx.pauses.get(sessionID)).toMatchObject({ root: ctx.sessionID, waiter: { owner: "another" } })
    yield* ctx.prompt.unpause({ sessionID: ctx.sessionID, source: { kind: "tui" } })
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    expect(counted.runs).toBe(0)
    // Left behind, the input of that wait would get a request of its own before the next prompt here.
    yield* ctx.llm.push(reply().text("the next answer").stop())
    const next = ask(sessionID, "something else")
    expect(replies([yield* ctx.prompt.prompt(next)])).toMatchObject([{ text: "the next answer", info: { parentID: next.messageID } }])
    expect(yield* steps(ctx.llm)).toHaveLength(2)
  }), { git: true }, 30_000)

it.instance("a subagent that waits here takes its turn up within seconds once another engine made its wait due", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = yield* child(ctx)
    plugin.decide = () => ({ kind: "wait", reason: REASON })
    yield* ctx.llm.push(broken(), reply().text("done").stop())
    const turn = yield* ctx.prompt.prompt(ask(sessionID)).pipe(Effect.forkChild)
    const pause = yield* waits(ctx, sessionID)
    // All that an unpause in another engine does here.
    yield* ctx.pauses.write(sessionID, { ...pause, resumeAt: Date.now() })
    expect(replies([yield* awaitWithTimeout(Fiber.join(turn), "the subagent never went on", "10 seconds")])).toMatchObject([{ text: "done" }])
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    expect(yield* steps(ctx.llm)).toHaveLength(2)
  }), { git: true }, 30_000)

it.instance("a subagent that waits here goes on within seconds once its pause is gone", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = yield* child(ctx)
    plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
    yield* ctx.llm.push(broken(), reply().text("done").stop())
    const turn = yield* ctx.prompt.prompt(ask(sessionID)).pipe(Effect.forkChild)
    yield* waits(ctx, sessionID)
    yield* ctx.pauses.write(sessionID, undefined)
    expect(replies([yield* awaitWithTimeout(Fiber.join(turn), "the subagent never went on", "10 seconds")])).toMatchObject([{ text: "done" }])
    expect(yield* steps(ctx.llm)).toHaveLength(2)
  }), { git: true }, 30_000)

for (const held of [undefined, "kept", "answered"] as const) it.instance(`a subagent that waits here ends its turn within seconds once it is stopped in another engine${held ? `, with a held prompt ${held} there` : ""}`, () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = yield* child(ctx)
    plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
    yield* ctx.llm.push(broken())
    const input = ask(sessionID)
    const turn = yield* ctx.prompt.prompt(input).pipe(Effect.forkChild)
    yield* waits(ctx, sessionID)
    const more = ask(sessionID, "from another agent")
    if (held) yield* ctx.prompt.prompt(more)
    // All that a Stop in another engine does here: the reply that ends the turn, and no pause any more but for held prompts.
    const now = Date.now()
    const answer = (at: number) => ({
      id: MessageID.ascending(), role: "assistant" as const, sessionID, mode: "build", agent: "build", ...ref,
      path: { cwd: ctx.directory, root: ctx.directory }, cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: at, completed: at },
    })
    yield* ctx.sessions.updateMessage({
      ...answer(now), parentID: input.messageID, finish: "error", ended: "cancel", error: { name: "MessageAbortedError", data: { message: "Aborted" } },
    })
    // Unpaused there before this engine looks again: the newest answer is not that of the turn that waits here.
    if (held === "answered") yield* ctx.sessions.updateMessage({ ...answer(now + 1), parentID: more.messageID, finish: "stop" })
    yield* ctx.pauses.write(sessionID, held === "kept"
      ? { at: now, mode: "soft", state: "paused", source: { kind: "tui" }, held: [{ messageID: more.messageID, at: now }] } : undefined)
    expect(yield* awaitWithTimeout(Fiber.join(turn), "the subagent never ended", "10 seconds")).toMatchObject({
      info: { parentID: input.messageID, error: { name: "MessageAbortedError" } },
    })
    expect(yield* steps(ctx.llm)).toHaveLength(1)
    expect((yield* ctx.pauses.get(sessionID))?.held?.map(({ messageID }) => messageID)).toEqual(held === "kept" ? [more.messageID] : undefined)
  }), { git: true }, 30_000)

it.instance("a parent's pause holds a subagent that waits, and the parent's unpause lets it go on", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = yield* child(ctx)
    plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
    yield* ctx.llm.push(broken(), reply().text("done").stop())
    const turn = yield* ctx.prompt.prompt(ask(sessionID)).pipe(Effect.forkChild)
    yield* waits(ctx, sessionID)
    yield* ctx.prompt.pause({ sessionID: ctx.sessionID, source: { kind: "tui" } })
    const held = yield* ctx.pauses.get(sessionID)
    expect(held).toMatchObject({ root: ctx.sessionID, source: { kind: "tui" } })
    expect(held).not.toHaveProperty("resumeAt")
    yield* ctx.prompt.unpause({ sessionID: ctx.sessionID, source: { kind: "tui" } })
    expect(replies([yield* awaitWithTimeout(Fiber.join(turn), "the subagent never went on", "10 seconds")])).toMatchObject([{ text: "done" }])
  }), { git: true }, 30_000)

it.instance("a waiting parent leaves its subagents running", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const sessionID = yield* child(ctx)
    const gate = yield* Deferred.make<void>()
    yield* ctx.llm.push(reply().wait(Effect.runPromise(Deferred.await(gate))).text("child done").stop())
    const turn = yield* ctx.prompt.prompt(ask(sessionID)).pipe(Effect.forkChild)
    yield* answered(ctx.llm, 1)
    plugin.decide = () => ({ kind: "wait", until: Date.now() + HOUR, reason: REASON })
    yield* ctx.llm.push(broken())
    yield* ctx.prompt.prompt(ask(ctx.sessionID))
    yield* waits(ctx)
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    yield* Deferred.succeed(gate, undefined)
    expect(replies([yield* Fiber.join(turn)])).toMatchObject([{ text: "child done" }])
  }), { git: true }, 30_000)

it.instance("another model takes the step over at once, and the session keeps it", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID } = ctx
    yield* ctx.sessions.setAgentModel({ sessionID, agent: "build", model: { id: ref.modelID, providerID: ref.providerID, variant: "default" }, time: Date.now() })
    plugin.decide = () => ({ kind: "reroute", model: { ...other, variant: "high" }, reason: "Went on with other-model." })
    yield* ctx.llm.push(broken(), reply().text("done").stop())
    const input = ask(sessionID)
    yield* ctx.prompt.prompt(input)
    expect((yield* steps(ctx.llm)).map(({ model }) => model)).toEqual(["test-model", "other-model"])
    const messages = yield* ctx.sessions.messages({ sessionID })
    expect(replies(messages)).toMatchObject([{ text: "done", info: { modelID: "other-model", variant: "high" } }])
    expect(messages.find(({ info }) => info.id === input.messageID)?.info).toMatchObject({ model: { ...other, variant: "high" } })
    expect(lines(messages)).toEqual(["Went on with other-model."])
    expect((yield* ctx.sessions.get(sessionID)).model).toMatchObject({ id: other.modelID, variant: "high" })
  }), { git: true }, 30_000)

it.instance("a model opencode does not know is asked about like any other failure", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    plugin.decide = () => ({ kind: "reroute", model: other, reason: "Went on with other-model." })
    yield* ctx.llm.push(reply().text("done").stop())
    // Its admission lets it through, as for a model that was there when the prompt was sent.
    const input = ask(ctx.sessionID, "do the work", { model: { ...ref, modelID: ModelV2.ID.make("gone") }, noReply: true })
    yield* ctx.prompt.prompt(input)
    yield* ctx.prompt.loop({ sessionID: ctx.sessionID })
    expect(plugin.asked).toMatchObject([{ toolCalled: false, route: { modelID: "gone" }, error: { data: { message: expect.stringContaining("Model not found: test/gone") } } }])
    expect(replies(yield* ctx.sessions.messages({ sessionID: ctx.sessionID }))).toMatchObject([{ text: "done", info: { modelID: "other-model" } }])
  }), { git: true }, 30_000)

it.instance("a plugin that sends a turn round in a circle is stopped after four models", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    plugin.decide = ({ route }) => ({ kind: "reroute", model: route.modelID === "other-model" ? ref : other, reason: "Moved." })
    yield* ctx.llm.push(...Array.from({ length: 6 }, broken))
    yield* ctx.prompt.prompt(ask(ctx.sessionID))
    expect(yield* steps(ctx.llm)).toHaveLength(5)
    expect(replies(yield* ctx.sessions.messages({ sessionID: ctx.sessionID })).map(({ info }) => info.error?.name)).toEqual(["APIError"])
  }), { git: true }, 30_000)

it.instance("a Stop while the plugin still decides ends the turn, and its answer comes to nothing", () =>
  Effect.gen(function* () {
    const ctx = yield* setup()
    const { sessionID } = ctx
    const decided = yield* Deferred.make<void>()
    plugin.ready = Deferred.await(decided)
    plugin.decide = () => ({ kind: "wait", until: Date.now(), reason: REASON })
    yield* ctx.llm.push(broken())
    const turn = yield* ctx.prompt.prompt(ask(sessionID)).pipe(Effect.forkChild)
    yield* pollWithTimeout(Effect.sync(() => plugin.asked.length === 1 || undefined), "the plugin was never asked", "10 seconds")
    yield* ctx.prompt.cancel(sessionID, { requester: "tui", endsTurn: true })
    yield* Deferred.succeed(decided, undefined)
    expect(replies([yield* Fiber.join(turn)])).toMatchObject([{ info: { error: { name: "MessageAbortedError" } } }])
    expect(yield* ctx.pauses.get(sessionID)).toBeUndefined()
    expect(yield* steps(ctx.llm)).toHaveLength(1)
  }), { git: true }, 30_000)
