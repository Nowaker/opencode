import { expect } from "bun:test"
import { join } from "node:path"
import { Effect, Layer, Scheduler } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstanceBootstrap } from "@/project/bootstrap-service"
import { InstanceStore } from "@/project/instance-store"
import { Session } from "@/session/session"
import { provideInstance, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(CrossSpawnSpawner.node))
const root = LayerNode.group([Database.node, EventV2Bridge.node, InstanceStore.node, Session.node, SessionProjector.node])

it.live("Session.touch does not dispatch an implicit yield while holding the SQLite writer", () =>
  Effect.gen(function* () {
    const dir = yield* tmpdirScoped()
    const filename = join(dir, "touch.sqlite")
    const layer = LayerNode.compile(root, [
      [Database.node, Database.layerFromPath(filename)],
      [InstanceStore.bootstrapNode, Layer.succeed(InstanceBootstrap.Service, { run: Effect.void })],
    ])

    yield* Effect.gen(function* () {
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Before touch" })
      const { Database: SqliteDatabase, SQLiteError } = yield* Effect.promise(() => import("bun:sqlite"))
      using writer = new SqliteDatabase(filename)
      writer.run("pragma busy_timeout = 0")

      function tryWriter() {
        try {
          writer.run("begin immediate")
        } catch (error) {
          if (error instanceof SQLiteError && error.code === "SQLITE_BUSY") return "SQLITE_BUSY"
          throw error
        }
        writer.run("rollback")
        return "available"
      }

      const dispatches = <E>(work: Effect.Effect<void, E>) =>
        Effect.gen(function* () {
          const states: ReturnType<typeof tryWriter>[] = []
          const mixed = new Scheduler.MixedScheduler("async", (resume) => {
            const handle = setImmediate(() => {
              states.push(tryWriter())
              resume()
            })
            return () => clearImmediate(handle)
          })
          let forced = false
          const scheduler: Scheduler.Scheduler = {
            executionMode: mixed.executionMode,
            makeDispatcher: () => mixed.makeDispatcher(),
            shouldYield: (fiber) => {
              // Force a yield at the first check after BEGIN, even before the transaction body starts.
              if (!forced && tryWriter() === "SQLITE_BUSY") {
                forced = true
                return true
              }
              return mixed.shouldYield(fiber)
            },
          }
          yield* work.pipe(
            Effect.provideService(Scheduler.Scheduler, scheduler),
            Effect.provideService(Scheduler.MaxOpsBeforeYield, 32),
          )
          return states
        })

      const patch = yield* dispatches(sessions.setTitle({ sessionID: session.id, title: "Ordinary patch" }))
      expect(patch).toContain("SQLITE_BUSY")

      const touch = yield* dispatches(sessions.touch(session.id))
      expect(touch).toContain("available")
      expect(touch).not.toContain("SQLITE_BUSY")
    }).pipe(Effect.scoped, provideInstance(dir), Effect.provide(layer))
  }),
)
