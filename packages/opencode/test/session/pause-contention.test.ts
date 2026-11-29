import { expect } from "bun:test"
import { join } from "node:path"
import { Effect, Layer, Schema } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstanceBootstrap } from "@/project/bootstrap-service"
import { InstanceStore } from "@/project/instance-store"
import { SessionPause } from "@/session/pause"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { holdSqliteWriter } from "../../../core/test/fixture/sqlite-lock"
import { provideInstance, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(CrossSpawnSpawner.node))
const root = LayerNode.group([
  Database.node,
  EventV2Bridge.node,
  InstanceStore.node,
  Session.node,
  SessionPause.node,
  SessionProjector.node,
  SessionStatus.node,
])

it.live(
  "clears a pause once after writer contention and notifies only after commit",
  () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const filename = join(dir, "pause.sqlite")
      const layer = LayerNode.compile(root, [
        [Database.node, Database.layerFromPath(filename)],
        [InstanceStore.bootstrapNode, Layer.succeed(InstanceBootstrap.Service, { run: Effect.void })],
      ])

      yield* Effect.gen(function* () {
        const sessions = yield* Session.Service
        const pauses = yield* SessionPause.Service
        const status = yield* SessionStatus.Service
        const events = yield* EventV2Bridge.Service
        const sessionID = (yield* sessions.create({ title: "Pause contention" })).id
        const pause: SessionPause.Info = {
          at: 1,
          mode: "soft",
          state: "paused",
          source: { kind: "tui" },
        }
        yield* pauses.write(sessionID, pause)

        const { Database: SqliteDatabase } = yield* Effect.promise(() => import("bun:sqlite"))
        using reader = new SqliteDatabase(filename, { readonly: true })
        const readPause = reader.query<{ readonly kind: string | null }, [string]>(
          "SELECT json_type(metadata, '$.pause') AS kind FROM session WHERE id = ?",
        )
        const insideMutation: (string | null | undefined)[] = []
        const atNotification: (string | null | undefined)[] = []
        const decode = Schema.decodeUnknownSync(SessionPause.Event.Updated.data)
        const unsubscribe = yield* events.listen((event) =>
          Effect.sync(() => {
            if (event.type !== SessionPause.Event.Updated.type || decode(event.data).sessionID !== sessionID) return
            atNotification.push(readPause.get(sessionID)?.kind)
          }),
        )
        yield* Effect.addFinalizer(() => unsubscribe)

        // The database's 5s busy timeout expires before the other writer releases its lock.
        yield* holdSqliteWriter(filename, 20_000)
        yield* pauses.mutate({ sessionID, expectedPauseAt: pause.at }, () =>
          Effect.gen(function* () {
            yield* pauses.write(sessionID, undefined)
            insideMutation.push(readPause.get(sessionID)?.kind)
          }),
        )

        expect(insideMutation).toEqual(["object"])
        expect(atNotification).toEqual(["null"])
        expect((yield* status.get(sessionID)).paused).toBeUndefined()
      }).pipe(Effect.scoped, provideInstance(dir), Effect.provide(layer))
    }),
  70_000,
)
