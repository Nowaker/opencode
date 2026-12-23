import { describe, expect } from "bun:test"
import { Project } from "@/project/project"
import { Database } from "@opencode-ai/core/database/database"
import { eq, sql } from "drizzle-orm"
import { SlowStatement } from "@opencode-ai/core/database/slow-statement"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { ProjectV2 } from "@opencode-ai/core/project"
import { SessionID } from "../../src/session/schema"
import { $ } from "bun"
import { tmpdirScoped } from "../fixture/fixture"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Deferred, Effect, Fiber } from "effect"
import { WriteHold } from "@opencode-ai/core/database/write-hold"
import { PermissionTable } from "@opencode-ai/core/permission/sql"
import { PermissionSaved } from "@opencode-ai/core/permission/saved"
import { ProjectDirectoryTable } from "@opencode-ai/core/project/sql"
import { Hash } from "@opencode-ai/core/util/hash"
import { testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([Project.node, Database.node, CrossSpawnSpawner.node])))

function legacySessionID() {
  // Global-session migration covers persisted IDs from before prefixed session IDs.
  return crypto.randomUUID() as SessionID
}

function seed(opts: { id: SessionID; dir: string; project: ProjectV2.ID }) {
  const now = Date.now()
  return Database.Service.use(({ db }) =>
    db
      .insert(SessionTable)
      .values({
        id: opts.id,
        project_id: opts.project,
        slug: opts.id,
        directory: opts.dir,
        title: "test",
        version: "0.0.0-test",
        time_created: now,
        time_updated: now,
      })
      .run()
      .pipe(Effect.orDie),
  )
}

function ensureGlobal() {
  return Database.Service.use(({ db }) =>
    db
      .insert(ProjectTable)
      .values({
        id: ProjectV2.ID.global,
        worktree: AbsolutePath.make("/"),
        time_created: Date.now(),
        time_updated: Date.now(),
        sandboxes: [],
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie),
  )
}

describe("migrateFromGlobal", () => {
  it.live("migrates global sessions on first project creation", () =>
    Effect.gen(function* () {
      // 1. Start with git init but no commits — creates "global" project row
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => $`git init`.cwd(tmp).quiet())
      yield* Effect.promise(() => $`git config user.name "Test"`.cwd(tmp).quiet())
      yield* Effect.promise(() => $`git config user.email "test@opencode.test"`.cwd(tmp).quiet())
      yield* Effect.promise(() => $`git config commit.gpgsign false`.cwd(tmp).quiet())
      const projects = yield* Project.Service
      const { project: pre } = yield* projects.fromDirectory(tmp)
      expect(pre.id).toBe(ProjectV2.ID.global)

      // 2. Seed a session under "global" with matching directory
      const id = legacySessionID()
      yield* seed({ id, dir: tmp, project: ProjectV2.ID.global })

      // 3. Make a commit so the project gets a real ID
      yield* Effect.promise(() => $`git commit --allow-empty -m "root"`.cwd(tmp).quiet())

      const { project: real } = yield* projects.fromDirectory(tmp)
      expect(real.id).not.toBe(ProjectV2.ID.global)

      // 4. The session should have been migrated to the real project ID
      const row = yield* Database.Service.use(({ db }) =>
        db.select().from(SessionTable).where(eq(SessionTable.id, id)).get().pipe(Effect.orDie),
      )
      expect(row).toBeDefined()
      expect(row!.project_id).toBe(real.id)
    }),
  )

  it.live("migrates global sessions even when project row already exists", () =>
    Effect.gen(function* () {
      // 1. Create a repo with a commit — real project ID created immediately
      const tmp = yield* tmpdirScoped({ git: true })
      const projects = yield* Project.Service
      const { project } = yield* projects.fromDirectory(tmp)
      expect(project.id).not.toBe(ProjectV2.ID.global)

      // 2. Ensure "global" project row exists (as it would from a prior no-git session)
      yield* ensureGlobal()

      // 3. Seed a session under "global" with matching directory.
      //    This simulates a session created before git init that wasn't
      //    present when the real project row was first created.
      const id = legacySessionID()
      yield* seed({ id, dir: tmp, project: ProjectV2.ID.global })

      // 4. Call fromDirectory again — project row already exists,
      //    so the current code skips migration entirely. This is the bug.
      yield* projects.fromDirectory(tmp)

      const row = yield* Database.Service.use(({ db }) =>
        db.select().from(SessionTable).where(eq(SessionTable.id, id)).get().pipe(Effect.orDie),
      )
      expect(row).toBeDefined()
      expect(row!.project_id).toBe(project.id)
    }),
  )

  it.live("does not claim sessions with empty directory", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped({ git: true })
      const projects = yield* Project.Service
      const { project } = yield* projects.fromDirectory(tmp)
      expect(project.id).not.toBe(ProjectV2.ID.global)

      yield* ensureGlobal()

      // Legacy sessions may lack a directory value.
      // Without a matching origin directory, they should remain global.
      const id = legacySessionID()
      yield* seed({ id, dir: "", project: ProjectV2.ID.global })

      yield* projects.fromDirectory(tmp)

      const row = yield* Database.Service.use(({ db }) =>
        db.select().from(SessionTable).where(eq(SessionTable.id, id)).get().pipe(Effect.orDie),
      )
      expect(row).toBeDefined()
      expect(row!.project_id).toBe(ProjectV2.ID.global)
    }),
  )

  it.live("a boot with no global sessions to move writes no session row under the write lock, with or without a directory index", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped({ git: true })
      const projects = yield* Project.Service
      const { db } = yield* Database.Service
      const { project } = yield* projects.fromDirectory(tmp)
      yield* ensureGlobal()
      // A busy repository: many sessions of this directory in its project, and global ones elsewhere.
      yield* Effect.forEach(Array.from({ length: 50 }), () => seed({ id: legacySessionID(), dir: tmp, project: project.id }))
      yield* Effect.forEach(Array.from({ length: 20 }), () =>
        seed({ id: legacySessionID(), dir: "/some/other/dir", project: ProjectV2.ID.global }),
      )

      const boot = Effect.gen(function* () {
        const seen: SlowStatement.Slow[] = []
        const stop = SlowStatement.observe((statement) => seen.push(statement), 0)
        yield* projects.fromDirectory(tmp).pipe(Effect.ensuring(Effect.sync(stop)))
        return seen.map((statement) => statement.label)
      })
      const moved = (id: SessionID) =>
        db.select().from(SessionTable).where(eq(SessionTable.id, id)).get().pipe(
          Effect.orDie,
          Effect.map((row) => row?.project_id),
        )

      for (const indexed of [false, true]) {
        if (indexed) yield* db.run(sql`create index if not exists test_session_directory_idx on session(directory)`)
        expect(yield* boot).not.toContain("update session")

        const stray = legacySessionID()
        yield* seed({ id: stray, dir: tmp, project: ProjectV2.ID.global })
        expect(yield* boot).toContain("update session")
        expect(yield* moved(stray)).toBe(project.id)
      }
    }),
  )

  it.live("does not steal sessions from unrelated directories", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped({ git: true })
      const projects = yield* Project.Service
      const { project } = yield* projects.fromDirectory(tmp)
      expect(project.id).not.toBe(ProjectV2.ID.global)

      yield* ensureGlobal()

      // Seed a session under "global" but for a DIFFERENT directory
      const id = legacySessionID()
      yield* seed({ id, dir: "/some/other/dir", project: ProjectV2.ID.global })

      yield* projects.fromDirectory(tmp)
      const row = yield* Database.Service.use(({ db }) =>
        db.select().from(SessionTable).where(eq(SessionTable.id, id)).get().pipe(Effect.orDie),
      )
      expect(row).toBeDefined()
      // Should remain under "global" — not stolen
      expect(row!.project_id).toBe(ProjectV2.ID.global)
    }),
  )
})

/*
 * A changed git remote gives a project a new ID, and everything stored under the old one moves. m4max has 4,700
 * sessions under one ID of a repository; moving them in one transaction would hold the shared write lock throughout.
 */
describe("a project whose ID changed", () => {
  const SESSIONS = 1000

  const renamed = Effect.gen(function* () {
    const { db } = yield* Database.Service
    const tmp = yield* tmpdirScoped({ git: true })
    const projects = yield* Project.Service
    const { project: old } = yield* projects.fromDirectory(tmp)
    const now = Date.now()
    const ids = Array.from({ length: SESSIONS }, () => legacySessionID())
    for (let index = 0; index < ids.length; index += 200)
      yield* db
        .insert(SessionTable)
        .values(
          ids.slice(index, index + 200).map((id) => ({
            id,
            project_id: old.id,
            slug: id,
            directory: tmp,
            title: "test",
            version: "0.0.0-test",
            time_created: now,
            time_updated: 123,
          })),
        )
        .run()
        .pipe(Effect.orDie)
    yield* Effect.promise(() => $`git remote add origin git@github.com:acme/renamed.git`.cwd(tmp).quiet())
    const newID = ProjectV2.ID.make(Hash.fast("git-remote:github.com/acme/renamed"))
    const count = (project: ProjectV2.ID) =>
      db
        .all<{ id: string; updated: number }>(
          sql`select id, time_updated as updated from ${SessionTable} where project_id = ${project}`,
        )
        .pipe(Effect.orDie)
    const row = (project: ProjectV2.ID) =>
      db.select().from(ProjectTable).where(eq(ProjectTable.id, project)).get().pipe(Effect.orDie)
    return { db, tmp, projects, old: old.id, newID, ids, count, row }
  })

  const permission = (project: ProjectV2.ID, id: string, resource: string) => ({
    id: PermissionSaved.ID.make(id),
    project_id: project,
    action: "bash",
    resource,
    time_created: 1,
    time_updated: 1,
  })

  it.live(
    "moves its sessions in many short transactions and loses nothing",
    () =>
      Effect.gen(function* () {
        const ctx = yield* renamed
        yield* ctx.db.insert(PermissionTable).values(permission(ctx.old, "per_old", "ls")).run().pipe(Effect.orDie)
        const holds: WriteHold.Released[] = []
        const stop = WriteHold.observe((hold) => holds.push(hold))
        const { project } = yield* ctx.projects.fromDirectory(ctx.tmp).pipe(Effect.ensuring(Effect.sync(stop)))

        expect(project.id).toBe(ctx.newID)
        const moved = yield* ctx.count(ctx.newID)
        expect(new Set(moved.map((row) => row.id))).toEqual(new Set(ctx.ids))
        expect(new Set(moved.map((row) => row.updated))).toEqual(new Set([123]))
        expect(yield* ctx.count(ctx.old)).toEqual([])
        expect(yield* ctx.row(ctx.old)).toBeUndefined()
        expect((yield* ctx.db.select().from(PermissionTable).all().pipe(Effect.orDie)).map((row) => row.project_id)).toEqual([
          ctx.newID,
        ])
        const directories = yield* ctx.db.select().from(ProjectDirectoryTable).all().pipe(Effect.orDie)
        expect(directories.every((row) => row.project_id === ctx.newID)).toBe(true)
        expect(holds.filter((hold) => hold.operation?.startsWith("Project.migrateProjectId")).length).toBeGreaterThanOrEqual(
          SESSIONS / 100,
        )
      }),
    60_000,
  )

  it.live(
    "keeps every session when the move stops halfway, and the next open finishes it",
    () =>
      Effect.gen(function* () {
        const ctx = yield* renamed
        const started = yield* Deferred.make<void>()
        let holds = 0
        const stop = WriteHold.observe(() => {
          if (++holds === 3) Effect.runSync(Deferred.succeed(started, undefined))
        })
        yield* Effect.addFinalizer(() => Effect.sync(stop))
        const open = yield* ctx.projects.fromDirectory(ctx.tmp).pipe(Effect.forkScoped)
        yield* Deferred.await(started).pipe(Effect.timeout("20 seconds"))
        yield* Fiber.interrupt(open)

        const [left, moved] = [yield* ctx.count(ctx.old), yield* ctx.count(ctx.newID)]
        expect(left.length).toBeGreaterThan(0)
        expect(moved.length).toBeGreaterThan(0)
        expect(new Set([...left, ...moved].map((row) => row.id))).toEqual(new Set(ctx.ids))
        expect(yield* ctx.row(ctx.old)).toBeDefined()

        yield* ctx.projects.fromDirectory(ctx.tmp)
        expect(yield* ctx.count(ctx.newID)).toHaveLength(SESSIONS)
        expect(yield* ctx.row(ctx.old)).toBeUndefined()
      }),
    60_000,
  )

  it.live(
    "takes along a session filed under the old ID during the move, also with two engines moving at once",
    () =>
      Effect.gen(function* () {
        const ctx = yield* renamed
        const started = yield* Deferred.make<void>()
        const stop = WriteHold.observe(() => {
          Effect.runSync(Deferred.succeed(started, undefined))
        })
        yield* Effect.addFinalizer(() => Effect.sync(stop))
        const opens = yield* Effect.all([ctx.projects.fromDirectory(ctx.tmp), ctx.projects.fromDirectory(ctx.tmp)], {
          concurrency: "unbounded",
        }).pipe(Effect.forkScoped)
        yield* Deferred.await(started).pipe(Effect.timeout("20 seconds"))
        const late = legacySessionID()
        yield* seed({ id: late, dir: ctx.tmp, project: ctx.old })

        expect((yield* Fiber.join(opens)).map((result) => result.project.id)).toEqual([ctx.newID, ctx.newID])
        expect(new Set((yield* ctx.count(ctx.newID)).map((row) => row.id))).toEqual(new Set([...ctx.ids, late]))
        expect(yield* ctx.row(ctx.old)).toBeUndefined()
      }),
    60_000,
  )

  it.live("keeps one saved permission when both IDs have the same", () =>
    Effect.gen(function* () {
      const ctx = yield* renamed
      yield* ctx.db
        .insert(ProjectTable)
        .values({ ...(yield* ctx.row(ctx.old))!, id: ctx.newID })
        .run()
        .pipe(Effect.orDie)
      yield* ctx.db
        .insert(PermissionTable)
        .values([permission(ctx.old, "per_a", "ls"), permission(ctx.old, "per_b", "pwd"), permission(ctx.newID, "per_c", "ls")])
        .run()
        .pipe(Effect.orDie)
      yield* ctx.projects.fromDirectory(ctx.tmp)
      const saved = yield* ctx.db.select().from(PermissionTable).all().pipe(Effect.orDie)
      expect(saved.map((row) => [row.project_id, row.resource]).toSorted()).toEqual([
        [ctx.newID, "ls"],
        [ctx.newID, "pwd"],
      ])
    }),
    60_000,
  )
})
