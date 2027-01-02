import { expect } from "bun:test"
import { join } from "node:path"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Context, Deferred, Effect, Fiber, Layer } from "effect"
import { sql } from "drizzle-orm"
import { Session } from "@/session/session"
import type { SessionID } from "@/session/schema"
import { tmpdirScoped } from "../fixture/fixture"
import { awaitWithTimeout } from "../lib/effect"

export const writerRoot = LayerNode.group([Database.node, Session.node, SessionProjector.node])
export const writerDatabase = Layer.unwrap(tmpdirScoped().pipe(
  Effect.map((dir) => Database.layerFromPath(join(dir, "late-write.sqlite"))),
)).pipe(Layer.provide(LayerNode.compile(CrossSpawnSpawner.node)), Layer.orDie)

export function commitHoldWhileWaiting<A, E, R>(sessionID: SessionID, work: Effect.Effect<A, E, R>) {
  return Effect.scoped(Effect.gen(function* () {
    const database = yield* Database.Service
    const paths = yield* database.db.all<{ name: string; file: string }>(sql`PRAGMA database_list`)
    const filename = paths.find((entry) => entry.name === "main")?.file
    if (!filename) throw new Error("Expected a file-backed scratch database")

    const sqlite = yield* Effect.promise(() => import("bun:sqlite"))
    using writer = new sqlite.Database(filename, { create: false })
    const waiting = yield* Deferred.make<void>()
    const deadline = { until: (started: number) => started + 15_000 }
    const off = DatabaseTransaction.observeWait((context) => {
      if (Context.get(context, DatabaseTransaction.Deadline) === deadline)
        Effect.runSync(Deferred.succeed(waiting, undefined))
      return () => {}
    })
    yield* Effect.addFinalizer(() => Effect.sync(off))

    writer.run("BEGIN IMMEDIATE")
    const pending = yield* work.pipe(Effect.provideService(DatabaseTransaction.Deadline, deadline), Effect.forkScoped)
    yield* awaitWithTimeout(Deferred.await(waiting), "Operation never waited for the session database writer")
    const result = writer.run("UPDATE session SET metadata = json_patch(coalesce(metadata, '{}'), ?) WHERE id = ?", [
      JSON.stringify({
        vibeterm: {
          transferSourceHold: {
            sessionId: sessionID,
            root: sessionID,
            jobId: "late-write-fixture",
            machineId: process.env.VIBETERM_MACHINE_ID || "fixture-source",
            target: "fixture-target",
            targetMachineId: "fixture-target-id",
          },
        },
      }),
      sessionID,
    ])
    expect(result.changes).toBe(1)
    writer.run("COMMIT")
    return yield* Fiber.join(pending)
  }))
}
