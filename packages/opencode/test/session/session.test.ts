import { describe, expect } from "bun:test"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { EventV2 } from "@opencode-ai/core/event"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Context, Deferred, Effect, Exit, Layer, Option } from "effect"
import { Session as SessionNs } from "@/session/session"
import { LiveEvents } from "@/session/live-events"
import type { MessageHistoryState } from "@/session/message-history-state"
import { MessageV2 } from "../../src/session/message-v2"
import { MessageID, PartID, type SessionID } from "../../src/session/schema"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { provideInstance, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { GlobalBus } from "@/bus/global"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { InstanceStore } from "@/project/instance-store"
import { InstanceBootstrap } from "@/project/bootstrap"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Database } from "@opencode-ai/core/database/database"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { eq, inArray } from "drizzle-orm"

const root = LayerNode.group([
  SessionNs.node,
  Database.node,
  EventV2Bridge.node,
  SessionProjector.node,
  CrossSpawnSpawner.node,
  InstanceStore.node,
])
const replacements = [
  [RuntimeFlags.node, RuntimeFlags.layer({ experimentalWorkspaces: false })],
  [InstanceBootstrap.node, Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))],
] as const
const it = testEffect(AppNodeBuilder.build(root, replacements))
const BeforeRemovalGuard = Context.Reference<Effect.Effect<void> | undefined>("test/BeforeRemovalGuard", {
  defaultValue: () => undefined,
})
const deletion = testEffect(AppNodeBuilder.build(root, [
  ...replacements,
  [LiveEvents.node, LayerNode.make({
    service: LiveEvents.Service,
    layer: Layer.effect(LiveEvents.Service, Effect.gen(function* () {
      const live = yield* LiveEvents.Service
      const guard: LiveEvents.Interface["guard"] = (id, work) => live.guard(id, Effect.gen(function* () {
        const before = yield* BeforeRemovalGuard
        if (!before) return yield* work
        return yield* Effect.andThen(before, work).pipe(Effect.provideService(BeforeRemovalGuard, undefined))
      }))
      return LiveEvents.Service.of({ ...live, guard })
    })).pipe(Layer.provide(LiveEvents.layer)),
    deps: [],
  })],
]))
const concurrent = testEffect(
  AppNodeBuilder.build(root, [
    ...replacements,
    [EventV2Bridge.node, LayerNode.make({
      service: EventV2Bridge.Service,
      layer: Layer.effect(EventV2Bridge.Service, Effect.gen(function* () {
        const events = yield* EventV2.Service
        return EventV2Bridge.Service.of({
          ...events,
          publish: (definition, data, options) => Effect.yieldNow.pipe(
            Effect.andThen(events.publish(definition, data, options)),
          ),
        })
      })),
      deps: [EventV2.node],
    })],
  ]),
)

const awaitDeferred = <T>(deferred: Deferred.Deferred<T>, message: string) =>
  Effect.race(
    Deferred.await(deferred),
    Effect.sleep("2 seconds").pipe(Effect.flatMap(() => Effect.fail(new Error(message)))),
  )

const remove = (id: SessionID) => SessionNs.use.remove(id)

describe("session.created event", () => {
  it.instance("should emit session.created event when session is created", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const events = yield* EventV2Bridge.Service
      const received = yield* Deferred.make<SessionNs.Info>()

      const unsub = yield* events.listen((event) => {
        if (event.type === SessionNs.Event.Created.type)
          Deferred.doneUnsafe(
            received,
            Effect.succeed((event.data as typeof SessionNs.Event.Created.data.Type).info as SessionNs.Info),
          )
        return Effect.void
      })
      yield* Effect.addFinalizer(() => unsub)

      const info = yield* session.create({})
      const receivedInfo = yield* awaitDeferred(received, "timed out waiting for session.created")

      expect(receivedInfo.id).toBe(info.id)
      expect(receivedInfo.projectID).toBe(info.projectID)
      expect(receivedInfo.directory).toBe(info.directory)
      expect(receivedInfo.path).toBe(info.path)
      expect(receivedInfo.title).toBe(info.title)

      yield* session.remove(info.id)
    }),
  )

  it.instance("session.created event should be emitted before session.updated", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const source = yield* EventV2Bridge.Service
      const events: string[] = []
      const received = yield* Deferred.make<string[]>()
      const push = (event: string) => {
        events.push(event)
        if (events.includes("created") && events.includes("updated")) {
          Deferred.doneUnsafe(received, Effect.succeed(events))
        }
      }

      const unsubscribe = yield* source.listen((event) => {
        if (event.type === SessionNs.Event.Created.type) push("created")
        if (event.type === SessionNs.Event.Updated.type) push("updated")
        return Effect.void
      })
      yield* Effect.addFinalizer(() => unsubscribe)

      const info = yield* session.create({})
      yield* session.setTitle({ sessionID: info.id, title: "updated" })
      const receivedEvents = yield* awaitDeferred(received, "timed out waiting for session created/updated events")

      expect(receivedEvents).toContain("created")
      expect(receivedEvents).toContain("updated")
      expect(receivedEvents.indexOf("created")).toBeLessThan(receivedEvents.indexOf("updated"))

      yield* session.remove(info.id)
    }),
  )

  it.instance("emits legacy global sync payload", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const received = yield* Deferred.make<{ syncEvent: EventV2.SerializedEvent }>()
      const listener = (event: { payload: { type?: string; syncEvent?: EventV2.SerializedEvent } }) => {
        if (event.payload.type === "sync" && event.payload.syncEvent)
          Deferred.doneUnsafe(received, Effect.succeed({ syncEvent: event.payload.syncEvent }))
      }
      GlobalBus.on("event", listener)
      yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", listener)))

      const info = yield* session.create({})
      const event = yield* awaitDeferred(received, "timed out waiting for legacy global sync event")

      expect(event.syncEvent).toMatchObject({
        type: EventV2.versionedType(SessionNs.Event.Created.type, 1),
        seq: 0,
        aggregateID: info.id,
        data: { sessionID: info.id },
      })

      yield* session.remove(info.id)
    }),
  )
})

describe("step-finish token propagation via event", () => {
  it.instance(
    "non-zero tokens propagate through PartUpdated event",
    () =>
      Effect.gen(function* () {
        const session = yield* SessionNs.Service
        const events = yield* EventV2Bridge.Service
        const info = yield* session.create({})

        const messageID = MessageID.ascending()
        yield* session.updateMessage({
          id: messageID,
          sessionID: info.id,
          role: "user",
          time: { created: Date.now() },
          agent: "user",
          model: { providerID: "test", modelID: "test" },
          tools: {},
          mode: "",
        } as unknown as SessionV1.Info)

        // Event subscribers receive readonly Schema.Type payloads; `SessionV1.Part`
        // is the mutable domain type. Cast bridges the two — safe because the
        // test only reads the value afterwards.
        const received = yield* Deferred.make<SessionV1.Part>()
        const unsub = yield* events.listen((event) => {
          if (event.type === MessageV2.Event.PartUpdated.type)
            Deferred.doneUnsafe(
              received,
              Effect.succeed((event.data as typeof MessageV2.Event.PartUpdated.data.Type).part as SessionV1.Part),
            )
          return Effect.void
        })
        yield* Effect.addFinalizer(() => unsub)

        const tokens = {
          total: 1500,
          input: 500,
          output: 800,
          reasoning: 200,
          cache: { read: 100, write: 50 },
        }

        const partInput = {
          id: PartID.ascending(),
          messageID,
          sessionID: info.id,
          type: "step-finish" as const,
          reason: "stop",
          cost: 0.005,
          tokens,
        }

        yield* session.updatePart(partInput)
        const receivedPart = yield* awaitDeferred(received, "timed out waiting for message.part.updated")

        expect(receivedPart.type).toBe("step-finish")
        const finish = receivedPart as SessionV1.StepFinishPart
        expect(finish.tokens.input).toBe(500)
        expect(finish.tokens.output).toBe(800)
        expect(finish.tokens.reasoning).toBe(200)
        expect(finish.tokens.total).toBe(1500)
        expect(finish.tokens.cache.read).toBe(100)
        expect(finish.tokens.cache.write).toBe(50)
        expect(finish.cost).toBe(0.005)
        expect(receivedPart).not.toBe(partInput)

        yield* session.remove(info.id)
      }),
    { timeout: 30000 },
  )
})

describe("Session", () => {
  it.live("remove works without an instance", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const dir = yield* tmpdirScoped({ git: true })
      const info = yield* provideInstance(dir)(session.create({ title: "remove-without-instance" }))

      const removeExit = yield* remove(info.id).pipe(Effect.exit)
      expect(Exit.isSuccess(removeExit)).toBe(true)

      const getExit = yield* session.get(info.id).pipe(Effect.exit)
      expect(Exit.isFailure(getExit)).toBe(true)
    }),
  )

  for (const timing of ["before preflight", "after preflight"] as const) {
    deletion.instance(`remove refuses the entire tree when a descendant becomes protected ${timing}`, () =>
      Effect.gen(function* () {
        const session = yield* SessionNs.Service
        const { db } = yield* Database.Service
        const parent = yield* session.create({})
        const sibling = yield* session.create({ parentID: parent.id })
        const child = yield* session.create({ parentID: parent.id })
        const leaf = yield* session.create({ parentID: child.id })
        const boundary = yield* session.createMessage({
          id: MessageID.ascending(),
          sessionID: leaf.id,
          role: "user",
          time: { created: 1 },
          agent: "build",
          model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") },
        })
        const marker = { version: 1, sessionID: leaf.id, generation: crypto.randomUUID() } as const
        const setMarker = (messageHistory: MessageHistoryState.Stored) =>
          db.update(SessionTable).set({ metadata: { messageHistory } }).where(eq(SessionTable.id, leaf.id)).run()
        const protect = Effect.gen(function* () {
          expect(Option.isNone(yield* Effect.serviceOption(db.$client.transactionService))).toBe(true)
          yield* setMarker({
            ...marker,
            revision: 1,
            boundaryMessageID: boundary.id,
            boundaryCreatedAt: boundary.time.created,
            historyFingerprint: "test-history",
          }).pipe(Effect.orDie)
        })
        const ids = [parent.id, sibling.id, child.id, leaf.id]
        const remaining = db.select({ id: SessionTable.id }).from(SessionTable).where(inArray(SessionTable.id, ids)).all()

        if (timing === "before preflight") yield* protect
        const refused = yield* session.remove(parent.id).pipe(
          Effect.provideService(BeforeRemovalGuard, timing === "after preflight" ? protect : undefined),
          Effect.flip,
        )

        expect(refused).toMatchObject({ _tag: "ProtectedMessageHistoryError", sessionID: leaf.id })
        expect(new Set((yield* remaining).map((row) => row.id))).toEqual(new Set(ids))
        expect((yield* session.messages({ sessionID: leaf.id })).map((message) => message.info.id)).toEqual([boundary.id])

        yield* setMarker({
          ...marker,
          revision: 2,
          boundaryMessageID: null,
          boundaryCreatedAt: null,
          historyFingerprint: null,
        })
        yield* session.remove(parent.id)
        expect(yield* remaining).toEqual([])
      }),
    )
  }

  const transfer = {
    jobId: "fixture-transfer",
    machineId: "fixture-target",
    sourceMachineId: "fixture-source",
  }
  const targetHome = { ...transfer, at: 1, machine: "target", source: "source" }
  for (const phase of ["before source flip", "after target commit", "after delete preflight"] as const) {
    deletion.instance(`remove retains the entire tree when its transfer is held ${phase}`, () =>
      Effect.gen(function* () {
        const session = yield* SessionNs.Service
        const { db } = yield* Database.Service
        const parent = yield* session.create({})
        const sibling = yield* session.create({ parentID: parent.id })
        const branch = yield* session.create({ parentID: parent.id })
        const leaf = yield* session.create({ parentID: branch.id })
        const held = phase === "before source flip" ? parent : leaf
        const message = yield* session.createMessage({
          id: MessageID.ascending(),
          sessionID: leaf.id,
          role: "user",
          time: { created: 1 },
          agent: "build",
          model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") },
        })
        const stage = db.update(SessionTable).set({ metadata: { vibeterm: {
          transferPending: { ...transfer, sessionId: held.id },
          ...(phase === "after target commit" && { transferHome: { ...targetHome, sessionId: held.id } }),
        } } }).where(eq(SessionTable.id, held.id)).run().pipe(Effect.asVoid, Effect.orDie)
        const ids = [parent.id, sibling.id, branch.id, leaf.id]

        if (phase !== "after delete preflight") yield* stage
        const result = yield* session.remove(parent.id).pipe(
          Effect.provideService(BeforeRemovalGuard, phase === "after delete preflight" ? stage : undefined),
          Effect.result,
        )

        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "TransferPending", sessionId: held.id, jobId: transfer.jobId },
        })
        const remaining = yield* db.select({ id: SessionTable.id }).from(SessionTable)
          .where(inArray(SessionTable.id, ids)).all()
        expect(new Set(remaining.map((row) => row.id))).toEqual(new Set(ids))
        expect((yield* session.messages({ sessionID: leaf.id })).map((item) => item.info.id)).toEqual([message.id])
      }),
    )
  }

  for (const fixture of ["null root", "malformed descendant", "live descendant after preflight"] as const) {
    deletion.instance(`remove retains the tree with an approved callback claim: ${fixture}`, () =>
      Effect.gen(function* () {
        const session = yield* SessionNs.Service
        const { db } = yield* Database.Service
        const parent = yield* session.create({})
        const child = yield* session.create({ parentID: parent.id })
        const held = fixture === "null root" ? parent : child
        const claim = {
          sessionID: held.id,
          token: crypto.randomUUID(),
          pid: process.pid,
          processStartedAt: performance.timeOrigin,
          claimedAt: Date.now(),
        }
        const writeClaim = db.update(SessionTable).set({ metadata: { vibeterm: {
          approvedCallbackClaim: fixture === "null root" ? null : fixture === "malformed descendant" ? {} : claim,
        } } }).where(eq(SessionTable.id, held.id)).run().pipe(Effect.asVoid, Effect.orDie)
        const afterPreflight = fixture === "live descendant after preflight"

        if (!afterPreflight) yield* writeClaim
        const result = yield* session.remove(parent.id).pipe(
          Effect.provideService(BeforeRemovalGuard, afterPreflight ? writeClaim : undefined),
          Effect.result,
        )

        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ApprovedCallbackClaimError", sessionID: held.id },
        })
        expect((yield* session.children(parent.id)).map((info) => info.id)).toEqual([child.id])
        expect((yield* session.get(parent.id)).id).toBe(parent.id)
        const stored = yield* db.select({ metadata: SessionTable.metadata }).from(SessionTable)
          .where(eq(SessionTable.id, held.id)).get()
        expect(stored?.metadata?.vibeterm).toEqual({
          approvedCallbackClaim: fixture === "null root" ? null : fixture === "malformed descendant" ? {} : claim,
        })
      }),
    )
  }

  it.instance("remove cleans up a released replica tree without requiring execution ownership", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const { db } = yield* Database.Service
      const root = yield* session.create({})
      const child = yield* session.create({ parentID: root.id })
      for (const sessionId of [root.id, child.id]) {
        yield* db.update(SessionTable).set({ metadata: { vibeterm: {
          transferReplica: { ...targetHome, sessionId },
        } } }).where(eq(SessionTable.id, sessionId)).run()
      }
      expect(yield* session.requireExecutionHome(root.id).pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "WrongExecutionHome" },
      })

      yield* session.remove(root.id)

      expect(yield* db.select({ id: SessionTable.id }).from(SessionTable)
        .where(inArray(SessionTable.id, [root.id, child.id])).all()).toEqual([])
    }),
  )

  it.instance("persists metadata and copies it on fork by default", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const meta = { source: "sdk", trace: { id: "abc" } }
      const created = yield* Effect.acquireRelease(session.create({ title: "with-meta", metadata: meta }), (info) =>
        session.remove(info.id).pipe(Effect.ignore),
      )
      const saved = yield* session.get(created.id)
      const fork = yield* Effect.acquireRelease(session.fork({ sessionID: created.id }), (info) =>
        session.remove(info.id).pipe(Effect.ignore),
      )

      expect(saved.metadata).toEqual(meta)
      expect(fork.metadata).toEqual({
        ...meta,
        vibeterm: { lineage: { sessionId: fork.id, kind: "native-fork", originalObjectId: created.id } },
      })
      expect(fork.metadata).not.toBe(meta)
    }),
  )

  concurrent.instance("model changes preserve concurrent session title and activity updates", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const created = yield* Effect.acquireRelease(session.create({ title: "initial" }), (info) =>
        session.remove(info.id).pipe(Effect.ignore),
      )
      const model = { id: ModelV2.ID.make("next"), providerID: ProviderV2.ID.make("test") }
      const { db } = yield* Database.Service
      yield* db.update(SessionTable).set({ time_updated: 1 }).where(eq(SessionTable.id, created.id)).run()

      yield* Effect.all(
        [
          session.setTitle({ sessionID: created.id, title: "concurrent title" }),
          session.touch(created.id),
          session.setModel({ sessionID: created.id, model }),
        ],
        { concurrency: "unbounded" },
      )

      const updated = yield* session.get(created.id)
      expect(updated.title).toBe("concurrent title")
      expect(updated.model).toEqual(model)
      expect(updated.time.updated).toBeGreaterThan(1)
    }),
  )

  it.instance("forks the chronological prefix across mixed message ID ordering", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const created = yield* Effect.acquireRelease(session.create({}), (info) =>
        session.remove(info.id).pipe(Effect.ignore),
      )
      const ids = ["msg_z9-before", "msg_z1-before-wrap", "msg_a0-after-wrap", "msg_a1-after"]
      for (const [index, id] of ids.entries()) {
        yield* session.updateMessage({
          id: MessageID.make(id),
          sessionID: created.id,
          role: "user",
          time: { created: index + 1 },
          agent: "user",
          model: { providerID: "test", modelID: "test" },
        } as SessionV1.User)
      }

      const beforeWrap = yield* Effect.acquireRelease(
        session.fork({ sessionID: created.id, messageID: MessageID.make(ids[1]!) }),
        (info) => session.remove(info.id).pipe(Effect.ignore),
      )
      const afterWrap = yield* Effect.acquireRelease(
        session.fork({ sessionID: created.id, messageID: MessageID.make(ids[2]!) }),
        (info) => session.remove(info.id).pipe(Effect.ignore),
      )

      expect((yield* session.messages({ sessionID: beforeWrap.id })).map((msg) => msg.info.time.created)).toEqual([1])
      expect((yield* session.messages({ sessionID: afterWrap.id })).map((msg) => msg.info.time.created)).toEqual([1, 2])
    }),
  )

  it.instance("omits metadata when not provided", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const created = yield* Effect.acquireRelease(session.create({ title: "empty-meta" }), (info) =>
        session.remove(info.id).pipe(Effect.ignore),
      )
      const saved = yield* session.get(created.id)

      expect(created.metadata).toBeUndefined()
      expect(saved.metadata).toBeUndefined()
    }),
  )
})
