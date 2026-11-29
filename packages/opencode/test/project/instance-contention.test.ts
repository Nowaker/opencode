import { expect } from "bun:test"
import { join } from "node:path"
import { Effect, Layer } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ProjectV2 } from "@opencode-ai/core/project"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { InstanceBootstrap } from "@/project/bootstrap-service"
import { InstanceStore } from "@/project/instance-store"
import { holdSqliteWriter } from "../../../core/test/fixture/sqlite-lock"
import { tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(CrossSpawnSpawner.node))
const root = LayerNode.group([Database.node, InstanceStore.node])

it.live(
  "loads a cold v1 instance and persists its project after SQLite writer contention",
  () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const filename = join(directory, "instance.sqlite")
      const layer = LayerNode.compile(root, [
        [Database.node, Database.layerFromPath(filename)],
        [InstanceStore.bootstrapNode, Layer.succeed(InstanceBootstrap.Service, { run: Effect.void })],
      ])

      yield* Effect.gen(function* () {
        const database = yield* Database.Service
        const store = yield* InstanceStore.Service
        // Outlast the production 5-second native busy timeout.
        const holder = yield* holdSqliteWriter(filename, 20_000)

        const instance = yield* store.load({ directory })

        expect(instance).toMatchObject({ directory, project: { id: ProjectV2.ID.global } })
        expect(yield* Effect.promise(() => holder.exited)).toBe(0)
        const projects = yield* database.db.select({ id: ProjectTable.id }).from(ProjectTable).all()
        expect(projects).toEqual([{ id: ProjectV2.ID.global }])
      }).pipe(Effect.scoped, Effect.provide(layer))
    }),
  40_000,
)
