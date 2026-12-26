import { afterAll, beforeAll, expect, spyOn } from "bun:test"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Cause, Context, Deferred, Effect, Exit, Fiber, Logger } from "effect"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { MeridianRouting } from "@/provider/meridian-routing"
import { Provider } from "@/provider/provider"
import { AutoSwitch } from "@/session/auto-switch"
import type { Runner } from "@/effect/runner"
import { SessionID } from "@/session/schema"
import { SessionPause } from "@/session/pause"
import { Plugin } from "@/plugin"
import { SessionProcessor } from "@/session/processor"
import { SessionPrompt } from "@/session/prompt"
import { SessionRunState } from "@/session/run-state"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { WindDown } from "@/session/wind-down"
import { provideTmpdirServer } from "../fixture/fixture"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"
import { httpError, reply, TestLLMServer } from "../lib/llm-server"
import { testProviderConfig } from "../lib/test-provider"

const layer = (flags: Parameters<typeof RuntimeFlags.layer>[0] = {}) =>
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      SessionPrompt.node,
      SessionPause.node,
      SessionProcessor.node,
      SessionRunState.node,
      Plugin.node,
      SessionStatus.node,
      Session.node,
      Provider.node,
      SessionProjector.node,
      EventV2Bridge.node,
      CrossSpawnSpawner.node,
      LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] }),
    ]),
    [[RuntimeFlags.node, RuntimeFlags.layer({ pure: true, disableDefaultPlugins: true, experimentalEventSystem: true, ...flags })]],
  )
const it = testEffect(layer())
const native = testEffect(layer({ experimentalNativeLlm: true }))

const config = (url: string) => ({ ...testProviderConfig(url), model: "test/test-model" })
const { FINISH, CARRY_ON } = WindDown
const reminder = (text: string) => `<system-reminder>\\n${text}\\n</system-reminder>`
const command = { command: "true", description: "nothing" }

// The proof of who runs the session names the machine.
const machineId = "wind-down-test"
const before = process.env.VIBETERM_MACHINE_ID
beforeAll(() => { process.env.VIBETERM_MACHINE_ID = machineId })
afterAll(() => {
  if (before === undefined) delete process.env.VIBETERM_MACHINE_ID
  else process.env.VIBETERM_MACHINE_ID = before
})
const fence = { machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs: Number.MAX_SAFE_INTEGER } as const

const setup = Effect.fnUntraced(function* (llm: Context.Service.Shape<typeof TestLLMServer>, extra?: { parentID?: SessionID }) {
  const sessions = yield* Session.Service
  const prompt = yield* SessionPrompt.Service
  const status = yield* SessionStatus.Service
  const runs = yield* SessionRunState.Service
  const { id: sessionID } = yield* sessions.create({
    title: "Wind down",
    ...extra,
    permission: [{ permission: "*", pattern: "*", action: "allow" }],
  })
  return {
    llm,
    prompt,
    sessionID,
    status: status.get(sessionID),
    stored: sessions.messages({ sessionID }).pipe(Effect.orDie, Effect.map((messages) => JSON.stringify(messages))),
    // What each request told the model: the word, that it is taken back, or nothing.
    told: llm.inputs.pipe(Effect.map((inputs) => inputs.map(tells))),
    ask: (text: string, extra?: Partial<SessionPrompt.PromptInput>) =>
      prompt.prompt({ sessionID, agent: "build", parts: [{ type: "text", text }], ...extra }),
    // Sends a prompt into the running turn and goes on once it is stored.
    send: Effect.fnUntraced(function* (text: string, extra?: Partial<SessionPrompt.PromptInput>) {
      const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
      const answer = yield* prompt
        .prompt({ sessionID, agent: "build", parts: [{ type: "text", text }], ...extra }, admitted)
        .pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(admitted), "the prompt was never stored", "60 seconds")
      return answer
    }),
    target: runs.exactTarget(sessionID),
    // Asks the turn that runs now, or the one of `target`.
    windDown: (target?: Runner.ExactTarget) => Effect.gen(function* () {
      const running = target ?? (yield* runs.exactTarget(sessionID))
      if (!running) throw new Error("nothing runs")
      const asked = yield* prompt.windDown({
        sessionID, target: running, fence, source: { kind: "tool", tool: "scheduler" }, reason: "a slot is needed",
      })
      if (asked.kind === "refused") throw new Error(`refused: ${asked.code}`)
      return asked
    }),
    // The pause at the deadline of the wind down `at`.
    pauseFor: (at: number) =>
      prompt.pause({ sessionID, windDown: at }).pipe(
        Effect.as("paused"),
        Effect.catchTag("WindDownRefusedError", (error) => Effect.succeed(error.reason)),
      ),
  }
})

const tells = (request: unknown) => {
  const body = JSON.stringify(request)
  return [FINISH, CARRY_ON].filter((text) => body.includes(reminder(text)))
}

// Runs a turn whose first request waits, asks it to finish meanwhile, and lets it go on.
const askedInFirstStep = Effect.fnUntraced(function* (ctx: Effect.Success<ReturnType<typeof setup>>) {
  const gate = Promise.withResolvers<void>()
  yield* ctx.llm.push(reply().wait(gate.promise).tool("bash", command))
  const turn = yield* ctx.ask("do the work").pipe(Effect.forkChild)
  yield* awaitWithTimeout(ctx.llm.wait(1), "the first step never reached the model", "60 seconds")
  const asked = yield* ctx.windDown()
  return { turn, asked, release: Effect.sync(() => gate.resolve()) }
})

const held = () => {
  const gate = Promise.withResolvers<void>()
  return { wait: gate.promise, release: Effect.sync(() => gate.resolve()) }
}

it.live("the running turn is told once to finish, in its next request, and nothing of it is stored", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      expect(yield* ctx.target).toBeNull()

      const { turn, asked, release } = yield* askedInFirstStep(ctx)
      expect(asked).toMatchObject({ changed: true, windDown: { source: { kind: "tool", tool: "scheduler" }, reason: "a slot is needed" } })
      expect(yield* ctx.windDown()).toEqual({ ...asked, changed: false })
      expect(yield* ctx.status).toMatchObject({ type: "busy", windDown: asked.windDown })
      yield* llm.tool("bash", command)
      yield* llm.text("done")
      yield* release
      yield* Fiber.join(turn)

      expect(yield* ctx.told).toEqual([[], [FINISH], []])
      const last = (yield* llm.inputs)[1]!.messages
      expect(Array.isArray(last) && last.at(-1)).toMatchObject({ role: "user" })
      expect(yield* ctx.stored).not.toContain(FINISH)
      expect(yield* ctx.status).toEqual({ type: "idle" })
      expect(yield* ctx.target).toBeNull()

      // The turn it was about is over, so the next one hears nothing of it.
      yield* llm.text("hello")
      yield* ctx.ask("next", { unpause: true })
      expect((yield* ctx.told).at(-1)).toEqual([])
    }),
    { git: true, config },
  ),
)

it.live("a request that failed without output tells the model again", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const { turn, release } = yield* askedInFirstStep(ctx)
      yield* llm.push(httpError(503, { error: { message: "overloaded" } }), reply().tool("bash", command))
      yield* llm.text("done")
      yield* release
      yield* Fiber.join(turn)
      expect(yield* ctx.told).toEqual([[], [FINISH], [FINISH], []])
    }),
    { git: true, config },
  ),
)

it.live("a person's prompt cancels it: the model that was told is told to carry on, and the pause for it is refused", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const { turn, asked, release } = yield* askedInFirstStep(ctx)
      const second = held()
      yield* llm.push(reply().wait(second.wait).tool("bash", command), reply().tool("bash", command))
      yield* llm.text("done")
      yield* release
      yield* awaitWithTimeout(llm.wait(2), "the second step never reached the model", "60 seconds")

      // Another session's prompt cancels nothing.
      const other = yield* ctx.send("from another session")
      expect(yield* ctx.status).toMatchObject({ windDown: asked.windDown })
      const person = yield* ctx.send("keep going", { unpause: true })
      expect(yield* ctx.pauseFor(asked.windDown.at)).toBe("over")
      expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
      expect(yield* ctx.status).not.toHaveProperty("windDown")
      yield* second.release
      yield* Effect.all([Fiber.join(turn), Fiber.join(other), Fiber.join(person)])

      expect((yield* ctx.told).slice(0, 4)).toEqual([[], [FINISH], [CARRY_ON], []])
    }),
    { git: true, config },
  ),
)

it.live("one canceled before the model was told leaves no trace in the requests", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const { turn, release } = yield* askedInFirstStep(ctx)
      expect(yield* ctx.prompt.unpause({ sessionID: ctx.sessionID })).toMatchObject({ changed: true })
      yield* llm.text("done")
      yield* release
      yield* Fiber.join(turn)
      expect(yield* ctx.told).toEqual([[], []])
    }),
    { git: true, config },
  ),
)

it.live("one canceled while its request waits to be sent again is not sent again", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const events = yield* EventV2Bridge.Service
      const retrying = yield* Deferred.make<void>()
      const off = yield* events.listen((event) =>
        event.type === SessionStatus.Event.Status.type &&
        (event.data as { status: SessionStatus.Info }).status.type === "retry"
          ? Deferred.succeed(retrying, undefined).pipe(Effect.asVoid)
          : Effect.void,
      )
      yield* Effect.addFinalizer(() => off)
      const { turn, release } = yield* askedInFirstStep(ctx)
      yield* llm.push(httpError(503, { error: { message: "overloaded" } }), reply().tool("bash", command))
      yield* llm.text("done")
      yield* release
      yield* awaitWithTimeout(Deferred.await(retrying), "the refused request never waited", "60 seconds")
      expect(yield* ctx.prompt.unpause({ sessionID: ctx.sessionID })).toMatchObject({ changed: true })
      yield* Fiber.join(turn)
      // The refused request brought no answer, so there is nothing to take back either.
      expect(yield* ctx.told).toEqual([[], [FINISH], [], []])
    }),
    { git: true, config },
  ),
)

it.live("a model that was told is told to carry on, also when another wind down came and went meanwhile", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const { turn, asked, release } = yield* askedInFirstStep(ctx)
      const second = held()
      yield* llm.push(reply().wait(second.wait).tool("bash", command), reply().tool("bash", command))
      yield* llm.text("done")
      yield* release
      yield* awaitWithTimeout(llm.wait(2), "the second step never reached the model", "60 seconds")

      yield* ctx.prompt.unpause({ sessionID: ctx.sessionID })
      // Also within the same millisecond, the next one has a number of its own.
      const clock = spyOn(Date, "now").mockReturnValue(asked.windDown.at)
      const again = yield* ctx.windDown().pipe(Effect.ensuring(Effect.sync(() => clock.mockRestore())))
      expect(again.changed).toBe(true)
      expect(again.windDown.at).toBeGreaterThan(asked.windDown.at)
      // The first one was replaced, so its deadline counts for nothing.
      expect(yield* ctx.pauseFor(asked.windDown.at)).toBe("over")
      yield* ctx.prompt.unpause({ sessionID: ctx.sessionID })
      yield* second.release
      yield* Fiber.join(turn)
      expect(yield* ctx.told).toEqual([[], [FINISH], [CARRY_ON], []])
    }),
    { git: true, config },
  ),
)

for (const moment of ["the unpause has looked for a pause", "the pause has looked for its wind down"] as const)
  it.live(`an unpause wins over the pause for a wind down also when they cross after ${moment}`, () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const ctx = yield* setup(llm)
        const { turn, asked, release } = yield* askedInFirstStep(ctx)
        const pauses = yield* SessionPause.Service
        const { inherited, mutate } = pauses
        const deadline = ctx.pauseFor(asked.windDown.at).pipe(Effect.orDie)
        const unpause = ctx.prompt.unpause({ sessionID: ctx.sessionID }).pipe(Effect.orDie)
        const crossed = yield* Deferred.make<unknown>()
        let once = true
        const meanwhile = (work: Effect.Effect<unknown>) => Effect.suspend(() => {
          if (!once) return Effect.void
          once = false
          return work.pipe(Effect.flatMap((outcome) => Deferred.succeed(crossed, outcome)))
        })
        const spies = moment === "the unpause has looked for a pause"
          ? spyOn(pauses, "inherited").mockImplementation((...args) => meanwhile(deadline).pipe(Effect.andThen(inherited(...args))))
          : spyOn(pauses, "mutate").mockImplementation((input, change) => meanwhile(unpause).pipe(Effect.andThen(mutate(input, change))))
        yield* Effect.addFinalizer(() => Effect.sync(() => spies.mockRestore()))
        const late = moment === "the unpause has looked for a pause"
        const first = yield* late ? unpause : deadline
        const second = yield* Deferred.await(crossed)
        expect(late ? first : second).toMatchObject({ changed: true })
        expect(late ? second : first).toBe("over")
        expect(yield* pauses.get(ctx.sessionID)).toBeUndefined()
        yield* llm.text("done")
        yield* release
        yield* Fiber.join(turn)
      }),
      { git: true, config },
    ),
  )

it.live("an unpause that lifts the pause for a wind down before the turn stopped cancels that wind down too", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const { turn, asked, release } = yield* askedInFirstStep(ctx)
      const second = held()
      yield* llm.push(reply().wait(second.wait).tool("bash", command))
      yield* llm.text("done")
      yield* release
      yield* awaitWithTimeout(llm.wait(2), "the second step never reached the model", "60 seconds")
      expect(yield* ctx.pauseFor(asked.windDown.at)).toBe("paused")
      yield* ctx.prompt.unpause({ sessionID: ctx.sessionID })
      expect(yield* ctx.status).not.toHaveProperty("windDown")
      expect(yield* ctx.pauseFor(asked.windDown.at)).toBe("over")
      yield* second.release
      yield* Fiber.join(turn)
      expect(yield* ctx.told).toEqual([[], [FINISH], [CARRY_ON]])
    }),
    { git: true, config },
  ),
)

for (const end of ["ended by itself", "was stopped"] as const)
  it.live(`the deadline of a turn that ${end} does not pause the next one`, () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const ctx = yield* setup(llm)
        const { turn, asked, release } = yield* askedInFirstStep(ctx)
        if (end === "was stopped") yield* ctx.prompt.cancel(ctx.sessionID)
        else yield* llm.text("done")
        yield* release
        yield* Fiber.await(turn)
        expect(yield* ctx.pauseFor(asked.windDown.at)).toBe("over")

        const calls = yield* llm.calls
        const next = held()
        yield* llm.push(reply().wait(next.wait).text("hello").stop())
        const second = yield* ctx.ask("next").pipe(Effect.forkChild)
        yield* awaitWithTimeout(llm.wait(calls + 1), "the next turn never reached the model", "60 seconds")
        expect(yield* ctx.pauseFor(asked.windDown.at)).toBe("over")
        yield* next.release
        yield* Fiber.join(second)
        expect((yield* ctx.told).at(-1)).toEqual([])
        expect(yield* ctx.status).toEqual({ type: "idle" })
      }),
      { git: true, config },
    ),
  )

it.live("the deadline that comes while the turn is ending finds nothing left to pause", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const { turn, asked, release } = yield* askedInFirstStep(ctx)
      const processor = yield* SessionProcessor.Service
      const settle = processor.settle
      const outcomes: string[] = []
      // The run has looked for work for the last time and waits for its snapshots.
      const spy = spyOn(processor, "settle").mockImplementation((sessionID) =>
        (outcomes.length ? Effect.void : ctx.pauseFor(asked.windDown.at).pipe(
          Effect.orDie, Effect.map((outcome) => void outcomes.push(outcome)),
        )).pipe(Effect.andThen(settle(sessionID))))
      yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()))
      yield* llm.text("done")
      yield* release
      yield* Fiber.join(turn)
      expect(outcomes).toEqual(["over"])
      expect(yield* ctx.status).toEqual({ type: "idle" })
    }),
    { git: true, config },
  ),
)

it.live("only the turn that the caller names can be asked, with a proof of who runs the session", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const gate = held()
      yield* llm.push(reply().wait(gate.wait).text("done").stop())
      const turn = yield* ctx.ask("do the work").pipe(Effect.forkChild)
      yield* awaitWithTimeout(llm.wait(1), "the turn never reached the model", "60 seconds")
      const target = (yield* ctx.target)!
      const ask = (changed: object) => ctx.prompt.windDown({ sessionID: ctx.sessionID, target, fence, ...changed })
      expect(yield* ask({ target: { ...target, admissionID: "another" } })).toEqual({ kind: "refused", code: "stale" })
      expect(yield* ask({ fence: { ...fence, machineId: "another" } })).toEqual({ kind: "refused", code: "wrong-home" })
      expect(yield* ask({ fence: { ...fence, deadlineMs: 1 } })).toEqual({ kind: "refused", code: "expired" })
      expect(yield* ctx.status).not.toHaveProperty("windDown")
      yield* gate.release
      yield* Fiber.join(turn)
      expect(yield* ask({})).toEqual({ kind: "refused", code: "stale" })
    }),
    { git: true, config },
  ),
)

it.live("a wind down is over as soon as somebody stops the turn, before anything has settled", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const { turn, asked } = yield* askedInFirstStep(ctx)
      const pauses = yield* SessionPause.Service
      const supersede = pauses.supersede
      const outcomes: string[] = []
      // The first thing a Stop does that takes time. The run goes on until later.
      const spy = spyOn(pauses, "supersede").mockImplementation((sessionID) =>
        ctx.pauseFor(asked.windDown.at).pipe(
          Effect.orDie, Effect.map((outcome) => void outcomes.push(outcome)), Effect.andThen(supersede(sessionID))))
      yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()))
      yield* ctx.prompt.cancel(ctx.sessionID)
      yield* Fiber.await(turn)
      expect(outcomes).toEqual(["over"])
      expect(yield* pauses.get(ctx.sessionID)).toBeUndefined()
    }),
    { git: true, config },
  ),
)

it.live("a turn that somebody is stopping takes no new wind down", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const { turn } = yield* askedInFirstStep(ctx)
      const target = (yield* ctx.target)!
      const status = yield* SessionStatus.Service
      const setWindDown = status.setWindDown
      const answers: unknown[] = []
      // The Stop has taken the wind down away and says so. The runner has not heard of the Stop yet.
      const spy = spyOn(status, "setWindDown").mockImplementation((sessionID, windDown) =>
        Effect.gen(function* () {
          yield* setWindDown(sessionID, windDown)
          if (windDown || answers.length) return
          expect(yield* ctx.target).toEqual(target)
          answers.push("asking")
          const asked = yield* ctx.prompt.windDown({ sessionID, target, fence }).pipe(Effect.orDie)
          answers.push(asked)
          if (asked.kind === "accepted") answers.push(yield* ctx.pauseFor(asked.windDown.at).pipe(Effect.orDie))
        }))
      yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()))
      yield* ctx.prompt.cancel(ctx.sessionID)
      yield* Fiber.await(turn)
      expect(answers).toEqual(["asking", { kind: "refused", code: "stale" }])
      expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
    }),
    { git: true, config },
  ),
)

it.live("a Stop without a wind down ends the turn that has taken over while it was on its way", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const first = held()
      yield* llm.push(reply().wait(first.wait).text("first answer").stop())
      const turn = yield* ctx.ask("first").pipe(Effect.forkChild)
      yield* awaitWithTimeout(llm.wait(1), "the first turn never reached the model", "60 seconds")
      yield* llm.push(reply().wait(new Promise(() => {})).text("never said").stop())

      // The Stop has marked the first turn and is not at the runner yet when that turn ends and the next one starts.
      const pauses = yield* SessionPause.Service
      const supersede = pauses.supersede
      const reached: string[] = []
      let next: Effect.Success<ReturnType<typeof ctx.send>> | undefined
      const spy = spyOn(pauses, "supersede").mockImplementation((sessionID) =>
        Effect.gen(function* () {
          if (reached.length) return yield* supersede(sessionID)
          reached.push("stopping")
          yield* first.release
          yield* Fiber.await(turn)
          reached.push("first ended")
          next = yield* ctx.ask("second").pipe(Effect.forkDetach)
          yield* awaitWithTimeout(llm.wait(2), "the second turn never reached the model", "60 seconds").pipe(Effect.orDie)
          reached.push("second runs")
          return yield* supersede(sessionID)
        }))
      yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()))
      yield* ctx.prompt.cancel(ctx.sessionID)
      expect(reached).toEqual(["stopping", "first ended", "second runs"])
      yield* awaitWithTimeout(Fiber.await(next!), "the second turn outlived the Stop", "60 seconds")

      const answers = (yield* (yield* Session.Service).messages({ sessionID: ctx.sessionID })).flatMap(({ info, parts }) =>
        info.role === "assistant"
          ? [{ text: parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""), error: info.error?.name }]
          : [])
      expect(answers).toEqual([
        { text: "first answer", error: undefined },
        { text: "", error: "MessageAbortedError" },
      ])
      expect(yield* ctx.status).toEqual({ type: "idle" })
      yield* llm.text("third answer")
      yield* ctx.ask("third")
      expect(yield* llm.calls).toBe(3)
    }),
    { git: true, config },
  ),
)

it.live("a wind down is over as soon as an exact abort has claimed the turn", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const processor = yield* SessionProcessor.Service
      const settle = processor.settle
      const reached = yield* Deferred.make<void>()
      const gate = yield* Deferred.make<void>()
      // The run is stopped, but still there: it waits for its snapshots.
      const spy = spyOn(processor, "settle").mockImplementation((sessionID) =>
        Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(gate)), Effect.andThen(settle(sessionID))))
      yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()))
      const { turn, asked } = yield* askedInFirstStep(ctx)
      const target = (yield* ctx.target)!
      expect(yield* (yield* SessionRunState.Service).exactAbort(ctx.sessionID, target, fence)).toEqual({ kind: "accepted" })
      yield* awaitWithTimeout(Deferred.await(reached), "the run never ended", "60 seconds")
      expect(yield* ctx.pauseFor(asked.windDown.at)).toBe("over")
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.await(turn)
      expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
    }),
    { git: true, config },
  ),
)

it.live("a wind down is over as soon as the loop has found its turn finished", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const fork = Effect.runForkWith(yield* Effect.context<never>())
      const late: Fiber.Fiber<string, unknown>[] = []
      let at = 0
      // The loop says so before it leaves, and has not waited for anything since it decided.
      const watch = Logger.make(({ message }) => {
        if (String(message).includes("exiting loop") && !late.length) late.push(fork(ctx.pauseFor(at)))
      })
      const { turn, asked, release } = yield* askedInFirstStep(ctx).pipe(Effect.provide(Logger.layer([watch])))
      at = asked.windDown.at
      yield* llm.text("done")
      yield* release
      yield* Fiber.join(turn)
      expect(yield* Effect.forEach(late, (fiber) => Fiber.join(fiber))).toEqual(["over"])
      expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
    }),
    { git: true, config },
  ),
)

it.live("one canceled while its request is being prepared is not sent", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const { turn, release } = yield* askedInFirstStep(ctx)
      const plugin = yield* Plugin.Service
      const trigger = plugin.trigger
      const spy = spyOn(plugin, "trigger").mockImplementation((name, about, output) =>
        name === "chat.headers"
          ? ctx.prompt.unpause({ sessionID: ctx.sessionID }).pipe(Effect.orDie, Effect.andThen(trigger(name, about, output)))
          : trigger(name, about, output))
      yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()))
      yield* llm.text("done")
      yield* release
      yield* Fiber.join(turn)
      expect(yield* ctx.told).toEqual([[], []])
    }),
    { git: true, config },
  ),
)

it.live("an unpause that the database refuses leaves the wind down in place", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const { turn, asked, release } = yield* askedInFirstStep(ctx)
      const pauses = yield* SessionPause.Service
      const mutate = pauses.mutate
      const spy = spyOn(pauses, "mutate").mockImplementation((input, change) =>
        mutate(input, (current) => change(current).pipe(Effect.andThen(Effect.die(new Error("SQLiteError: database is locked"))))))
      yield* ctx.prompt.unpause({ sessionID: ctx.sessionID }).pipe(
        Effect.exit, Effect.ensuring(Effect.sync(() => spy.mockRestore())))
      expect(yield* ctx.status).toMatchObject({ windDown: asked.windDown })
      expect(yield* ctx.pauseFor(asked.windDown.at)).toBe("paused")
      yield* llm.text("done")
      yield* release
      yield* Fiber.join(turn)
    }),
    { git: true, config },
  ),
)

it.live("a subagent whose pause another engine ended while it waited here is told to carry on", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const sessions = yield* Session.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const ctx = yield* setup(llm, { parentID: parent.id })
      const { turn, release } = yield* askedInFirstStep(ctx)
      const second = held()
      yield* llm.push(reply().wait(second.wait).tool("bash", command))
      yield* llm.text("done")
      yield* release
      yield* awaitWithTimeout(llm.wait(2), "the second step never reached the model", "60 seconds")
      const pauses = yield* SessionPause.Service
      yield* ctx.prompt.pause({ sessionID: parent.id })
      yield* second.release
      yield* pollWithTimeout(
        pauses.get(ctx.sessionID).pipe(Effect.map((pause) => (pause?.waiter ? true : undefined))), "it never waited", "60 seconds")
      yield* sessions.setMetadata({ sessionID: ctx.sessionID, metadata: { ...(yield* sessions.get(ctx.sessionID)).metadata, pause: null } })
      yield* Fiber.join(turn)
      expect(yield* ctx.told).toEqual([[], [FINISH], [CARRY_ON]])
      expect(yield* ctx.status).not.toHaveProperty("windDown")
    }),
    { git: true, config },
  ),
)

it.live("a pause for a wind down this engine never heard of is refused, also on a session already paused", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      expect(yield* ctx.pauseFor(1)).toBe("unknown")
      expect(yield* (yield* SessionPause.Service).get(ctx.sessionID)).toBeUndefined()
      yield* ctx.prompt.pause({ sessionID: ctx.sessionID })
      expect(yield* ctx.pauseFor(1)).toBe("unknown")
    }),
    { git: true, config },
  ),
)

it.live("a turn that a pause cut after the model was told carries on after the unpause, and is told so once", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const { turn, asked, release } = yield* askedInFirstStep(ctx)
      const second = held()
      yield* llm.push(reply().wait(second.wait).tool("bash", command))
      yield* release
      yield* awaitWithTimeout(llm.wait(2), "the second step never reached the model", "60 seconds")
      // It is the pause of whoever asked the turn to finish, whatever its caller says.
      expect(yield* ctx.prompt.pause({ sessionID: ctx.sessionID, windDown: asked.windDown.at, reason: "late" })).toMatchObject({
        changed: true, pause: { source: asked.windDown.source, reason: "a slot is needed" },
      })
      yield* second.release
      yield* Fiber.join(turn)
      expect(yield* ctx.status).toMatchObject({ type: "idle", paused: { state: "paused" } })
      expect(yield* ctx.status).not.toHaveProperty("windDown")

      yield* llm.tool("bash", command)
      yield* llm.text("done")
      yield* ctx.prompt.unpause({ sessionID: ctx.sessionID })
      yield* awaitWithTimeout(llm.wait(4), "the turn never went on", "60 seconds")
      expect(yield* ctx.told).toEqual([[], [FINISH], [CARRY_ON], []])
    }),
    { git: true, config },
  ),
)

it.live("what a cut turn still has to be told survives another wind down that comes and goes before its next request", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const { turn, asked, release } = yield* askedInFirstStep(ctx)
      const second = held()
      yield* llm.push(reply().wait(second.wait).tool("bash", command))
      yield* release
      yield* awaitWithTimeout(llm.wait(2), "the second step never reached the model", "60 seconds")
      expect(yield* ctx.pauseFor(asked.windDown.at)).toBe("paused")
      yield* second.release
      yield* Fiber.join(turn)

      const plugin = yield* Plugin.Service
      const trigger = plugin.trigger
      let once = true
      const spy = spyOn(plugin, "trigger").mockImplementation((name, about, output) => {
        if (name !== "chat.headers" || !once) return trigger(name, about, output)
        once = false
        return ctx.windDown().pipe(
          Effect.andThen(ctx.prompt.unpause({ sessionID: ctx.sessionID })), Effect.orDie, Effect.andThen(trigger(name, about, output)))
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()))
      yield* llm.text("done")
      yield* ctx.prompt.unpause({ sessionID: ctx.sessionID })
      yield* awaitWithTimeout(llm.wait(3), "the turn never went on", "60 seconds")
      expect(once).toBe(false)
      expect(yield* ctx.told).toEqual([[], [FINISH], [CARRY_ON]])
    }),
    { git: true, config },
  ),
)

native.live("a turn on the native LLM runtime cannot be asked, and its model is told nothing", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const ctx = yield* setup(llm)
      const gate = held()
      yield* llm.push(reply().wait(gate.wait).tool("bash", command))
      yield* llm.text("done")
      const turn = yield* ctx.ask("do the work").pipe(Effect.forkChild)
      yield* awaitWithTimeout(llm.wait(1), "the turn never reached the model", "60 seconds")
      expect(yield* ctx.prompt.windDown({ sessionID: ctx.sessionID, target: (yield* ctx.target)!, fence }))
        .toEqual({ kind: "refused", code: "unsupported" })
      expect(yield* ctx.status).not.toHaveProperty("windDown")
      yield* gate.release
      yield* Fiber.join(turn)
      expect(yield* ctx.told).toEqual([[], []])
    }),
    { git: true, config },
  ),
)

it.live("a correction that a model is still owed is remembered, however many other sessions are asked since", () =>
  provideTmpdirServer(Effect.fnUntraced(function* () {
    const running = new Map<SessionID, { ending?: boolean }>()
    const windDowns = WindDown.make(yield* SessionStatus.Service, (sessionID) => running.get(sessionID))
    const source = { kind: "api" } as const
    const ask = () => {
      const sessionID = SessionID.descending()
      const run = {}
      running.set(sessionID, run)
      const { windDown } = windDowns.start(sessionID, { source })!
      // A pause cut it.
      return { sessionID, at: windDown.at, end: Effect.suspend(() => windDowns.runEnded(sessionID, run, true)) }
    }
    const cut = ask()
    const reminder = windDowns.reminder(cut.sessionID)
    expect(reminder.take()).toContain(FINISH)
    reminder.answered()
    const forgotten = ask()
    const live = ask()
    yield* cut.end
    yield* forgotten.end
    for (let i = 0; i < 1_100; i++) {
      yield* ask().end
    }
    expect(windDowns.reminder(cut.sessionID).take()).toContain(CARRY_ON)
    expect(yield* windDowns.named(live.sessionID, live.at)).toMatchObject({ at: live.at })
    expect(yield* windDowns.named(forgotten.sessionID, forgotten.at).pipe(Effect.flip)).toMatchObject({ reason: "unknown" })
  }), { git: true, config }),
)

it.live("a rolled-back cancel does not bring back a wind down that another one has replaced since", () =>
  provideTmpdirServer(Effect.fnUntraced(function* () {
    const { db } = yield* Database.Service
    const sessionID = SessionID.descending()
    const run = {}
    const windDowns = WindDown.make(yield* SessionStatus.Service, () => run)
    const source = { kind: "api" } as const
    const { windDown: first } = windDowns.start(sessionID, { source })!
    const refused = yield* DatabaseTransaction.batch(db, Effect.gen(function* () {
      expect(yield* windDowns.cancel(sessionID)).toBe(true)
      const { windDown: second } = windDowns.start(sessionID, { source })!
      yield* windDowns.stop(sessionID, first.at)
      expect(yield* windDowns.named(sessionID, second.at)).toEqual(second)
      yield* windDowns.stop(sessionID, second.at)
      return yield* Effect.die("refused")
    })).pipe(Effect.exit)
    expect(Exit.isFailure(refused) && Cause.squash(refused.cause)).toBe("refused")
    expect(yield* windDowns.named(sessionID, first.at).pipe(Effect.flip)).toMatchObject({ reason: "over" })
  }), { git: true, config }),
)

it.live("the model is still told when the refused step moves to the other provider", () =>
  Effect.gen(function* () {
    const llm = yield* TestLLMServer
    const source = { agent: "build", providerID: "anthropic", modelID: "claude-opus-5-5", variant: "high" }
    const target = { agent: "build", providerID: "openai", modelID: "gpt-6.2-sol", variant: "xhigh" }
    const first = held()
    const reached = held()
    const claude: string[][] = []
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          idleTimeout: 0,
          async fetch(request) {
            const url = new URL(request.url)
            if (url.pathname === "/profiles/route-availability") {
              const queried = url.searchParams.get("provider") === "claude" ? source : target
              return Response.json({
                version: 1,
                provider: queried === source ? "claude" : "chatgpt",
                model: queried.modelID,
                variant: queried.variant,
                available: queried === target,
                observed_at: Date.now(),
                routable_allotment: 1,
              })
            }
            if (url.pathname === "/v1/responses") return fetch(new Request(new URL(url.pathname, llm.url), request))
            if (url.pathname !== "/v1/messages") return new Response(null, { status: 404 })
            claude.push(tells(await request.json()))
            if (claude.length === 1) {
              await Effect.runPromise(reached.release)
              await first.wait
              const events = [
                { type: "message_start", message: { id: "msg_source", type: "message", role: "assistant", model: source.modelID,
                  content: [], usage: { input_tokens: 10, output_tokens: 0 }, stop_reason: null } },
                { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "bash", input: {} } },
                { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(command) } },
                { type: "content_block_stop", index: 0 },
                { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } },
                { type: "message_stop" },
              ]
              return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
                headers: { "content-type": "text/event-stream" },
              })
            }
            return Response.json(
              {
                type: "error",
                error: {
                  type: "rate_limit_error",
                  code: "no_routable_account",
                  message: "No routable Claude account: fixture",
                  request_id: request.headers.get("x-request-id"),
                  route_refusal: { version: 1, phase: "before_inference", sent: false, provider: "claude", model: source.modelID,
                    reason: "quota_exhausted" },
                },
              },
              { status: 429 },
            )
          },
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    )
    const options = { apiKey: "fixture-key", baseURL: new URL("/v1", server.url).href }
    const model = { reasoning: true, tool_call: true, limit: { context: 256_000, output: 10_000 } }
    yield* provideTmpdirServer(
      Effect.fnUntraced(function* () {
        const ctx = yield* setup(llm)
        const providers = yield* Provider.Service
        const turn = yield* ctx
          .ask("do the work", {
            model: { providerID: ProviderV2.ID.make(source.providerID), modelID: ModelV2.ID.make(source.modelID) },
            variant: source.variant,
          })
          .pipe(
            Effect.provideService(AutoSwitch.Owner, () => ctx.sessionID),
            Effect.provideService(AutoSwitch.Providers, providers),
            Effect.provideService(AutoSwitch.Policy, () => ({
              enabled: true, reason: "default-on", alternates: [target], policyRevision: "test-1",
            })),
            Effect.provideService(MeridianRouting.Trust, {
              claudeInferenceURL: new URL("/v1/messages", server.url).href,
              chatgptAvailabilityURL: new URL("/profiles/route-availability", server.url).href,
              availabilityTimeoutMs: 60_000,
            }),
            Effect.forkChild,
          )
        yield* awaitWithTimeout(Effect.promise(() => reached.wait), "the first step never reached Claude", "60 seconds")
        yield* ctx.windDown()
        yield* llm.tool("bash", command)
        yield* llm.text("done")
        yield* first.release
        expect((yield* Fiber.join(turn)).info).toMatchObject({ providerID: target.providerID, finish: "stop" })
        expect(claude).toEqual([[], [FINISH]])
        expect(yield* ctx.told).toEqual([[FINISH], []])
      }),
      {
        git: true,
        config: () => ({
          formatter: false,
          lsp: false,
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
              models: { [target.modelID]: { ...model, name: target.modelID, variants: { xhigh: { reasoningEffort: "xhigh" } } } },
            },
          },
        }),
      },
    )
  }),
)
