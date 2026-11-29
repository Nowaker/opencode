import { expect } from "bun:test"
import { join } from "node:path"
import { asc } from "drizzle-orm"
import { Effect } from "effect"
import { Database } from "../src/database/database"
import { Project } from "../src/project"
import { ProjectTable } from "../src/project/sql"
import { AbsolutePath } from "../src/schema"
import { holdSqliteWriter } from "./fixture/sqlite-lock"
import { tmpdir } from "./fixture/tmpdir"
import { it } from "./lib/effect"

it.live(
  "cold reopen of a migrated database succeeds and remains writable after a 20-second writer lock",
  () =>
    Effect.gen(function* () {
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir()),
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      )
      const filename = join(tmp.path, "reopen.sqlite")
      const existing = Project.ID.make("project-existing")
      const reopened = Project.ID.make("project-reopened")
      const project = { worktree: AbsolutePath.make(tmp.path), sandboxes: [] }

      yield* Effect.gen(function* () {
        const db = (yield* Database.Service).db
        yield* db.insert(ProjectTable).values({ id: existing, ...project }).run()
      }).pipe(Effect.provide(Database.layerFromPath(filename)), Effect.scoped)

      const holder = yield* holdSqliteWriter(filename, 20_000)
      yield* Effect.gen(function* () {
        const db = (yield* Database.Service).db
        // Start opening while the lock is held, but don't contend on the follow-up write.
        expect(yield* Effect.promise(() => holder.exited)).toBe(0)
        yield* db.insert(ProjectTable).values({ id: reopened, ...project }).run()
      }).pipe(Effect.provide(Database.layerFromPath(filename)), Effect.scoped)

      const stored = yield* Effect.gen(function* () {
        const db = (yield* Database.Service).db
        return yield* db.select({ id: ProjectTable.id }).from(ProjectTable).orderBy(asc(ProjectTable.id)).all()
      }).pipe(Effect.provide(Database.layerFromPath(filename)), Effect.scoped)
      expect(stored).toEqual([{ id: existing }, { id: reopened }])
    }),
  60_000,
)
