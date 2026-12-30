import { describe, expect } from "bun:test"
import { $ } from "bun"
import { mkdirSync } from "fs"
import fs from "fs/promises"
import path from "path"
import { eq, sql } from "drizzle-orm"
import { Deferred, Effect, Fiber, Layer, Stream } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { Git } from "@opencode-ai/core/git"
import { Database } from "@opencode-ai/core/database/database"
import { WriteHold } from "@opencode-ai/core/database/write-hold"
import { EventV2 } from "@opencode-ai/core/event"
import { Project } from "@opencode-ai/core/project"
import { ProjectDirectoryTable, ProjectTable } from "@opencode-ai/core/project/sql"
import { ProjectCopy } from "@opencode-ai/core/project/copy"
import { ProjectDirectories } from "@opencode-ai/core/project/directories"
import { tmpdir } from "./fixture/tmpdir"
import { writerDispatches } from "./fixture/writer-dispatch"
import { testEffect } from "./lib/effect"

const nodes = LayerNode.group([ProjectCopy.node, Database.node, EventV2.node, ProjectDirectories.node])
const it = testEffect(AppNodeBuilder.build(nodes))
const fileBacked = testEffect(
  AppNodeBuilder.build(nodes, [
    [
      Database.node,
      Layer.unwrap(
        Effect.acquireRelease(
          Effect.promise(() => tmpdir()),
          (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
        ).pipe(Effect.map((dir) => Database.layerFromPath(path.join(dir.path, "copy.sqlite")))),
      ),
    ],
  ]),
)

function abs(input: string) {
  return AbsolutePath.make(input)
}

const gitWorktree = ProjectCopy.StrategyID.make("git_worktree")

async function initRepo(directory: string) {
  await $`git init`.cwd(directory).quiet()
  await $`git config core.fsmonitor false`.cwd(directory).quiet()
  await $`git config commit.gpgsign false`.cwd(directory).quiet()
  await $`git config user.email test@opencode.test`.cwd(directory).quiet()
  await $`git config user.name Test`.cwd(directory).quiet()
  await $`git commit --allow-empty -m root`.cwd(directory).quiet()
}

function setup() {
  return Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    )
    yield* Effect.promise(() => initRepo(root.path))
    const sourceDirectory = abs(yield* Effect.promise(() => fs.realpath(root.path)))
    const projectID = Project.ID.make("copy-project")
    const { db } = yield* Database.Service
    yield* db
      .insert(ProjectTable)
      .values({ id: projectID, worktree: sourceDirectory, sandboxes: [], time_created: 1, time_updated: 1 })
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(ProjectDirectoryTable)
      .values({ project_id: projectID, directory: sourceDirectory })
      .run()
      .pipe(Effect.orDie)
    return { root, sourceDirectory, projectID, db }
  })
}

function stored(projectID: Project.ID) {
  return Database.Service.use(({ db }) =>
    db
      .select({ directory: ProjectDirectoryTable.directory, strategy: ProjectDirectoryTable.strategy })
      .from(ProjectDirectoryTable)
      .where(eq(ProjectDirectoryTable.project_id, projectID))
      .all()
      .pipe(
        Effect.orDie,
        Effect.map((rows) => rows.toSorted((a, b) => a.directory.localeCompare(b.directory))),
      ),
  )
}

describe("ProjectCopy", () => {
  it.effect("accepts arbitrary non-empty strategy ids", () =>
    Effect.sync(() => {
      expect(String(ProjectCopy.StrategyID.make("acme/snapshot"))).toBe("acme/snapshot")
      expect(() => ProjectCopy.StrategyID.make("  acme/snapshot  ")).toThrow()
      expect(() => ProjectCopy.StrategyID.make("   ")).toThrow()
    }),
  )

  it.effect("rejects duplicate strategies and reports unavailable ids", () =>
    Effect.gen(function* () {
      const input = yield* setup()
      const copy = yield* ProjectCopy.Service
      const strategy: ProjectCopy.Strategy = {
        id: ProjectCopy.StrategyID.make("test/duplicate"),
        create: () => Effect.die("unused"),
        remove: () => Effect.die("unused"),
        list: () => Effect.succeed([]),
      }

      yield* copy.register(strategy)
      expect(yield* copy.register(strategy).pipe(Effect.flip)).toBeInstanceOf(ProjectCopy.DuplicateStrategyError)

      const unavailable = ProjectCopy.StrategyID.make("acme/missing")
      const error = yield* copy
        .create({
          projectID: input.projectID,
          strategy: unavailable,
          sourceDirectory: input.sourceDirectory,
          directory: abs(`${input.root.path}-missing-strategy`),
          name: "copy",
        })
        .pipe(Effect.flip)
      expect(error).toBeInstanceOf(ProjectCopy.StrategyUnavailableError)
      if (error instanceof ProjectCopy.StrategyUnavailableError) expect(error.strategy).toBe(unavailable)
    }),
  )

  it.live("creates and removes a git worktree directory", () =>
    Effect.gen(function* () {
      const input = yield* setup()
      const copy = yield* ProjectCopy.Service
      const events = yield* EventV2.Service
      const temp = yield* Effect.promise(() => fs.realpath(path.dirname(input.root.path)))
      const parent = abs(path.join(temp, path.basename(input.root.path) + "-copy-created"))
      const target = abs(path.join(parent, "copy"))
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => fs.rm(parent, { recursive: true, force: true })).pipe(Effect.ignore),
      )
      const fiber = yield* events
        .subscribe(ProjectCopy.Event.Updated)
        .pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped)
      yield* Effect.yieldNow

      const created = yield* copy.create({
        projectID: input.projectID,
        strategy: gitWorktree,
        sourceDirectory: input.sourceDirectory,
        directory: parent,
        name: "copy",
      })
      expect(created.directory).toBe(target)
      expect(yield* stored(input.projectID)).toEqual(
        [
          { directory: input.sourceDirectory, strategy: null },
          { directory: created.directory, strategy: "git_worktree" },
        ].toSorted((a, b) => a.directory.localeCompare(b.directory)),
      )
      expect(Array.from(yield* Fiber.join(fiber))[0]?.data).toEqual({ projectID: input.projectID })

      yield* copy.remove({ projectID: input.projectID, directory: created.directory, force: false })

      expect(yield* stored(input.projectID)).toEqual([{ directory: input.sourceDirectory, strategy: null }])
      expect(yield* Effect.promise(() => Bun.file(target).exists())).toBe(false)
    }),
  )

  it.live("requires force to remove a dirty git worktree", () =>
    Effect.gen(function* () {
      const input = yield* setup()
      const copy = yield* ProjectCopy.Service
      const temp = yield* Effect.promise(() => fs.realpath(path.dirname(input.root.path)))
      const parent = abs(path.join(temp, path.basename(input.root.path) + "-copy-dirty"))
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => fs.rm(parent, { recursive: true, force: true })).pipe(Effect.ignore),
      )
      const created = yield* copy.create({
        projectID: input.projectID,
        strategy: gitWorktree,
        sourceDirectory: input.sourceDirectory,
        directory: parent,
        name: "copy",
      })
      yield* Effect.promise(() => Bun.write(path.join(created.directory, "dirty.txt"), "dirty"))

      const error = yield* copy
        .remove({ projectID: input.projectID, directory: created.directory, force: false })
        .pipe(Effect.flip)

      expect(error).toBeInstanceOf(Git.WorktreeError)
      if (error instanceof Git.WorktreeError) {
        expect(error.operation).toBe("remove")
        expect(error.forceRequired).toBe(true)
      }
      expect(yield* stored(input.projectID)).toContainEqual({ directory: created.directory, strategy: "git_worktree" })
      expect(yield* Effect.promise(() => Bun.file(path.join(created.directory, "dirty.txt")).exists())).toBe(true)

      yield* copy.remove({ projectID: input.projectID, directory: created.directory, force: true })
      expect(yield* Effect.promise(() => Bun.file(created.directory).exists())).toBe(false)
    }),
  )

  it.live("preserves copies whose stored strategy is unavailable", () =>
    Effect.gen(function* () {
      const input = yield* setup()
      const copy = yield* ProjectCopy.Service
      const unavailable = abs(`${input.root.path}-copy-unavailable`)
      yield* Effect.promise(() => fs.mkdir(unavailable))
      yield* Effect.addFinalizer(() => Effect.promise(() => fs.rm(unavailable, { recursive: true, force: true })))
      yield* input.db
        .insert(ProjectDirectoryTable)
        .values({ project_id: input.projectID, directory: unavailable, strategy: "acme/missing" })
        .run()
        .pipe(Effect.orDie)

      const error = yield* copy
        .remove({ projectID: input.projectID, directory: unavailable, force: false })
        .pipe(Effect.flip)

      expect(error).toBeInstanceOf(ProjectCopy.StrategyUnavailableError)
      expect(yield* stored(input.projectID)).toContainEqual({ directory: unavailable, strategy: "acme/missing" })
    }),
  )

  it.live("adds a numeric suffix when a copy directory already exists", () =>
    Effect.gen(function* () {
      const input = yield* setup()
      const copy = yield* ProjectCopy.Service
      const temp = yield* Effect.promise(() => fs.realpath(path.dirname(input.root.path)))
      const parent = abs(path.join(temp, path.basename(input.root.path) + "-copy-suffix"))
      const target = abs(path.join(parent, "copy-3"))
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => fs.rm(parent, { recursive: true, force: true })).pipe(Effect.ignore),
      )
      yield* Effect.promise(() => fs.mkdir(path.join(parent, "copy"), { recursive: true }))
      yield* Effect.promise(() => fs.mkdir(path.join(parent, "copy-2")))

      const created = yield* copy.create({
        projectID: input.projectID,
        strategy: gitWorktree,
        sourceDirectory: input.sourceDirectory,
        directory: parent,
        name: "copy",
      })

      expect(created.directory).toBe(target)
      expect(yield* Effect.promise(() => fs.stat(path.join(parent, "copy")).then((item) => item.isDirectory()))).toBe(
        true,
      )
      expect(yield* Effect.promise(() => fs.stat(path.join(parent, "copy-2")).then((item) => item.isDirectory()))).toBe(
        true,
      )

      yield* copy.remove({ projectID: input.projectID, directory: created.directory, force: false })
    }),
  )

  it.live("fails after ten copy directory conflicts", () =>
    Effect.gen(function* () {
      const input = yield* setup()
      const copy = yield* ProjectCopy.Service
      const temp = yield* Effect.promise(() => fs.realpath(path.dirname(input.root.path)))
      const parent = abs(path.join(temp, path.basename(input.root.path) + "-copy-conflicts"))
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => fs.rm(parent, { recursive: true, force: true })).pipe(Effect.ignore),
      )
      yield* Effect.promise(() =>
        Promise.all(
          Array.from({ length: 10 }, (_, index) =>
            fs.mkdir(path.join(parent, index === 0 ? "copy" : `copy-${index + 1}`), { recursive: true }),
          ),
        ),
      )

      const error = yield* copy
        .create({
          projectID: input.projectID,
          strategy: gitWorktree,
          sourceDirectory: input.sourceDirectory,
          directory: parent,
          name: "copy",
        })
        .pipe(Effect.flip)

      expect(error).toBeInstanceOf(ProjectCopy.DestinationExistsError)
      if (error instanceof ProjectCopy.DestinationExistsError)
        expect(error.directory).toBe(abs(path.join(parent, "copy-10")))
    }),
  )

  it.live("does not publish an event when refresh finds no directory changes", () =>
    Effect.gen(function* () {
      const input = yield* setup()
      const copy = yield* ProjectCopy.Service
      const events = yield* EventV2.Service
      const event = yield* events.subscribe(ProjectCopy.Event.Updated).pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.forkScoped,
        Effect.flatMap((fiber) =>
          Effect.gen(function* () {
            yield* Effect.yieldNow
            yield* copy.refresh({ projectID: input.projectID })
            return yield* Fiber.join(fiber).pipe(Effect.timeoutOption("50 millis"))
          }),
        ),
      )

      expect(event._tag).toBe("None")
    }),
  )

  it.live("refresh discovers and prunes an externally managed git worktree", () =>
    Effect.gen(function* () {
      const input = yield* setup()
      const copy = yield* ProjectCopy.Service
      const events = yield* EventV2.Service
      const target = abs(`${input.root.path}-copy-external`)
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => fs.rm(target, { recursive: true, force: true })).pipe(Effect.ignore),
      )
      yield* Effect.promise(() => $`git worktree add --detach ${target} HEAD`.cwd(input.root.path).quiet())
      yield* input.db
        .insert(ProjectDirectoryTable)
        .values({ project_id: input.projectID, directory: target })
        .run()
        .pipe(Effect.orDie)
      const fiber = yield* events
        .subscribe(ProjectCopy.Event.Updated)
        .pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped)
      yield* Effect.yieldNow

      const discovered = abs(yield* Effect.promise(() => fs.realpath(target)))
      expect(yield* copy.refresh({ projectID: input.projectID })).toEqual({ updated: [discovered], removed: [] })

      expect(yield* stored(input.projectID)).toEqual(
        [
          { directory: input.sourceDirectory, strategy: null },
          { directory: discovered, strategy: "git_worktree" },
        ].toSorted((a, b) => a.directory.localeCompare(b.directory)),
      )
      expect(Array.from(yield* Fiber.join(fiber))[0]?.data).toEqual({ projectID: input.projectID })

      yield* Effect.promise(() => $`git worktree remove --force ${target}`.cwd(input.root.path).quiet())
      expect(yield* copy.refresh({ projectID: input.projectID })).toEqual({ updated: [], removed: [discovered] })
      expect(yield* stored(input.projectID)).toEqual([{ directory: input.sourceDirectory, strategy: null }])
    }),
  )

  it.live("refresh ignores stale git worktree registrations", () =>
    Effect.gen(function* () {
      const input = yield* setup()
      const copy = yield* ProjectCopy.Service
      const stale = abs(`${input.root.path}-copy-stale`)
      const target = abs(`${input.root.path}-copy-after-stale`)
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => fs.rm(target, { recursive: true, force: true })).pipe(Effect.ignore),
      )
      yield* Effect.promise(() => $`git worktree add --detach ${stale} HEAD`.cwd(input.root.path).quiet())
      yield* Effect.promise(() => fs.rm(stale, { recursive: true, force: true }))
      yield* Effect.promise(() => $`git worktree add --detach ${target} HEAD`.cwd(input.root.path).quiet())

      yield* copy.refresh({ projectID: input.projectID })

      const discovered = abs(yield* Effect.promise(() => fs.realpath(target)))
      expect(yield* stored(input.projectID)).toEqual(
        [
          { directory: input.sourceDirectory, strategy: null },
          { directory: discovered, strategy: "git_worktree" },
        ].toSorted((a, b) => a.directory.localeCompare(b.directory)),
      )
    }),
  )

  it.live("refresh ignores existing directories that are no longer git checkouts", () =>
    Effect.gen(function* () {
      const input = yield* setup()
      yield* Effect.promise(() => fs.rm(path.join(input.sourceDirectory, ".git"), { recursive: true }))
      const copy = yield* ProjectCopy.Service

      yield* copy.refresh({ projectID: input.projectID })

      expect(yield* stored(input.projectID)).toEqual([{ directory: input.sourceDirectory, strategy: null }])
    }),
  )

  it.live("refresh with no roots is a no-op", () =>
    Effect.gen(function* () {
      const copy = yield* ProjectCopy.Service

      expect(yield* copy.refresh({ projectID: Project.ID.make("missing-project") })).toEqual({
        updated: [],
        removed: [],
      })
    }),
  )

  it.live("refresh removes missing ordinary checkouts", () =>
    Effect.gen(function* () {
      const input = yield* setup()
      const missing = abs(`${input.root.path}-missing-checkout`)
      yield* input.db
        .insert(ProjectDirectoryTable)
        .values({ project_id: input.projectID, directory: missing })
        .run()
        .pipe(Effect.orDie)
      const copy = yield* ProjectCopy.Service

      expect(yield* copy.refresh({ projectID: input.projectID })).toEqual({ updated: [], removed: [missing] })

      expect(yield* stored(input.projectID)).not.toContainEqual({ directory: missing, strategy: null })
    }),
  )

  /*
   * Every boot and every new location refreshes the project's copies. With a project's 200 worktrees already stored,
   * one refresh upserted all of them in a single transaction and held m2pro's writer for 185 s (2026-12-21). Rows
   * that already say what refresh found are not written at all.
   */
  it.live("refresh holds the writer only for the directories that changed", () =>
    Effect.gen(function* () {
      const input = yield* setup()
      const copy = yield* ProjectCopy.Service
      // Plain directories listed by their own strategy: 20 real worktrees took git most of the test's time under load.
      const parent = path.join(input.sourceDirectory, "copies")
      const targets = Array.from({ length: 20 }, (_, index) => abs(path.join(parent, `${index}`)))
      yield* Effect.promise(() => Promise.all(targets.map((target) => fs.mkdir(target, { recursive: true }))))
      yield* copy.register({
        id: ProjectCopy.StrategyID.make("test/listed"),
        create: () => Effect.die("unused"),
        remove: () => Effect.die("unused"),
        list: () =>
          Effect.promise(async () =>
            (await fs.readdir(parent)).map((name) => ({ directory: abs(path.join(parent, name)), type: "copy" as const })),
          ),
      })

      const first = yield* underLock(copy.refresh({ projectID: input.projectID }))
      expect(first.result.updated).toHaveLength(targets.length)
      expect(first.holds.map((hold) => hold.statements)).toEqual([targets.length + 2])

      const unchanged = yield* underLock(copy.refresh({ projectID: input.projectID }))
      expect(unchanged.result).toEqual({ updated: [], removed: [] })
      expect(unchanged.holds).toEqual([])

      yield* Effect.promise(() => fs.rm(targets[0], { recursive: true }))
      const pruned = yield* underLock(copy.refresh({ projectID: input.projectID }))
      expect(pruned.result).toEqual({ updated: [], removed: [targets[0]] })
      expect(pruned.holds.map((hold) => hold.statements)).toEqual([3])
    }),
    30_000,
  )
})

// Rows of directories that do not exist, as session sync copied them to mini from another machine: 7,750 at a time.
const storeMissing = (input: { db: Database.Interface["db"]; projectID: Project.ID }, parent: string, count: number) => {
  const rows = Array.from({ length: count }, (_, index) => ({
    project_id: input.projectID,
    directory: abs(path.join(parent, `gone-${index}`)),
    strategy: "git_worktree",
  }))
  return Effect.forEach(
    Array.from({ length: Math.ceil(count / 500) }, (_, index) => rows.slice(index * 500, (index + 1) * 500)),
    (batch) => input.db.insert(ProjectDirectoryTable).values(batch).run().pipe(Effect.orDie),
  ).pipe(Effect.as(rows.map((row) => row.directory)))
}

fileBacked.live("refresh removes thousands of missing directories in short transactions", () =>
  Effect.gen(function* () {
    const input = yield* setup()
    const copy = yield* ProjectCopy.Service
    const missing = yield* storeMissing(input, input.root.path, 7750)

    const { result, holds } = yield* underLock(copy.refresh({ projectID: input.projectID }))

    expect(result.updated).toEqual([])
    expect(new Set(result.removed)).toEqual(new Set(missing))
    // BEGIN, one DELETE and COMMIT each.
    expect(holds.length).toBeGreaterThan(10)
    expect(Math.max(...holds.map((hold) => hold.statements))).toBe(3)
    expect(yield* stored(input.projectID)).toEqual([{ directory: input.sourceDirectory, strategy: null }])
  }),
  60_000,
)

fileBacked.live("a refresh stopped halfway reports what it removed, and the next one finishes", () =>
  Effect.gen(function* () {
    const input = yield* setup()
    const copy = yield* ProjectCopy.Service
    const events = yield* EventV2.Service
    yield* storeMissing(input, input.root.path, 2000)
    const updated = yield* events
      .subscribe(ProjectCopy.Event.Updated)
      .pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped)
    yield* Effect.yieldNow
    const first = yield* Deferred.make<void>()
    const stop = WriteHold.observe(() => Effect.runSync(Deferred.succeed(first, undefined)))
    yield* Effect.addFinalizer(() => Effect.sync(stop))

    const refresh = yield* copy.refresh({ projectID: input.projectID }).pipe(Effect.forkScoped)
    yield* Deferred.await(first)
    yield* Fiber.interrupt(refresh)

    const left = (yield* stored(input.projectID)).length - 1
    expect(left).toBeGreaterThan(0)
    expect(left).toBeLessThan(2000)
    expect(Array.from(yield* Fiber.join(updated))).toHaveLength(1)
    expect((yield* copy.refresh({ projectID: input.projectID })).removed).toHaveLength(left)
    expect(yield* stored(input.projectID)).toEqual([{ directory: input.sourceDirectory, strategy: null }])
  }),
  60_000,
)

fileBacked.live("two refreshes at once remove each directory once and keep one that came back", () =>
  Effect.gen(function* () {
    const input = yield* setup()
    const copy = yield* ProjectCopy.Service
    const missing = yield* storeMissing(input, path.join(input.root.path, "copies"), 2000)
    // Another engine creates a copy after both refreshes looked for it: it is in their last batch, not yet deleted.
    const back = missing[0]
    const stop = WriteHold.observe(() => mkdirSync(back, { recursive: true }))
    yield* Effect.addFinalizer(() => Effect.sync(stop))

    const results = yield* Effect.all(
      [copy.refresh({ projectID: input.projectID }), copy.refresh({ projectID: input.projectID })],
      { concurrency: "unbounded" },
    )

    const removed = results.flatMap((result) => result.removed)
    expect(new Set(removed).size).toBe(removed.length)
    expect(new Set(removed)).toEqual(new Set(missing.filter((directory) => directory !== back)))
    expect((yield* stored(input.projectID)).map((row) => row.directory).toSorted()).toEqual(
      [input.sourceDirectory, back].toSorted(),
    )
  }),
  60_000,
)

fileBacked.live("refresh does not give the event loop away while it holds the writer", () =>
  Effect.gen(function* () {
    const input = yield* setup()
    const copy = yield* ProjectCopy.Service
    const target = abs(`${input.root.path}-copy-dispatch`)
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => fs.rm(target, { recursive: true, force: true })).pipe(Effect.ignore),
    )
    yield* Effect.promise(() => $`git worktree add --detach ${target} HEAD`.cwd(input.root.path).quiet())
    const filename = (yield* input.db.all<{ name: string; file: string }>(sql`PRAGMA database_list`)).find(
      (entry) => entry.name === "main",
    )?.file
    if (!filename) throw new Error("expected a file-backed database")

    const { result, holds } = yield* writerDispatches(filename, copy.refresh({ projectID: input.projectID }))

    expect(result.updated).toHaveLength(1)
    expect(holds.length).toBeGreaterThan(0)
    expect(holds.map((hold) => hold.dispatches)).toEqual(holds.map(() => 0))
  }),
)

// Every write transaction that ends while `work` runs, with its statement count.
const underLock = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const holds: WriteHold.Released[] = []
    const stop = WriteHold.observe((hold) => holds.push(hold))
    const result = yield* work.pipe(Effect.ensuring(Effect.sync(stop)))
    return { result, holds }
  })
