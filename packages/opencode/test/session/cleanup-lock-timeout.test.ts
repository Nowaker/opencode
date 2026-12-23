import { expect } from "bun:test"
import { join } from "node:path"
import { Cause, Clock, Deferred, Effect, Exit, Fiber, Layer, Logger, Option, Stream, Tracer } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { LLMEvent } from "@opencode-ai/llm"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { InstanceBootstrap } from "@/project/bootstrap-service"
import { InstanceStore } from "@/project/instance-store"
import { Provider } from "@/provider/provider"
import { LLM } from "@/session/llm"
import { MessageV2 } from "@/session/message-v2"
import { SessionProcessor } from "@/session/processor"
import { MessageID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionSummary } from "@/session/summary"
import { provideInstance, tmpdirScoped } from "../fixture/fixture"
import { awaitWithTimeout, testEffect } from "../lib/effect"
import { TestLLMServer } from "../lib/llm-server"

const it = testEffect(Layer.mergeAll(TestLLMServer.layer, LayerNode.compile(CrossSpawnSpawner.node)))
const root = LayerNode.group([
  Database.node,
  InstanceStore.node,
  Provider.node,
  Session.node,
  SessionProjector.node,
  SessionProcessor.node,
])

// Another process takes SQLite's writer as the step's cleanup starts and keeps it past the transaction's 60 s
// acquire budget. The budget is spent on a shifted clock: each acquire backoff taken while the writer is held
// moves time on by a minute, so the timeout is SQLite's own SQLITE_BUSY, reached without waiting. In "stop" the
// retried write then waits for the writer until it is released, and the run is stopped while it waits.
const titles = {
  release: "a step's completion write outlasts the acquire budget and lands once the writer is released",
  never: "a completion write that never gets the writer is logged and does not end the run",
  open: "text, reasoning and a tool call left open are closed with the step once the writer is released",
  stop: "Stop ends a run whose completion write waits for another process's SQLite writer",
}
for (const mode of ["release", "open", "never", "stop"] as const) {
  it.live(
    titles[mode],
    () =>
      Effect.gen(function* () {
        const llm = yield* TestLLMServer
        const ref = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test-model") }
        const dir = yield* tmpdirScoped({
          config: {
            snapshot: false,
            enabled_providers: [ref.providerID],
            provider: {
              [ref.providerID]: {
                npm: "@ai-sdk/openai-compatible",
                options: { apiKey: "fixture-only", baseURL: llm.url },
                models: { [ref.modelID]: { name: "Test Model", limit: { context: 100_000, output: 1000 } } },
              },
            },
          },
        })
        const filename = join(dir, "cleanup-lock.sqlite")
        const env = LayerNode.compile(root, [
          [Database.node, Database.layerFromPath(filename)],
          [InstanceStore.bootstrapNode, Layer.succeed(InstanceBootstrap.Service, { run: Effect.void })],
          [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true, pure: true, disableDefaultPlugins: true })],
          [SessionSummary.node, Layer.mock(SessionSummary.Service, { summarize: () => Effect.void })],
          ...(mode === "open" ? [[LLM.node, Layer.mock(LLM.Service, { stream: () => interrupted })] as const] : []),
        ])

        yield* Effect.gen(function* () {
          const { db } = yield* Database.Service
          yield* db.run("PRAGMA busy_timeout = 0")
          const { Database: SqliteDatabase } = yield* Effect.promise(() => import("bun:sqlite"))
          const holder = yield* Effect.acquireRelease(
            Effect.sync(() => new SqliteDatabase(filename, { create: false })),
            (holder) => Effect.sync(() => {
              if (holder.inTransaction) holder.exec("ROLLBACK")
              holder.close()
            }),
          )
          const session = yield* Session.Service
          const provider = yield* Provider.Service
          const processors = yield* SessionProcessor.Service
          const chat = yield* session.create()
          const user: SessionV1.User = {
            id: MessageID.ascending(), sessionID: chat.id, role: "user",
            agent: "build", model: ref, time: { created: Date.now() },
          }
          yield* session.updateMessage(user)
          const assistant: SessionV1.Assistant = {
            id: MessageID.ascending(), sessionID: chat.id, parentID: user.id,
            role: "assistant", agent: "build", mode: "build", path: { cwd: dir, root: dir },
            ...ref, time: { created: Date.now() }, cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          }
          yield* session.updateMessage(assistant)
          const model = yield* provider.getModel(ref.providerID, ref.modelID)
          const handle = yield* processors.create({ assistantMessage: assistant, sessionID: chat.id, model })
          const completed = () =>
            holder.query<{ readonly completed: number | null }, [string]>(
              "SELECT json_extract(data, '$.time.completed') AS completed FROM message WHERE id = ?",
            ).get(assistant.id)?.completed ?? null

          const tracer = yield* Effect.tracer
          const clock = yield* Clock.Clock
          const retrying = yield* Deferred.make<void>()
          const unlocked = yield* Deferred.make<void>()
          const logs: unknown[] = []
          let shift = 0
          let exhausted = 0
          const now = () => clock.currentTimeMillisUnsafe() + shift
          yield* llm.text("done")
          const run = yield* handle.process({
            user, sessionID: chat.id, model,
            agent: { name: "build", mode: "primary", options: {}, permission: [] },
            system: [], messages: [{ role: "user", content: "Say done" }], tools: {},
          }).pipe(
            Effect.withTracer(Tracer.make({
              span(options) {
                if (options.name === "SessionProcessor.cleanup" && !holder.inTransaction) holder.exec("BEGIN IMMEDIATE")
                return tracer.span(options)
              },
              context: tracer.context,
            })),
            Effect.provideService(Clock.Clock, {
              currentTimeMillis: Effect.sync(now),
              currentTimeNanos: Effect.sync(() => BigInt(now()) * 1_000_000n),
              currentTimeMillisUnsafe: now,
              currentTimeNanosUnsafe: () => BigInt(now()) * 1_000_000n,
              sleep: (duration) => Effect.currentSpan.pipe(Effect.matchEffect({
                onFailure: () => clock.sleep(duration),
                onSuccess: (span) => {
                  if (!holder.inTransaction) return clock.sleep(duration)
                  const names = spanNames(span)
                  if (names.some((name) => WRITES.has(name))) {
                    exhausted++
                    if (mode === "stop" && exhausted > 1)
                      return Deferred.succeed(retrying, undefined).pipe(Effect.andThen(Deferred.await(unlocked)))
                    shift += 60_000
                    return Effect.void
                  }
                  // Before a write gave up there is no retry to wait for: this is cleanup's short wait for an open tool call.
                  if (exhausted === 0 || !names.includes("SessionProcessor.cleanup")) return clock.sleep(duration)
                  if (mode !== "release" && mode !== "open") return Effect.void
                  return Deferred.succeed(retrying, undefined).pipe(Effect.andThen(Deferred.await(unlocked)))
                },
              })),
            }),
            Effect.provide(Logger.layer([Logger.make<unknown, void>((options) => logs.push(options.message))])),
            Effect.forkScoped,
          )

          // A failed assertion must not leave the run waiting for the writer: the scope waits for the run to end.
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              if (holder.inTransaction) holder.exec("ROLLBACK")
            }).pipe(Effect.andThen(Deferred.succeed(unlocked, undefined))),
          )

          if (mode === "stop") {
            yield* awaitWithTimeout(Deferred.await(retrying), "the retried completion write never waited for the writer")
            yield* awaitWithTimeout(Fiber.interrupt(run), "Stop waited for the other process's SQLite writer")
            const exit = yield* Fiber.await(run)
            expect(holder.inTransaction).toBe(true)
            expect(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)).toBe(true)
            expect(completed()).toBeNull()
            return
          }

          if (mode === "never") {
            const exit = yield* awaitWithTimeout(Fiber.await(run), "processor never returned")
            expect(Exit.isSuccess(exit) ? exit.value : Exit.isSuccess(exit)).toBe("continue")
            expect(completed()).toBeNull()
            expect(exhausted).toBeGreaterThan(1)
            expect(logs.some((entry) => Array.isArray(entry) && entry[0] === "step completion not recorded")).toBe(true)
            return
          }

          const outcome = yield* awaitWithTimeout(
            Effect.raceFirst(
              Deferred.await(retrying).pipe(Effect.as("retrying" as const)),
              Fiber.await(run).pipe(Effect.as("ended" as const)),
            ),
            "cleanup neither retried nor ended",
          )
          expect(outcome).toBe("retrying")
          expect(exhausted).toBeGreaterThan(0)
          expect(completed()).toBeNull()
          expect(run.pollUnsafe()).toBeUndefined()
          holder.exec("ROLLBACK")
          yield* Deferred.succeed(unlocked, undefined)

          const exit = yield* awaitWithTimeout(Fiber.await(run), "processor did not finish after the writer was released")
          if (mode === "open") {
            expect(Exit.isSuccess(exit) ? exit.value : Exit.isSuccess(exit)).toBe("stop")
            expect(completed()).toBe(handle.message.time.completed ?? -1)
            const parts = (yield* session.messages({ sessionID: chat.id })).find((msg) => msg.info.id === assistant.id)?.parts
            const part = <T extends SessionV1.Part["type"]>(type: T) =>
              parts?.find((item): item is Extract<SessionV1.Part, { type: T }> => item.type === type)
            expect(part("text")).toMatchObject({ text: "half an answer", time: { end: expect.any(Number) } })
            expect(part("reasoning")).toMatchObject({ text: "half a thought", time: { end: expect.any(Number) } })
            expect(part("tool")?.state).toMatchObject({ status: "error", error: MessageV2.INTERRUPTED_CALL, input: { value: 1 } })
            return
          }
          expect(Exit.isSuccess(exit) ? exit.value : Exit.isSuccess(exit)).toBe("continue")
          expect(handle.message.finish).toBe("stop")
          expect(completed()).toBe(handle.message.time.completed ?? -1)
        }).pipe(Effect.scoped, provideInstance(dir), Effect.provide(env))
      }),
  )
}

// Where cleanup waits for the writer, as opposed to the backoff between two of its attempts.
const WRITES = new Set(["Session.updatePart", "Session.updateMessage", "SessionProcessor.closeStep"])

// A model stream that breaks off while everything it started is still open.
const interrupted = Stream.concat(
  Stream.make(
    LLMEvent.reasoningStart({ id: "thought" }),
    LLMEvent.reasoningDelta({ id: "thought", text: "half a thought" }),
    LLMEvent.textStart({ id: "answer" }),
    LLMEvent.textDelta({ id: "answer", text: "half an answer" }),
    LLMEvent.toolInputStart({ id: "call", name: "lookup" }),
    LLMEvent.toolCall({ id: "call", name: "lookup", input: { value: 1 } }),
  ),
  Stream.fail(new Error("the stream broke off")),
)

function spanNames(span: Tracer.AnySpan) {
  const names: string[] = []
  for (let current: Tracer.AnySpan | undefined = span; current?._tag === "Span"; ) {
    names.push(current.name)
    current = Option.getOrUndefined(current.parent)
  }
  return names
}
