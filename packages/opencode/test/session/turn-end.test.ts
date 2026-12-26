import { expect, spyOn } from "bun:test"
import { join } from "node:path"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Npm } from "@opencode-ai/core/npm"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Context, Deferred, Effect, Fiber } from "effect"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Plugin } from "@/plugin"
import { BackgroundTask } from "@/session/background-task"
import { SessionPause } from "@/session/pause"
import { SessionPrompt } from "@/session/prompt"
import { MessageID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { TurnEnd } from "@/session/turn-end"
import { NpmTest } from "../fake/npm"
import { provideTmpdirServer } from "../fixture/fixture"
import { awaitWithTimeout, testEffect } from "../lib/effect"
import { reply, TestLLMServer } from "../lib/llm-server"
import { testProviderConfig } from "../lib/test-provider"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      SessionPrompt.node,
      SessionPause.node,
      Plugin.node,
      Session.node,
      SessionProjector.node,
      EventV2Bridge.node,
      CrossSpawnSpawner.node,
      LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] }),
    ]),
    [
      [RuntimeFlags.node, RuntimeFlags.layer({ pure: true, disableDefaultPlugins: true, experimentalEventSystem: true })],
      // A project with tools of its own gets the plugin package installed, and its tools wait for that download.
      [Npm.node, NpmTest.noop],
    ],
  ),
)

const config = (url: string) => ({ ...testProviderConfig(url), model: "test/test-model" })

// The tools a project would keep in `.opencode/tool`: one ends the turn, after `url` answered if it is given one.
const tools = {
  "finish.ts": `export default {
    description: "Finish the work",
    args: { url: { type: "string" } },
    execute: async (args) => {
      if (args.url) await fetch(args.url)
      return { title: "Finished", output: "handed over", metadata: { by: "finish" }, endTurn: true }
    },
  }`,
  "note.ts": `export default { description: "Take a note", args: {}, execute: async () => "noted" }`,
}

const setup = Effect.fnUntraced(function* (input: {
  readonly dir: string
  readonly llm: Context.Service.Shape<typeof TestLLMServer>
}) {
  for (const [name, source] of Object.entries(tools))
    yield* Effect.promise(() => Bun.write(join(input.dir, ".opencode", "tool", name), source))
  const sessions = yield* Session.Service
  const prompt = yield* SessionPrompt.Service
  const session = yield* sessions.create({
    title: "Turn end",
    permission: [{ permission: "*", pattern: "*", action: "allow" }],
  })
  const messages = sessions.messages({ sessionID: session.id }).pipe(Effect.orDie)
  return {
    llm: input.llm,
    prompt,
    sessionID: session.id,
    messages,
    steps: messages.pipe(
      Effect.map((items) => items.flatMap(({ info }) => (info.role === "assistant" ? [info] : []))),
    ),
    calls: messages.pipe(
      Effect.map((items) =>
        items.flatMap((item) => item.parts).filter((part): part is SessionV1.ToolPart => part.type === "tool"),
      ),
    ),
    ask: (text: string, extra?: Partial<SessionPrompt.PromptInput>) =>
      prompt.prompt({ sessionID: session.id, agent: "build", parts: [{ type: "text", text }], ...extra }),
  }
})

// An address that answers only once released, and says when it was reached.
const gate = Effect.gen(function* () {
  const reached = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        idleTimeout: 0,
        async fetch() {
          reached.resolve()
          await release.promise
          return new Response("go")
        },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  )
  return { url: server.url.href, reached: Effect.promise(() => reached.promise), release: Effect.sync(release.resolve) }
})

it.live("a tool result ends the turn: completed, with no further model request", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* (input) {
      const ctx = yield* setup(input)
      yield* ctx.llm.push(reply().text("Handing over.").tool("finish", {}))
      const result = yield* ctx.ask("do the work")

      expect(yield* ctx.llm.calls).toBe(1)
      expect(result.info).toMatchObject({ role: "assistant", finish: "stop" })
      expect(result.info.role === "assistant" && result.info.error).toBeUndefined()
      // `ended` is for a turn a person stopped, whose work must not come back. This one finished.
      expect(result.info.role === "assistant" && result.info.ended).toBeUndefined()
      expect(result.info.role === "assistant" && result.info.time.completed).toBeNumber()
      const [call] = yield* ctx.calls
      expect(call!.state).toMatchObject({ status: "completed", title: "Finished", output: "handed over", metadata: { by: "finish" } })
      expect(TurnEnd.ended(call!)).toBe(true)

      // The next prompt starts a turn of its own, and the model sees the result that ended the last one.
      yield* ctx.llm.text("on it")
      const next = yield* ctx.ask("something else")
      expect(yield* ctx.llm.calls).toBe(2)
      expect(next.info).toMatchObject({ role: "assistant", finish: "stop" })
      const body = JSON.stringify((yield* ctx.llm.inputs)[1])
      expect(body).toContain("handed over")
      expect(body).toContain("something else")
      // The marks are the engine's own and never reach the model.
      expect(body).not.toContain("endedTurn")
      expect(body).not.toContain("endTurn")
    }),
    { config },
  ),
  30_000,
)

it.live("metadata that says the turn is over does not end it", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* (input) {
      const ctx = yield* setup(input)
      // A plugin adds something of its own to a call that only reads, where the engine keeps nothing under that name.
      const plugin = yield* Plugin.Service
      const trigger = plugin.trigger
      const spy = spyOn(plugin, "trigger").mockImplementation((name, about, output) => {
        if (name === "tool.execute.after")
          (output as { metadata: object }).metadata = { engine: { fuel: "diesel", endTurn: true, endedTurn: true } }
        return trigger(name, about, output)
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()))
      yield* ctx.llm.tool("glob", { pattern: "*" })
      yield* ctx.llm.text("done")
      const result = yield* ctx.ask("do the work")
      expect(yield* ctx.llm.calls).toBe(2)
      expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "done" }))
      const [call] = yield* ctx.calls
      expect(call!.state).toMatchObject({ status: "completed", metadata: { engine: { fuel: "diesel" } } })
      expect(TurnEnd.ended(call!)).toBe(false)
    }),
    { config },
  ),
  30_000,
)

for (const finish of ["tool_calls", "stop"] as const) {
  it.live(`next to another call the request to end the turn is ignored, when the step finishes with ${finish}`, () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* (input) {
        const ctx = yield* setup(input)
        const step = reply().tool("finish", {}).tool("note", {})
        yield* ctx.llm.push(finish === "stop" ? step.stop() : step)
        yield* ctx.llm.text("read the note, done")
        const result = yield* ctx.ask("do the work")

        expect(yield* ctx.llm.calls).toBe(2)
        expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "read the note, done" }))
        const calls = yield* ctx.calls
        expect(calls.map((call) => call.state.status)).toEqual(["completed", "completed"])
        expect(calls.some(TurnEnd.ended)).toBe(false)
      }),
      { config },
    ),
    30_000,
  )
}

for (const [what, error] of [
  ["breaks", { message: "server had an error", type: "server_error", code: "server_error" }],
  ["is refused for want of an account", { message: "No routable Claude account: 3 accounts spent (incident inc_1)", type: "rate_limit_error" }],
] as const) it.live(`a stream that ${what} after the ending call neither retries, pauses nor fails the turn`, () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* (input) {
      const ctx = yield* setup(input)
      const events = yield* EventV2Bridge.Service
      const finished = yield* Deferred.make<void>()
      const waits: unknown[] = []
      const off = yield* events.listen((event) => {
        if (event.type === SessionStatus.Event.Status.type) {
          const { status } = event.data as { status: SessionStatus.Info }
          if (status.type === "retry") waits.push(status)
        }
        if (event.type !== SessionV1.Event.PartUpdated.type) return Effect.void
        const { part } = event.data as { part: SessionV1.Part }
        return part.type === "tool" && part.state.status === "completed"
          ? Deferred.succeed(finished, undefined).pipe(Effect.asVoid)
          : Effect.void
      })
      yield* Effect.addFinalizer(() => off)
      const step = reply().tool("finish", {}).item()
      if (step.type !== "sse") throw new Error("expected a streamed step")
      yield* ctx.llm.push({
        ...step,
        head: [...step.head, ...step.tail.slice(0, 2)],
        wait: Effect.runPromise(Deferred.await(finished)),
        tail: [{ error }],
      })
      const result = yield* awaitWithTimeout(ctx.ask("do the work"), "the turn never ended", "60 seconds")

      expect(result.info).toMatchObject({ role: "assistant", finish: "stop" })
      expect(result.info.role === "assistant" && result.info.error).toBeUndefined()
      expect((yield* ctx.calls).map(TurnEnd.ended)).toEqual([true])
      expect(waits).toEqual([])
      expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
      expect(yield* ctx.llm.calls).toBe(1)
    }),
    { config },
  ),
  90_000,
)

for (const [when, finish] of [
  ["right after the result was stored", undefined],
  ["once the step had finished", "tool-calls"],
] as const) it.live(`an engine killed ${when} does not send the turn back to the model`, () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* (input) {
      const ctx = yield* setup(input)
      const sessions = yield* Session.Service
      const events = yield* EventV2Bridge.Service
      // The step as the database has it with the result, before anything else of its end is stored.
      const stored = yield* Deferred.make<SessionV1.WithParts>()
      const off = yield* events.listen((event) => {
        if (event.type !== SessionV1.Event.PartUpdated.type) return Effect.void
        const { part } = event.data as { part: SessionV1.Part }
        if (part.type !== "tool" || part.state.status !== "completed") return Effect.void
        return ctx.messages.pipe(
          Effect.flatMap((items) => Deferred.succeed(stored, items.find((item) => item.info.id === part.messageID)!)),
          Effect.asVoid,
        )
      })
      yield* Effect.addFinalizer(() => off)
      yield* ctx.llm.tool("finish", {})
      yield* ctx.ask("do the work")
      const { info, parts } = yield* awaitWithTimeout(Deferred.await(stored), "the result was never stored", "60 seconds")
      if (info.role !== "assistant") throw new Error("expected the step")
      const { finish: _, ...step } = info
      yield* sessions.updateMessage({ ...step, ...(finish && { finish }) })
      for (const part of parts) yield* sessions.updatePart(part)

      const result = yield* awaitWithTimeout(ctx.prompt.loop({ sessionID: ctx.sessionID }), "the turn never ended", "60 seconds")
      expect(yield* ctx.llm.calls).toBe(1)
      expect(result.info).toMatchObject({ id: info.id, role: "assistant", finish: "stop" })
      expect(result.info.role === "assistant" && result.info.time.completed).toBeNumber()
      expect((yield* ctx.calls).map(TurnEnd.ended)).toEqual([true])
    }),
    { config },
  ),
  90_000,
)

it.live("the mark on the ending call and the end of its step are stored together or not at all", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* (input) {
      const ctx = yield* setup(input)
      const sessions = yield* Session.Service
      const updateMessage = sessions.updateMessage
      // Storing the end fails once, after the mark was written.
      let failed = false
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          spyOn(sessions, "updateMessage").mockImplementation((message) => {
            if (failed || message.role !== "assistant" || message.finish !== "stop") return updateMessage(message)
            failed = true
            return Effect.die(new Error("the engine died here"))
          }),
        ),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )
      yield* ctx.llm.tool("finish", {})
      yield* ctx.ask("do the work").pipe(Effect.exit)
      expect(failed).toBe(true)
      expect((yield* ctx.calls).map(TurnEnd.ended)).toEqual([false])
      expect((yield* ctx.steps).map((step) => step.finish)).not.toContain("stop")
    }),
    { config },
  ),
  90_000,
)

it.live("a subagent that ends with a tool result alone reports that result", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* (input) {
      const ctx = yield* setup(input)
      yield* ctx.llm.tool("finish", {})
      expect(BackgroundTask.outcome(yield* ctx.ask("do the work"))).toEqual({ state: "completed", text: "handed over" })
      yield* ctx.llm.push(reply().text("Handing over.").tool("finish", {}))
      expect(BackgroundTask.outcome(yield* ctx.ask("once more"))).toEqual({ state: "completed", text: "Handing over." })
    }),
    { config },
  ),
  30_000,
)

it.live("a turn that owes structured output goes on until it has it", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* (input) {
      const ctx = yield* setup(input)
      yield* ctx.llm.tool("finish", {})
      yield* ctx.llm.tool("StructuredOutput", { answer: 4 })
      const result = yield* ctx.ask("answer in JSON", {
        format: new SessionV1.OutputFormatJsonSchema({
          type: "json_schema",
          schema: { type: "object", properties: { answer: { type: "number" } }, required: ["answer"] },
          retryCount: 0,
        }),
      })
      expect(yield* ctx.llm.calls).toBe(2)
      expect(result.info).toMatchObject({ role: "assistant", structured: { answer: 4 } })
    }),
    { config },
  ),
  30_000,
)

for (const queued_prompts of ["next_step", "turn_end"] as const) {
  it.live(`a prompt that arrives while the ending call runs gets its own turn (queued_prompts: ${queued_prompts})`, () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* (input) {
        const ctx = yield* setup(input)
        const held = yield* gate
        yield* ctx.llm.tool("finish", { url: held.url })
        yield* ctx.llm.text("answering the second")
        const first = yield* ctx.ask("do the work").pipe(Effect.forkChild)
        yield* awaitWithTimeout(held.reached, "the ending call never started", "60 seconds")
        const messageID = MessageID.ascending()
        yield* ctx.ask("a second prompt", { messageID, noReply: true })
        yield* held.release
        yield* Fiber.join(first)

        // Stored without a wake, so only the running loop can have answered it.
        expect(yield* ctx.llm.calls).toBe(2)
        const steps = yield* ctx.steps
        expect(steps.map((step) => step.finish)).toEqual(["stop", "stop"])
        expect(steps[1]!.parentID).toBe(messageID)
        expect((yield* ctx.calls).map(TurnEnd.ended)).toEqual([true])
      }),
      { config: (url) => ({ ...config(url), ...(queued_prompts === "turn_end" && { queued_prompts }) }) },
    ),
    30_000,
  )
}

it.live("a call deferred by a pause ends the turn when unpause runs it", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* (input) {
      const ctx = yield* setup(input)
      const held = yield* gate
      yield* ctx.llm.push(reply().wait(fetch(held.url)).tool("finish", {}))
      const turn = yield* ctx.ask("do the work").pipe(Effect.forkChild)
      yield* awaitWithTimeout(ctx.llm.wait(1), "the first step never reached the model", "60 seconds")
      yield* ctx.prompt.pause({ sessionID: ctx.sessionID })
      yield* held.release
      yield* Fiber.join(turn)
      const [deferred] = yield* ctx.calls
      expect(SessionPause.isDeferred(deferred!)).toBe(true)

      yield* ctx.prompt.unpause({ sessionID: ctx.sessionID })
      // Joins the run the unpause started, or runs the deferred call itself.
      const result = yield* ctx.prompt.loop({ sessionID: ctx.sessionID })
      expect(result.info).toMatchObject({ role: "assistant", finish: "stop" })
      expect((yield* ctx.calls).map(TurnEnd.ended)).toEqual([true])
      expect(yield* ctx.llm.calls).toBe(1)
    }),
    { config },
  ),
  30_000,
)
