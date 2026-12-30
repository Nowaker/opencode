import { afterEach, expect } from "bun:test"
import { $ } from "bun"
import { applyPatch, parsePatch } from "diff"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { AppProcess } from "@opencode-ai/core/process"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { Clock, Deferred, Effect, Fiber, Layer, Logger } from "effect"
import { TestClock } from "effect/testing"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { Config } from "../../src/config/config"
import { Snapshot } from "../../src/snapshot"
import { keepRemoved, listRemoved, recoverRemoved } from "../../src/snapshot/removed"
import { restoreFiles, revertFiles, type KeptReason } from "../../src/snapshot/revert"
import { Global } from "@opencode-ai/core/global"
import { Hash } from "@opencode-ai/core/util/hash"
import { existsSync } from "fs"
import {
  disposeAllInstances,
  provideInstance,
  testInstanceStoreLayer,
  TestInstance,
  tmpdirScoped,
} from "../fixture/fixture"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"

const it = testEffect(
  Layer.mergeAll(LayerNode.compile(LayerNode.group([Snapshot.node, FSUtil.node])), testInstanceStoreLayer),
)
// Windows forbids both * and : in directory names.
const nonWindowsIt = process.platform === "win32" ? it.live.skip : it.live
const nonWindowsInstance = process.platform === "win32" ? it.instance.skip : it.instance

// Git always outputs /-separated paths internally. Snapshot.patch() joins them
// with path.join (which produces \ on Windows) then normalizes back to /.
// This helper does the same for expected values so assertions match cross-platform.
const fwd = (...parts: string[]) => path.join(...parts).replaceAll("\\", "/")
const SNAPSHOT_BATCH_BOUNDARY = 100
const OVER_BATCH_COUNT = SNAPSHOT_BATCH_BOUNDARY + 1
const MIXED_BATCH_GROUP_COUNT = Math.ceil(OVER_BATCH_COUNT / 4)

afterEach(async () => {
  await disposeAllInstances()
})

const exec = (cwd: string, command: string[]) =>
  Effect.promise(async () => {
    const proc = Bun.spawn(command, { cwd, stdout: "ignore", stderr: "pipe" })
    const code = await proc.exited
    if (code !== 0) throw new Error(`${command.join(" ")} failed: ${await new Response(proc.stderr).text()}`)
  })

const write = (file: string, content: string | Uint8Array) =>
  FSUtil.Service.use((fs) => fs.writeWithDirs(file, content))
const readText = (file: string) => FSUtil.Service.use((fs) => fs.readFileString(file))
const exists = (file: string) => FSUtil.Service.use((fs) => fs.existsSafe(file))
const mkdirp = (dir: string) => FSUtil.Service.use((fs) => fs.ensureDir(dir))
const rm = (file: string) =>
  FSUtil.Service.use((fs) => fs.remove(file, { recursive: true, force: true }).pipe(Effect.ignore))

const initialize = Effect.fn("SnapshotTest.initialize")(function* (dir: string) {
  const unique = Math.random().toString(36).slice(2)
  const aContent = `A${unique}`
  const bContent = `B${unique}`
  yield* write(`${dir}/a.txt`, aContent)
  yield* write(`${dir}/b.txt`, bContent)
  return { aContent, bContent }
})

type Bootstrapped = { path: string; extra: { aContent: string; bContent: string } }

const bootstrap = Effect.fn("SnapshotTest.bootstrap")(function* () {
  const tmp = yield* TestInstance
  return { path: tmp.directory, extra: yield* initialize(tmp.directory) }
})

const withTrackedSnapshot = <A, E, R>(
  fn: (input: { tmp: Bootstrapped; snapshot: Snapshot.Interface; before: string }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    const before = yield* snapshot.track()
    expect(before).toBeTruthy()
    return yield* fn({ tmp, snapshot, before: before! })
  })

const bootstrapScoped = Effect.fn("SnapshotTest.bootstrapScoped")(function* () {
  const dir = yield* tmpdirScoped({ git: true }).pipe(Effect.provide(LayerNode.compile(CrossSpawnSpawner.node)))
  return { path: dir, extra: yield* initialize(dir) }
})

const scopedTmpdir = () => tmpdirScoped().pipe(Effect.provide(LayerNode.compile(CrossSpawnSpawner.node)))

const scopedGitTmpdir = () =>
  tmpdirScoped({ git: true }).pipe(Effect.provide(LayerNode.compile(CrossSpawnSpawner.node)))

const cleanupWorktree = (repo: string, worktree: string, files: string[] = []) =>
  Effect.promise(async () => {
    await $`git worktree remove --force ${worktree}`.cwd(repo).quiet().nothrow()
    await fs.rm(worktree, { recursive: true, force: true }).catch(() => undefined)
    await Promise.all(files.map((file) => fs.rm(file, { recursive: true, force: true }).catch(() => undefined)))
  })

const withGitConfigGlobal = <A, E, R>(config: string, self: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.env.GIT_CONFIG_GLOBAL
      process.env.GIT_CONFIG_GLOBAL = config
      return previous
    }),
    () => self,
    (previous) =>
      Effect.sync(() => {
        if (previous) process.env.GIT_CONFIG_GLOBAL = previous
        else delete process.env.GIT_CONFIG_GLOBAL
      }),
  )

it.instance(
  "tracks deleted files correctly",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* rm(`${tmp.path}/a.txt`)
      expect((yield* snapshot.patch(before)).files).toContain(fwd(tmp.path, "a.txt"))
    }),
  ),
  { git: true },
)

it.instance(
  "revert should remove new files",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/new.txt`, "NEW")
      const patch = yield* snapshot.patch(before)
      yield* snapshot.revert([patch])
      expect(yield* exists(`${tmp.path}/new.txt`)).toBe(false)
    }),
  ),
  { git: true },
)

it.instance(
  "patch and revert preserve both paths of an ordinary rename",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const from = fwd(tmp.path, "a.txt")
      const to = fwd(tmp.path, "renamed.txt")
      yield* Effect.promise(() => fs.rename(from, to))

      const patch = yield* snapshot.patch(before)
      expect(patch.files.toSorted()).toEqual([from, to])
      expect((yield* snapshot.revert([patch])).kept).toEqual([])
      expect(yield* readText(from)).toBe(tmp.extra.aContent)
      expect(yield* exists(to)).toBe(false)
    }),
  ),
  { git: true },
)

it.instance(
  "step-end patch matches the fresh patch and undo leaves later files alone",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const file = (name: string) => fwd(tmp.path, name)
      yield* write(file(".gitignore"), "ignored.txt\n")
      yield* write(file("ignored.txt"), "ignored")
      yield* write(file("a.txt"), "edited")
      yield* Effect.promise(() => fs.rename(file("b.txt"), file("żółta nazwa.txt")))
      yield* write(file("added.txt"), "added")
      yield* write(file("large.txt"), "x".repeat(1024 * 1024))
      yield* write(file("huge.txt"), new Uint8Array(2 * 1024 * 1024 + 1))
      const end = yield* snapshot.stepEnd(before)
      if (!end || !end.patch) throw new Error("missing end patch")
      const fresh = yield* snapshot.patch(before)
      expect(fresh.files.toSorted()).toEqual(
        [".gitignore", "a.txt", "added.txt", "b.txt", "large.txt", "żółta nazwa.txt"].map(file).toSorted(),
      )

      yield* write(file("between.txt"), "between steps")
      const next = yield* snapshot.track()
      if (!next) throw new Error("missing next start tree")
      const patch = end.patch
      expect(patch).toEqual(fresh)

      yield* write(file("between.txt"), "edited in next step")
      expect((yield* snapshot.patch(next)).files).toEqual([file("between.txt")])
      expect((yield* snapshot.revert([patch])).kept).toEqual([])
      expect(yield* readText(file("a.txt"))).toBe(tmp.extra.aContent)
      expect(yield* readText(file("b.txt"))).toBe(tmp.extra.bContent)
      expect(yield* exists(file("żółta nazwa.txt"))).toBe(false)
      expect(yield* exists(file("added.txt"))).toBe(false)
      expect(yield* exists(file("large.txt"))).toBe(false)
      expect(yield* readText(file("ignored.txt"))).toBe("ignored")
      expect(yield* exists(file("huge.txt"))).toBe(true)
      expect(yield* readText(file("between.txt"))).toBe("edited in next step")
    }),
  ),
  { git: true },
)

it.instance(
  "step-end patch refuses ambiguous deletions when a dropped path still exists",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const file = fwd(tmp.path, "a.txt")
      const exclude = fwd(tmp.path, ".git", "info", "exclude")
      yield* write(exclude, "a.txt\n")
      yield* snapshot.track()
      // A newly unignored oversized file is not restaged into the index.
      yield* write(file, new Uint8Array(2 * 1024 * 1024 + 1))
      yield* write(exclude, "")
      const end = yield* snapshot.stepEnd(before)
      if (!end) throw new Error("missing end tree")
      expect(end.patch).toBeUndefined()

      yield* rm(file)
      const deleted = yield* snapshot.stepEnd(before)
      if (!deleted) throw new Error("missing deletion tree")
      expect(deleted.patch?.files).toEqual([file])
    }),
  ),
  { git: true },
)

it.instance(
  "revert in subdirectory",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* mkdirp(`${tmp.path}/sub`)
      yield* write(`${tmp.path}/sub/file.txt`, "SUB")
      const patch = yield* snapshot.patch(before)
      yield* snapshot.revert([patch])
      expect(yield* exists(`${tmp.path}/sub/file.txt`)).toBe(false)
    }),
  ),
  { git: true },
)

it.instance(
  "multiple file operations",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* rm(`${tmp.path}/a.txt`)
      yield* write(`${tmp.path}/c.txt`, "C")
      yield* mkdirp(`${tmp.path}/dir`)
      yield* write(`${tmp.path}/dir/d.txt`, "D")
      yield* write(`${tmp.path}/b.txt`, "MODIFIED")
      const patch = yield* snapshot.patch(before)
      yield* snapshot.revert([patch])
      expect(yield* readText(`${tmp.path}/a.txt`)).toBe(tmp.extra.aContent)
      expect(yield* exists(`${tmp.path}/c.txt`)).toBe(false)
      expect(yield* readText(`${tmp.path}/b.txt`)).toBe(tmp.extra.bContent)
    }),
  ),
  { git: true },
)

it.instance(
  "empty directory handling",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* mkdirp(`${tmp.path}/empty`)
      expect((yield* snapshot.patch(before)).files.length).toBe(0)
    }),
  ),
  { git: true },
)

it.instance(
  "binary file handling",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/image.png`, new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
      const patch = yield* snapshot.patch(before)
      expect(patch.files).toContain(fwd(tmp.path, "image.png"))
      yield* snapshot.revert([patch])
      expect(yield* exists(`${tmp.path}/image.png`)).toBe(false)
    }),
  ),
  { git: true },
)

it.instance(
  "symlink handling",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() => fs.symlink(`${tmp.path}/a.txt`, `${tmp.path}/link.txt`, "file"))
      expect((yield* snapshot.patch(before)).files).toContain(fwd(tmp.path, "link.txt"))
    }),
  ),
  { git: true },
)

it.instance(
  "file under size limit handling",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/large.txt`, "x".repeat(1024 * 1024))
      expect((yield* snapshot.patch(before)).files).toContain(fwd(tmp.path, "large.txt"))
    }),
  ),
  { git: true },
)

it.instance(
  "large added files are skipped",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/huge.txt`, new Uint8Array(2 * 1024 * 1024 + 1))
      expect((yield* snapshot.patch(before)).files).toEqual([])
      expect(yield* snapshot.diff(before)).toBe("")
      expect(yield* snapshot.track()).toBe(before)
    }),
  ),
  { git: true },
)

it.instance(
  "nested directory revert",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* mkdirp(`${tmp.path}/level1/level2/level3`)
      yield* write(`${tmp.path}/level1/level2/level3/deep.txt`, "DEEP")
      const patch = yield* snapshot.patch(before)
      yield* snapshot.revert([patch])
      expect(yield* exists(`${tmp.path}/level1/level2/level3/deep.txt`)).toBe(false)
    }),
  ),
  { git: true },
)

it.instance(
  "nested repository without a commit does not block the snapshot",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    yield* exec(tmp.path, ["git", "init", "-q", "unborn"])
    yield* write(`${tmp.path}/unborn/pending.txt`, "PENDING")
    yield* exec(tmp.path, ["git", "init", "-q", "born"])
    yield* write(`${tmp.path}/born/file.txt`, "BORN")
    yield* exec(`${tmp.path}/born`, ["git", "add", "file.txt"])
    yield* exec(`${tmp.path}/born`, [
      "git",
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "born",
    ])
    const snapshot = yield* Snapshot.Service
    const before = yield* snapshot.track()
    expect(before).toBeTruthy()

    yield* write(`${tmp.path}/b.txt`, "MODIFIED")
    const patch = yield* snapshot.patch(before!)
    expect(patch.files).toContain(fwd(tmp.path, "b.txt"))
    const after = yield* snapshot.track()
    expect(after).toBeTruthy()
    expect(after).not.toBe(before)

    const tree = yield* storeGit(yield* snapshotStore(tmp.path), ["ls-tree", after!])
    expect(tree.stdout).toMatch(/^160000 commit [0-9a-f]+\tborn$/m)
    expect(tree.stdout).not.toContain("unborn")
  }),
  { git: true },
)

it.instance(
  "special characters in filenames",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/file with spaces.txt`, "SPACES")
      yield* write(`${tmp.path}/file-with-dashes.txt`, "DASHES")
      yield* write(`${tmp.path}/file_with_underscores.txt`, "UNDERSCORES")
      const files = (yield* snapshot.patch(before)).files
      expect(files).toContain(fwd(tmp.path, "file with spaces.txt"))
      expect(files).toContain(fwd(tmp.path, "file-with-dashes.txt"))
      expect(files).toContain(fwd(tmp.path, "file_with_underscores.txt"))
    }),
  ),
  { git: true },
)

it.instance(
  "revert with empty patches",
  Effect.gen(function* () {
    yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    yield* snapshot.revert([])
    yield* snapshot.revert([{ hash: "dummy", files: [] }])
  }),
  { git: true },
)

it.instance(
  "patch with invalid hash",
  withTrackedSnapshot(({ tmp, snapshot }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/test.txt`, "TEST")
      const patch = yield* snapshot.patch("invalid-hash-12345")
      expect(patch.files).toEqual([])
      expect(patch.hash).toBe("invalid-hash-12345")
    }),
  ),
  { git: true },
)

// What `cleanup()` does to a snapshot older than its prune window: snapshot trees have no refs, so once the
// store has moved on they are unreachable and `git gc` deletes them.
const pruneSnapshotStore = Effect.fn("SnapshotTest.pruneSnapshotStore")(function* (worktree: string) {
  yield* exec(worktree, ["git", "--git-dir", yield* snapshotStore(worktree), "gc", "--quiet", "--prune=now"])
})

const snapshotStore = Effect.fn("SnapshotTest.snapshotStore")(function* (worktree: string) {
  const root = path.join(Global.Path.data, "snapshot")
  const projects = yield* Effect.promise(() => fs.readdir(root))
  const gitdir = projects.map((project) => path.join(root, project, Hash.fast(worktree))).find((dir) => existsSync(dir))
  if (!gitdir) throw new Error(`no snapshot store for ${worktree}`)
  return gitdir
})

const storeGit = (gitdir: string, command: string[]) =>
  Effect.promise(async () => {
    const proc = Bun.spawn(["git", "--git-dir", gitdir, ...command], { stdout: "pipe", stderr: "pipe" })
    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    return { code, stdout: stdout.trim(), stderr }
  })

const looseObject = Effect.fn("SnapshotTest.looseObject")(function* (gitdir: string, file: string) {
  const hash = (yield* storeGit(gitdir, ["rev-parse", `:${file}`])).stdout
  return path.join(gitdir, "objects", hash.slice(0, 2), hash.slice(2))
})

const cleanupPlan = (gitdir: string) =>
  Effect.promise(
    async () =>
      JSON.parse(await fs.readFile(path.join(gitdir, "opencode-cleanup.json"), "utf8")) as Record<string, number>,
  )

const temporaryPacks = (gitdir: string) =>
  Effect.promise(async () =>
    (await fs.readdir(path.join(gitdir, "objects", "pack"))).filter((name) => name.startsWith("tmp_")),
  )

const overwrite = (file: string, content: string) =>
  Effect.promise(async () => {
    await fs.chmod(file, 0o644)
    await fs.writeFile(file, content)
  })

it.instance(
  "cleanup removes empty loose objects and then collects the store",
  withTrackedSnapshot(({ tmp, snapshot }) =>
    Effect.gen(function* () {
      const gitdir = yield* snapshotStore(tmp.path)
      const object = yield* looseObject(gitdir, "a.txt")
      yield* overwrite(object, "")
      expect((yield* storeGit(gitdir, ["gc", "--prune=7.days"])).stderr).toContain("is empty")

      yield* snapshot.cleanup()

      expect(existsSync(object)).toBe(false)
      expect((yield* cleanupPlan(gitdir)).failures).toBe(0)
      expect((yield* storeGit(gitdir, ["fsck", "--no-dangling"])).stderr).not.toContain("empty")
      yield* write(`${tmp.path}/b.txt`, "changed")
      expect(yield* snapshot.track()).toBeTruthy()
    }),
  ),
  { git: true },
)

it.instance(
  "cleanup drops an alternate whose repository is gone and then collects the store",
  withTrackedSnapshot(({ tmp, snapshot }) =>
    Effect.gen(function* () {
      const gitdir = yield* snapshotStore(tmp.path)
      const alternates = path.join(gitdir, "objects", "info", "alternates")
      const source = (yield* Effect.promise(() => fs.readFile(alternates, "utf8"))).trim()
      const gone = path.join(tmp.path, "gone", ".git", "objects")
      yield* Effect.promise(() => fs.writeFile(alternates, `${source}\n${gone}\n`))

      yield* snapshot.cleanup()

      expect((yield* Effect.promise(() => fs.readFile(alternates, "utf8"))).trim()).toBe(source)
      expect((yield* cleanupPlan(gitdir)).failures).toBe(0)
    }),
  ),
  { git: true },
)

it.instance(
  "a failed cleanup removes the partial pack it wrote and backs off",
  withTrackedSnapshot(({ tmp, snapshot }) =>
    Effect.gen(function* () {
      const gitdir = yield* snapshotStore(tmp.path)
      yield* overwrite(yield* looseObject(gitdir, "a.txt"), "not a zlib stream")
      const before = Date.now()

      yield* snapshot.cleanup()

      expect(yield* temporaryPacks(gitdir)).toEqual([])
      const plan = yield* cleanupPlan(gitdir)
      expect(plan.failures).toBe(1)
      expect(plan.next).toBeGreaterThanOrEqual(before + 2 * 60 * 60 * 1000)

      yield* snapshot.cleanup()
      expect(yield* cleanupPlan(gitdir)).toEqual(plan)
    }),
  ),
  { git: true },
)

const captureLogs = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const lines: { message: unknown; level: string; fields: Record<string, unknown> }[] = []
    const capture = Logger.make((options) => {
      const parts = Array.isArray(options.message) ? options.message : [options.message]
      lines.push({ message: parts[0], level: options.logLevel, fields: Object.assign({}, ...parts.slice(1)) })
    })
    const value = yield* self.pipe(Effect.provideService(Logger.CurrentLoggers, new Set([capture])))
    return { value, lines, named: (message: string) => lines.filter((line) => line.message === message) }
  })

it.instance(
  "track and patch log one snapshot op line with the session and what they staged",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const gitdir = yield* snapshotStore(tmp.path)
      const store = path.relative(path.join(Global.Path.data, "snapshot"), gitdir).replaceAll("\\", "/")
      yield* write(`${tmp.path}/a.txt`, "12345")
      yield* write(`${tmp.path}/sub/new.txt`, "1234567")

      const tracked = yield* captureLogs(snapshot.track("ses_track"))
      expect(tracked.named("snapshot op")).toHaveLength(1)
      const track = tracked.named("snapshot op")[0]!.fields
      expect(track).toMatchObject({ op: "track", sessionID: "ses_track", files: 2, added_bytes: 12, store, ok: true })
      expect(Number.isInteger(track.duration_ms)).toBe(true)

      yield* write(`${tmp.path}/b.txt`, "123")
      const patched = yield* captureLogs(snapshot.patch(before, "ses_patch"))
      expect(patched.named("snapshot op").map((line) => line.fields)).toEqual([
        expect.objectContaining({
          op: "patch",
          sessionID: "ses_patch",
          duration_ms: expect.any(Number),
          files: 1,
          added_bytes: 3,
          store,
          ok: true,
        }),
      ])
      expect(patched.value.files).toHaveLength(3)
    }),
  ),
  { git: true },
)

it.instance(
  "snapshot op logs count a queued patch's wait separately from its lock hold",
  () =>
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner.ChildProcessSpawner
      const holderStarted = yield* Deferred.make<void>()
      const releaseHolder = yield* Deferred.make<void>()
      const patchStarted = yield* Deferred.make<void>()
      const releasePatch = yield* Deferred.make<void>()
      const spawner = ChildProcessSpawner.make(
        Effect.fnUntraced(function* (command) {
          if (!ChildProcess.isStandardCommand(command) || command.command !== "git") return yield* real.spawn(command)
          const worktree = command.args.indexOf("--work-tree")
          if (
            worktree < 0 ||
            command.args[worktree + 2] !== "diff" ||
            command.args[worktree + 3] !== "--cached" ||
            command.args.includes("--diff-filter=T")
          ) {
            return yield* real.spawn(command)
          }

          if (command.args.includes("--raw")) {
            yield* Deferred.succeed(patchStarted, undefined)
            yield* Deferred.await(releasePatch)
          } else {
            yield* Deferred.succeed(holderStarted, undefined)
            yield* Deferred.await(releaseHolder)
          }
          return yield* real.spawn(command)
        }),
      )
      const realAppProcess = AppProcess.node.implementation as Layer.Layer<
        AppProcess.Service,
        never,
        ChildProcessSpawner.ChildProcessSpawner
      >
      const realSnapshot = Snapshot.node.implementation as Layer.Layer<
        Snapshot.Service,
        never,
        FSUtil.Service | AppProcess.Service | Config.Service
      >
      // The fixture also uses the default process layer, so the gated spawner needs its own instance.
      const processLayer = Layer.fresh(realAppProcess).pipe(
        Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
      )
      const snapshotLayer = Layer.fresh(realSnapshot).pipe(
        Layer.provide([LayerNode.compile(FSUtil.node), processLayer, LayerNode.compile(Config.node)]),
      )

      yield* withTrackedSnapshot(({ snapshot, before }) =>
        Effect.gen(function* () {
          const clock = yield* TestClock.make()
          const holder = yield* snapshot.diff(before).pipe(Effect.forkScoped)
          yield* awaitWithTimeout(Deferred.await(holderStarted), "diff did not take the store lock")

          const patch = yield* captureLogs(snapshot.patch(before)).pipe(
            Effect.provideService(Clock.Clock, clock),
            Effect.forkScoped({ startImmediately: true }),
          )
          yield* clock.adjust("230 millis")
          yield* Deferred.succeed(releaseHolder, undefined)
          yield* awaitWithTimeout(Deferred.await(patchStarted), "patch did not acquire the released store lock")
          yield* clock.adjust("70 millis")
          yield* Deferred.succeed(releasePatch, undefined)

          const receipt = yield* awaitWithTimeout(Fiber.join(patch), "patch did not finish")
          yield* awaitWithTimeout(Fiber.join(holder), "diff did not finish")
          expect(receipt.named("snapshot op").map((line) => line.fields)).toEqual([
            expect.objectContaining({ op: "patch", duration_ms: 300, queue_wait_ms: 230, lock_hold_ms: 70 }),
          ])
        }),
      ).pipe(Effect.provide(snapshotLayer))
    }).pipe(Effect.provide(LayerNode.compile(CrossSpawnSpawner.node))),
  { git: true },
)

it.instance(
  "cleanup logs one snapshot op line without a session, also when it waits for its schedule",
  withTrackedSnapshot(({ snapshot }) =>
    Effect.gen(function* () {
      const first = yield* captureLogs(snapshot.cleanup())
      const second = yield* captureLogs(snapshot.cleanup())
      expect(first.named("snapshot op").map((line) => line.fields)).toEqual([
        expect.objectContaining({ op: "cleanup", files: 0, added_bytes: 0, ok: true, result: "collected" }),
      ])
      expect(second.named("snapshot op").map((line) => line.fields)).toEqual([
        expect.objectContaining({ op: "cleanup", ok: true, result: "scheduled" }),
      ])
      expect(first.named("snapshot op")[0]!.fields).not.toHaveProperty("sessionID")
    }),
  ),
  { git: true },
)

it.instance(
  "track waits for an index.lock another process holds, and leaves that lock alone",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const lock = path.join(yield* snapshotStore(tmp.path), "index.lock")
      yield* write(lock, "")
      yield* write(`${tmp.path}/a.txt`, "changed while the store was locked")
      const retries: unknown[] = []
      const capture = Logger.make((options) => {
        const parts = Array.isArray(options.message) ? options.message : [options.message]
        if (parts[0] === "snapshot index.lock held by another process, retrying") retries.push(parts[1])
      })
      const fiber = yield* snapshot
        .track()
        .pipe(Effect.provideService(Logger.CurrentLoggers, new Set([capture])), Effect.forkChild)
      yield* pollWithTimeout(
        Effect.sync(() => (retries.length ? true : undefined)),
        "track did not retry the held index.lock",
      )
      expect(yield* exists(lock)).toBe(true)
      yield* rm(lock)

      const hash = yield* Fiber.join(fiber)
      expect(hash).toBeTruthy()
      expect((yield* snapshot.patch(before)).files).toEqual([fwd(tmp.path, "a.txt")])
    }),
  ),
  { git: true },
)

it.instance(
  "two processes snapshotting the same worktree at once both get a snapshot",
  withTrackedSnapshot(({ tmp, snapshot }) =>
    Effect.gen(function* () {
      // A second, independent Snapshot service has its own in-process store lock, like another opencode process.
      yield* Effect.gen(function* () {
        const other = yield* Snapshot.Service
        expect(other).not.toBe(snapshot)
        for (let round = 0; round < 15; round++) {
          yield* Effect.forEach(
            Array.from({ length: 200 }, (_, i) => i),
            (i) => write(`${tmp.path}/many/${i}.txt`, `${round}-${i}`),
            { concurrency: 16, discard: true },
          )
          const hashes = yield* Effect.all([snapshot.track(), other.track()], { concurrency: 2 })
          expect(hashes.every(Boolean)).toBe(true)
        }
      }).pipe(Effect.provide(Layer.fresh(LayerNode.compile(LayerNode.group([Snapshot.node, FSUtil.node])))))
    }),
  ),
  { git: true },
)

it.instance(
  "an oversized snapshot is still recorded and warns with its largest files",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/dist/bundle.js`, "x".repeat(1500))
      yield* write(`${tmp.path}/small.txt`, "tiny")
      const tracked = yield* captureLogs(snapshot.track("ses_big"))

      const warnings = tracked.named("snapshot oversized")
      expect(warnings).toHaveLength(1)
      expect(warnings[0]!.level).toBe("Warn")
      expect(warnings[0]!.fields).toMatchObject({
        op: "track",
        sessionID: "ses_big",
        files: 2,
        added_bytes: 1504,
        threshold_bytes: 1000,
        top: "dist/bundle.js:1500,small.txt:4",
      })
      expect((yield* snapshot.patch(before)).files).toContain(fwd(tmp.path, "dist", "bundle.js"))
    }),
  ),
  { git: true, config: { snapshot_oversize_bytes: 1000 } },
)

// 28 files under the 2 MB per-file limit add 53.2 MB, just over the 50 MiB (52.4 MB) default.
const trackPastDefaultThreshold = withTrackedSnapshot(({ tmp, snapshot }) =>
  Effect.gen(function* () {
    const content = "x".repeat(1_900_000)
    yield* Effect.forEach(
      Array.from({ length: 28 }, (_, i) => i),
      (i) => write(`${tmp.path}/out/${i}.txt`, content),
      { concurrency: 8, discard: true },
    )
    const tracked = yield* captureLogs(snapshot.track())
    expect(tracked.named("snapshot op")[0]!.fields).toMatchObject({ files: 28, added_bytes: 28 * 1_900_000 })
    return tracked.named("snapshot oversized")
  }),
)

it.instance(
  "the oversize warning defaults to 50 MiB",
  Effect.gen(function* () {
    const warnings = yield* trackPastDefaultThreshold
    expect(warnings.map((line) => line.fields.threshold_bytes)).toEqual([50 * 1024 * 1024])
    expect(String(warnings[0]!.fields.top).split(",")).toHaveLength(10)
  }),
  { git: true },
)

it.instance(
  "snapshot_oversize_bytes false turns the warning off",
  Effect.gen(function* () {
    expect(yield* trackPastDefaultThreshold).toEqual([])
  }),
  { git: true, config: { snapshot_oversize_bytes: false } },
)

it.instance(
  "an interrupted cleanup removes the partial pack its killed gc wrote",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    yield* Effect.forEach(
      Array.from({ length: 80 }, (_, i) => i),
      (i) => write(`${tmp.path}/blob-${i}.bin`, crypto.getRandomValues(new Uint8Array(1_500_000))),
      { concurrency: 8, discard: true },
    )
    yield* snapshot.track()
    const gitdir = yield* snapshotStore(tmp.path)

    const fiber = yield* snapshot.cleanup().pipe(Effect.forkChild)
    yield* pollWithTimeout(
      temporaryPacks(gitdir).pipe(Effect.map((names) => (names.length ? true : undefined))),
      "gc never started writing a pack",
      "20 seconds",
    )
    yield* Fiber.interrupt(fiber)

    expect(yield* temporaryPacks(gitdir)).toEqual([])
  }),
  { git: true },
)

it.instance(
  "cleanup waits for its schedule and leaves a store another gc is collecting alone",
  withTrackedSnapshot(({ tmp, snapshot }) =>
    Effect.gen(function* () {
      const gitdir = yield* snapshotStore(tmp.path)
      yield* Effect.promise(() => fs.writeFile(path.join(gitdir, "gc.pid"), `${process.pid} ${os.hostname()}`))
      yield* snapshot.cleanup()
      expect(existsSync(path.join(gitdir, "opencode-cleanup.json"))).toBe(false)

      yield* Effect.promise(() => fs.rm(path.join(gitdir, "gc.pid")))
      yield* snapshot.cleanup()
      const plan = yield* cleanupPlan(gitdir)
      expect(plan).toMatchObject({ failures: 0 })

      yield* write(`${tmp.path}/new.txt`, "NEW")
      yield* snapshot.track()
      const loose = yield* looseObject(gitdir, "new.txt")
      yield* snapshot.cleanup()
      expect(existsSync(loose)).toBe(true)
      expect(yield* cleanupPlan(gitdir)).toEqual(plan)
    }),
  ),
  { git: true },
)

it.instance(
  "revert keeps files whose earlier content the snapshot store no longer has",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/a.txt`, "edited after the snapshot")
      yield* write(`${tmp.path}/new.txt`, "NEW")
      const patch = yield* snapshot.patch(before)
      yield* pruneSnapshotStore(tmp.path)

      const { kept } = yield* snapshot.revert([patch])

      expect(yield* readText(`${tmp.path}/a.txt`)).toBe("edited after the snapshot")
      expect(yield* readText(`${tmp.path}/new.txt`)).toBe("NEW")
      expect(kept.toSorted((a, b) => a.file.localeCompare(b.file))).toEqual([
        { file: path.join(tmp.path, "a.txt"), reason: "missing" },
        { file: path.join(tmp.path, "new.txt"), reason: "missing" },
      ])
    }),
  ),
  { git: true },
)

it.instance(
  "revert still deletes a file the readable snapshot records as absent, and reports nothing",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/new.txt`, "NEW")
      yield* write(`${tmp.path}/a.txt`, "edited")
      expect((yield* snapshot.revert([yield* snapshot.patch(before)])).kept).toEqual([])
      expect(yield* exists(`${tmp.path}/new.txt`)).toBe(false)
      expect(yield* readText(`${tmp.path}/a.txt`)).toBe(tmp.extra.aContent)
    }),
  ),
  { git: true },
)

// The same checkout reached through a symlink, as `~/projects` is on some machines.
const withAlias = <A, E, R>(
  fn: (input: { tmp: Bootstrapped; snapshot: Snapshot.Interface; before: string; alias: string }) => Effect.Effect<A, E, R>,
) =>
  withTrackedSnapshot((input) =>
    Effect.gen(function* () {
      const outside = yield* scopedTmpdir()
      const alias = path.join(outside, "alias")
      yield* Effect.promise(() => fs.symlink(input.tmp.path, alias, "dir"))
      return yield* fn({ ...input, alias })
    }),
  )

it.instance(
  "revert restores and deletes files listed through a symlink to the worktree",
  withAlias(({ tmp, snapshot, before, alias }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/a.txt`, "CHANGED")
      yield* write(`${tmp.path}/new.txt`, "NEW")
      yield* write(`${tmp.path}/sub/dir/new.txt`, "NEW")
      const after = yield* snapshot.track()
      const patch = yield* snapshot.patch(before)
      const files = patch.files.map((file) => file.replace(fwd(tmp.path), fwd(alias)))
      expect(files).toContain(fwd(alias, "new.txt"))

      expect((yield* snapshot.revert([{ hash: before, files }])).kept).toEqual([])

      expect(yield* readText(`${tmp.path}/a.txt`)).toBe(tmp.extra.aContent)
      expect(yield* exists(`${tmp.path}/new.txt`)).toBe(false)
      expect(yield* exists(`${tmp.path}/sub/dir/new.txt`)).toBe(false)
      expect((yield* Effect.promise(() => fs.lstat(alias))).isSymbolicLink()).toBe(true)

      yield* snapshot.restore(after!)
      expect(yield* readText(`${tmp.path}/a.txt`)).toBe("CHANGED")
      expect(yield* readText(`${tmp.path}/sub/dir/new.txt`)).toBe("NEW")
    }),
  ),
  { git: true },
)

for (const aliasFirst of [true, false])
  it.instance(
    `revert takes the earliest version of a file listed under two spellings, symlink ${aliasFirst ? "first" : "second"}`,
    withAlias(({ tmp, snapshot, before, alias }) =>
      Effect.gen(function* () {
        yield* write(`${tmp.path}/a.txt`, "SECOND")
        const middle = yield* snapshot.track()
        yield* write(`${tmp.path}/a.txt`, "THIRD")
        const spelled = [fwd(alias, "a.txt"), fwd(tmp.path, "a.txt")]
        const [first, second] = aliasFirst ? spelled : spelled.toReversed()

        expect(
          (yield* snapshot.revert([
            { hash: before, files: [first!] },
            { hash: middle!, files: [second!] },
          ])).kept,
        ).toEqual([])
        expect(yield* readText(`${tmp.path}/a.txt`)).toBe(tmp.extra.aContent)
      }),
    ),
    { git: true },
  )

it.instance(
  "revert restores a file listed through a symlink when its folder is gone",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    yield* write(`${tmp.path}/gone/deep/file.txt`, "ORIGINAL")
    const snapshot = yield* Snapshot.Service
    const before = yield* snapshot.track()
    const alias = path.join(yield* scopedTmpdir(), "alias")
    yield* Effect.promise(() => fs.symlink(tmp.path, alias, "dir"))
    yield* rm(`${tmp.path}/gone`)

    expect(
      (yield* snapshot.revert([
        { hash: before!, files: [fwd(alias, "gone/deep/file.txt"), fwd(alias, "never/there.txt")] },
      ])).kept,
    ).toEqual([])
    expect(yield* readText(`${tmp.path}/gone/deep/file.txt`)).toBe("ORIGINAL")
  }),
  { git: true },
)

it.instance(
  "revert removes a created symlink itself and never what it points to",
  withAlias(({ tmp, snapshot, before, alias }) =>
    Effect.gen(function* () {
      const target = path.join(yield* scopedTmpdir(), "target.txt")
      yield* write(target, "OUTSIDE")
      yield* Effect.promise(() => fs.symlink(target, `${tmp.path}/link.txt`, "file"))

      expect((yield* snapshot.revert([{ hash: before, files: [fwd(alias, "link.txt")] }])).kept).toEqual([])
      expect(yield* Effect.promise(() => fs.readdir(tmp.path))).not.toContain("link.txt")
      expect(yield* readText(target)).toBe("OUTSIDE")
    }),
  ),
  { git: true },
)

it.instance(
  "revert leaves and reports a file that lies outside the worktree",
  withAlias(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const outside = yield* scopedTmpdir()
      yield* write(`${outside}/a.txt`, "OUTSIDE")
      yield* write(`${tmp.path}/new.txt`, "NEW")
      const files = [fwd(outside, "a.txt"), fwd(outside, "gone/b.txt"), fwd(tmp.path, "new.txt")]

      expect((yield* snapshot.revert([{ hash: before, files }])).kept).toEqual(
        files.slice(0, 2).map((file) => ({ file, reason: "outside" })),
      )
      expect(yield* readText(`${outside}/a.txt`)).toBe("OUTSIDE")
      expect(yield* exists(`${tmp.path}/new.txt`)).toBe(false)
    }),
  ),
  { git: true },
)

it.instance(
  "steps still get a snapshot while a link stands in place of a folder, and undo brings the folder back",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    yield* write(`${tmp.path}/dir/deep/tracked.txt`, "TRACKED")
    yield* write(`${tmp.path}/a.txt`, "FIRST")
    const snapshot = yield* Snapshot.Service
    const before = yield* snapshot.track()
    const outside = yield* scopedTmpdir()
    yield* write(`${outside}/deep/tracked.txt`, "OUTSIDE")
    yield* rm(`${tmp.path}/dir`)
    yield* Effect.promise(() => fs.symlink(outside, `${tmp.path}/dir`, "dir"))

    const linked = yield* snapshot.track()
    yield* write(`${tmp.path}/a.txt`, "SECOND")
    const later = yield* snapshot.track()
    expect([before, linked, later].map(Boolean)).toEqual([true, true, true])
    expect((yield* snapshot.patch(linked!)).files).toEqual([fwd(tmp.path, "a.txt")])
    const all = yield* snapshot.patch(before!)
    expect(all.files.toSorted()).toEqual(["a.txt", "dir", "dir/deep/tracked.txt"].map((file) => fwd(tmp.path, file)))

    expect((yield* snapshot.revert([all])).kept).toEqual([])
    expect(yield* readText(`${tmp.path}/a.txt`)).toBe("FIRST")
    expect(yield* readText(`${tmp.path}/dir/deep/tracked.txt`)).toBe("TRACKED")
    expect(yield* readText(`${outside}/deep/tracked.txt`)).toBe("OUTSIDE")
    expect(yield* snapshot.track()).toBe(before)
  }),
  { git: true },
)

it.instance(
  "revert never reaches through a folder that became a symlink",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    yield* write(`${tmp.path}/dir/tracked.txt`, "TRACKED")
    yield* write(`${tmp.path}/other/created.txt`, "OTHER")
    const snapshot = yield* Snapshot.Service
    const before = yield* snapshot.track()
    const outside = yield* scopedTmpdir()
    yield* write(`${outside}/tracked.txt`, "OUTSIDE")
    yield* write(`${outside}/created.txt`, "OUTSIDE")
    yield* rm(`${tmp.path}/dir`)
    yield* Effect.promise(() => fs.symlink(outside, `${tmp.path}/dir`, "dir"))
    yield* Effect.promise(() => fs.symlink(`${tmp.path}/other`, `${tmp.path}/inner`, "dir"))

    const reached = [fwd(tmp.path, "dir/created.txt"), fwd(tmp.path, "inner/created.txt")]
    expect((yield* snapshot.revert([{ hash: before!, files: reached }])).kept).toEqual(
      reached.map((file) => ({ file: path.normalize(file), reason: "symlink" })),
    )
    expect(yield* readText(`${tmp.path}/other/created.txt`)).toBe("OTHER")

    // Without the link in the list, somebody else made it.
    const tracked = fwd(tmp.path, "dir/tracked.txt")
    expect((yield* snapshot.revert([{ hash: before!, files: [tracked] }])).kept).toEqual([
      { file: path.normalize(tracked), reason: "symlink" },
    ])
    expect((yield* Effect.promise(() => fs.lstat(`${tmp.path}/dir`))).isSymbolicLink()).toBe(true)

    expect((yield* snapshot.revert([{ hash: before!, files: [fwd(tmp.path, "dir"), tracked] }])).kept).toEqual([])
    expect(yield* readText(`${tmp.path}/dir/tracked.txt`)).toBe("TRACKED")
    expect(yield* readText(`${outside}/tracked.txt`)).toBe("OUTSIDE")
    expect(yield* readText(`${outside}/created.txt`)).toBe("OUTSIDE")
  }),
  { git: true },
)

it.instance(
  "revert restores several tracked files whose names git quotes",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const names = ["zażółć.txt", "日本語.txt", 'say "hi".txt', "plain.txt"].filter(
      (name) => process.platform !== "win32" || !name.includes('"'),
    )
    for (const name of names) yield* write(`${tmp.path}/${name}`, `was ${name}`)
    const snapshot = yield* Snapshot.Service
    const before = yield* snapshot.track()
    for (const name of names) yield* write(`${tmp.path}/${name}`, "CHANGED")

    expect((yield* snapshot.revert([{ hash: before!, files: names.map((name) => fwd(tmp.path, name)) }])).kept).toEqual([])
    expect(yield* Effect.forEach(names, (name) => readText(`${tmp.path}/${name}`))).toEqual(
      names.map((name) => `was ${name}`),
    )
  }),
  { git: true },
)

it.instance(
  "revert keeps the current file when only its earlier content is gone from the store",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const original = yield* looseObject(yield* snapshotStore(tmp.path), "a.txt")
      yield* write(`${tmp.path}/a.txt`, "CURRENT")
      yield* write(`${tmp.path}/b.txt`, "CURRENT")
      yield* rm(original)

      expect(
        (yield* snapshot.revert([{ hash: before, files: [fwd(tmp.path, "a.txt"), fwd(tmp.path, "b.txt")] }])).kept,
      ).toEqual([{ file: path.join(tmp.path, "a.txt"), reason: "missing" }])
      expect(yield* readText(`${tmp.path}/a.txt`)).toBe("CURRENT")
      expect(yield* readText(`${tmp.path}/b.txt`)).toBe(tmp.extra.bContent)
    }),
  ),
  { git: true },
)

nonWindowsIt(
  "revert reads names as names, not as patterns",
  Effect.gen(function* () {
    const tmp = yield* bootstrapScoped()
    yield* write(`${tmp.path}/:a.txt`, "COLON")
    yield* write(`${tmp.path}/app/[id]/page.tsx`, "ID")
    yield* write(`${tmp.path}/app/d/page.tsx`, "D")
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      yield* write(`${tmp.path}/:a.txt`, "CHANGED")
      yield* write(`${tmp.path}/b.txt`, "CHANGED")
      yield* write(`${tmp.path}/app/[id]/page.tsx`, "CHANGED")
      yield* write(`${tmp.path}/app/d/page.tsx`, "THE USER'S")

      const files = [":a.txt", "b.txt", "app/[id]/page.tsx"].map((name) => fwd(tmp.path, name))
      expect((yield* snapshot.revert([{ hash: before!, files }])).kept).toEqual([])
      expect(yield* readText(`${tmp.path}/:a.txt`)).toBe("COLON")
      expect(yield* readText(`${tmp.path}/b.txt`)).toBe(tmp.extra.bContent)
      expect(yield* readText(`${tmp.path}/app/[id]/page.tsx`)).toBe("ID")
      expect(yield* readText(`${tmp.path}/app/d/page.tsx`)).toBe("THE USER'S")

      yield* write(`${tmp.path}/app/[id]/page.tsx`, "CHANGED")
      expect((yield* snapshot.revert([{ hash: before!, files: files.slice(2) }])).kept).toEqual([])
      expect(yield* readText(`${tmp.path}/app/d/page.tsx`)).toBe("THE USER'S")
    }).pipe(provideInstance(tmp.path))
  }),
)

const foldsCase = await (async () => {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "opencode-test-case-"))
  await fs.writeFile(path.join(dir, "A"), "")
  const result = existsSync(path.join(dir, "a"))
  await fs.rm(dir, { recursive: true })
  if (!result) console.log(`skipped: revert tests on letter case, because ${os.tmpdir()} is case-sensitive`)
  return result
})()

;(foldsCase ? it.instance : it.instance.skip)(
  "revert takes two letter cases of a name for one file where the disk does",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    yield* write(`${tmp.path}/Readme.md`, "ORIGINAL")
    const snapshot = yield* Snapshot.Service
    const first = yield* snapshot.track()
    yield* Effect.promise(() => fs.rename(`${tmp.path}/Readme.md`, `${tmp.path}/tmp.md`))
    const second = yield* snapshot.track()
    yield* Effect.promise(() => fs.rename(`${tmp.path}/tmp.md`, `${tmp.path}/README.md`))
    const at = (...names: string[]) => names.map((name) => fwd(tmp.path, name))

    expect(
      (yield* snapshot.revert([
        { hash: first!, files: at("Readme.md", "tmp.md") },
        { hash: second!, files: at("tmp.md", "README.md") },
      ])).kept,
    ).toEqual([])
    expect(yield* readText(`${tmp.path}/Readme.md`)).toBe("ORIGINAL")
    expect(yield* exists(`${tmp.path}/tmp.md`)).toBe(false)

    // One rename, listed by its new spelling only.
    yield* rm(`${tmp.path}/Readme.md`)
    yield* write(`${tmp.path}/README.md`, "CHANGED")
    expect((yield* snapshot.revert([{ hash: first!, files: at("README.md") }])).kept).toEqual([])
    expect(yield* readText(`${tmp.path}/Readme.md`)).toBe("ORIGINAL")
  }),
  { git: true },
)

;(process.platform === "darwin" ? it.instance : it.instance.skip)(
  "revert takes two Unicode forms of a name for one file on macOS",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const composed = "za\u017c\u00f3\u0142\u0107.txt"
    const decomposed = composed.normalize("NFD")
    // A repository made elsewhere can track the decomposed form.
    yield* Effect.promise(() => $`git config core.precomposeunicode false`.cwd(tmp.path).quiet())
    yield* write(`${tmp.path}/${decomposed}`, "ORIGINAL")
    const snapshot = yield* Snapshot.Service
    yield* snapshot.track()
    const gitdir = yield* snapshotStore(tmp.path)
    yield* Effect.promise(() => $`git --git-dir ${gitdir} config core.precomposeunicode false`.quiet())
    yield* rm(`${tmp.path}/${decomposed}`)
    yield* snapshot.track()
    yield* write(`${tmp.path}/${decomposed}`, "ORIGINAL")
    const before = yield* snapshot.track()
    expect(yield* Effect.promise(() => $`git --git-dir ${gitdir} ls-tree -z --name-only ${before}`.quiet().text())).toContain(
      decomposed,
    )

    for (const files of [[decomposed], [composed], [composed, decomposed], [decomposed, "a.txt"]]) {
      yield* write(`${tmp.path}/${decomposed}`, "CHANGED")
      expect((yield* snapshot.revert([{ hash: before!, files: files.map((name) => fwd(tmp.path, name)) }])).kept).toEqual([])
      expect(yield* readText(`${tmp.path}/${decomposed}`)).toBe("ORIGINAL")
    }
  }),
  { git: true },
)

// With another file of the folder listed, git ls-tree names only that file. Alone, it names the folder.
for (const other of [true, false])
  it.instance(
    `revert keeps the earliest version when a later step replaced the folder by a link, ${other ? "with" : "without"} another file`,
    Effect.gen(function* () {
      const tmp = yield* bootstrap()
      yield* write(`${tmp.path}/dir/a`, "v0")
      if (other) yield* write(`${tmp.path}/dir/b`, "v0")
      const snapshot = yield* Snapshot.Service
      const first = yield* snapshot.track()
      yield* write(`${tmp.path}/dir/a`, "v1")
      const second = yield* snapshot.track()
      yield* rm(`${tmp.path}/dir`)
      const elsewhere = yield* scopedTmpdir()
      yield* Effect.promise(() => fs.symlink(elsewhere, `${tmp.path}/dir`, "dir"))

      const later = ["dir", "dir/a", ...(other ? ["dir/b"] : [])].map((name) => fwd(tmp.path, name))
      expect(
        (yield* snapshot.revert([
          { hash: first!, files: [fwd(tmp.path, "dir/a")] },
          { hash: second!, files: later },
        ])).kept,
      ).toEqual([])
      expect(yield* readText(`${tmp.path}/dir/a`)).toBe("v0")
      if (other) expect(yield* readText(`${tmp.path}/dir/b`)).toBe("v0")
      expect(yield* Effect.promise(() => fs.readdir(elsewhere))).toEqual([])
    }),
    { git: true },
  )

it.live(
  "revert after a move keeps the files of the worktree the session came from",
  Effect.gen(function* () {
    const tmp = yield* bootstrapScoped()
    yield* exec(tmp.path, ["git", "add", "."])
    yield* exec(tmp.path, ["git", "commit", "-q", "-m", "files"])
    const nested = `${tmp.path}/worktrees/b`
    yield* exec(tmp.path, ["git", "worktree", "add", "-q", nested, "HEAD"])
    yield* Effect.addFinalizer(() => cleanupWorktree(tmp.path, nested))
    const patch = yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      yield* write(`${nested}/a.txt`, "CHANGED THERE")
      return yield* snapshot.patch(before!)
    }).pipe(provideInstance(nested))
    expect(patch.files).toEqual([fwd(nested, "a.txt")])

    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      yield* snapshot.track()
      expect((yield* snapshot.revert([patch])).kept).toEqual([{ file: path.join(nested, "a.txt"), reason: "repository" }])
    }).pipe(provideInstance(tmp.path))
    expect(yield* readText(`${nested}/a.txt`)).toBe("CHANGED THERE")
  }),
)

it.instance(
  "revert keeps a file that the restored .gitignore ignores",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    yield* write(`${tmp.path}/.gitignore`, ".env\n")
    yield* write(`${tmp.path}/.env`, "SECRET")
    const snapshot = yield* Snapshot.Service
    const before = yield* snapshot.track()
    yield* write(`${tmp.path}/.gitignore`, "\n")
    yield* write(`${tmp.path}/new.txt`, "NEW")
    const patch = yield* snapshot.patch(before!)
    expect(patch.files).toContain(fwd(tmp.path, ".env"))

    expect((yield* snapshot.revert([patch])).kept).toEqual([{ file: path.join(tmp.path, ".env"), reason: "ignored" }])
    expect(yield* readText(`${tmp.path}/.env`)).toBe("SECRET")
    expect(yield* readText(`${tmp.path}/.gitignore`)).toBe(".env\n")
    expect(yield* exists(`${tmp.path}/new.txt`)).toBe(false)
  }),
  { git: true },
)

// A cut-off object still has a readable header, so git finds the damage only while it writes the file.
const cutObject = (object: string) =>
  Effect.promise(async () => {
    const content = await fs.readFile(object)
    await fs.chmod(object, 0o644)
    await fs.writeFile(object, content.subarray(0, content.length / 2))
  })
const incompressible = () => Buffer.from(crypto.getRandomValues(new Uint8Array(60_000))).toString("base64")

for (const damage of ["gone", "cut off"])
  it.instance(
    `revert keeps created files below an earlier .gitignore whose content is ${damage}`,
    Effect.gen(function* () {
      const tmp = yield* bootstrap()
      yield* write(`${tmp.path}/sub/.gitignore`, `.env\n#${incompressible()}\n`)
      yield* write(`${tmp.path}/sub/.env`, "SECRET")
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      const object = yield* looseObject(yield* snapshotStore(tmp.path), "sub/.gitignore")
      yield* write(`${tmp.path}/sub/.gitignore`, "\n")
      yield* write(`${tmp.path}/sub/deep/new.txt`, "NEW")
      yield* write(`${tmp.path}/top.txt`, "NEW")
      const patch = yield* snapshot.patch(before!)
      expect(patch.files).toContain(fwd(tmp.path, "sub/.env"))
      yield* damage === "gone" ? rm(object) : cutObject(object)

      const { kept } = yield* snapshot.revert([patch])

      expect(kept.toSorted((a, b) => a.file.localeCompare(b.file))).toEqual(
        [
          { file: path.join(tmp.path, "sub/.env"), reason: "rules" as const },
          { file: path.join(tmp.path, "sub/.gitignore"), reason: damage === "gone" ? ("missing" as const) : ("lost" as const) },
          { file: path.join(tmp.path, "sub/deep/new.txt"), reason: "rules" as const },
        ].toSorted((a, b) => a.file.localeCompare(b.file)),
      )
      expect(yield* readText(`${tmp.path}/sub/.env`)).toBe("SECRET")
      expect(yield* exists(`${tmp.path}/sub/deep/new.txt`)).toBe(true)
      expect(yield* exists(`${tmp.path}/top.txt`)).toBe(false)
    }),
    { git: true },
  )

nonWindowsIt(
  "revert keeps created files below a created .gitignore that it cannot remove",
  Effect.gen(function* () {
    const tmp = yield* bootstrapScoped()
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      yield* write(`${tmp.path}/sub/.gitignore`, "other\n")
      yield* write(`${tmp.path}/sub/deep/new.txt`, "NEW")
      const patch = yield* snapshot.patch(before!)
      yield* Effect.acquireRelease(
        Effect.promise(() => fs.chmod(`${tmp.path}/sub`, 0o555)),
        () => Effect.promise(() => fs.chmod(`${tmp.path}/sub`, 0o755)),
      )

      expect((yield* snapshot.revert([patch])).kept).toEqual([
        { file: path.join(tmp.path, "sub/.gitignore"), reason: "failed" },
        { file: path.join(tmp.path, "sub/deep/new.txt"), reason: "rules" },
      ])
      expect(yield* readText(`${tmp.path}/sub/deep/new.txt`)).toBe("NEW")
    }).pipe(provideInstance(tmp.path))
  }),
)

it.instance(
  "revert says when a failed restore left a file missing",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    yield* write(`${tmp.path}/big.txt`, incompressible())
    const snapshot = yield* Snapshot.Service
    const before = yield* snapshot.track()
    const object = yield* looseObject(yield* snapshotStore(tmp.path), "big.txt")
    yield* write(`${tmp.path}/big.txt`, "CURRENT")
    yield* write(`${tmp.path}/a.txt`, "CURRENT")
    const patch = yield* snapshot.patch(before!)
    yield* cutObject(object)

    expect((yield* snapshot.revert([patch])).kept).toEqual([{ file: path.join(tmp.path, "big.txt"), reason: "lost" }])
    expect(yield* exists(`${tmp.path}/big.txt`)).toBe(false)
    expect(yield* readText(`${tmp.path}/a.txt`)).toBe(tmp.extra.aContent)
  }),
  { git: true },
)

for (const wrote of [true, false])
  it.live(
    `revert says ${wrote ? "when a failed restore changed a file" : "a file is as it was when a failed restore left it alone"}`,
    Effect.gen(function* () {
      const dir = yield* scopedTmpdir()
      yield* write(`${dir}/a.txt`, "CURRENT")
      const id = "a".repeat(40)
      const copies = keepRemoved({ worktree: dir })
      const result = (code: number, text = "") => ({ code, text, stdout: Buffer.from(text), stderr: "" })
      const { kept, used } = yield* revertFiles({
        worktree: dir,
        patches: [{ hash: "b".repeat(40), files: [fwd(dir, "a.txt")] }],
        earlier: { starts: [], steps: [] },
        // git cannot be made to stop halfway through a write on purpose, as it does on a full disk.
        git: (_, command) =>
          Effect.promise(async () => {
            if (command[0] === "ls-tree") return result(0, `100644 blob ${id}\ta.txt\0`)
            if (command[0] === "cat-file") return result(0, `${id} blob 9\n`)
            if (wrote) await fs.writeFile(path.join(dir, "a.txt"), "PART")
            return result(128)
          }),
        ignored: () => Effect.succeed(new Set<string>()),
        indexed: () => Effect.succeed([]),
        oversized: () => Effect.succeed([]),
        excludesChanged: () => Effect.succeed(false),
        refused: copies.refused,
        save: (files, kind) => Effect.promise(() => copies.save(files, kind)),
      })
      expect(kept).toEqual([{ file: path.join(dir, "a.txt"), reason: wrote ? "changed" : "failed" }])
      expect([...used].map((item) => item.path)).toEqual(wrote ? ["a.txt"] : [])
      yield* Effect.promise(() => copies.finish(new Set()))
    }),
  )

nonWindowsIt(
  "patch and revert take a backslash as part of a name",
  Effect.gen(function* () {
    const tmp = yield* bootstrapScoped()
    yield* write(`${tmp.path}/dir/x.txt`, "ORIGINAL")
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      yield* write(`${tmp.path}/dir\\x.txt`, "NEW")
      yield* write(`${tmp.path}/dir/x.txt`, "THE USER'S")
      const patch = yield* snapshot.patch(before!)
      expect(patch.files.toSorted()).toEqual([`${tmp.path}/dir/x.txt`, `${tmp.path}/dir\\x.txt`])

      const files = patch.files.filter((file) => file.includes("\\"))
      expect((yield* snapshot.revert([{ hash: before!, files }])).kept).toEqual([])
      expect(yield* exists(`${tmp.path}/dir\\x.txt`)).toBe(false)
      expect(yield* readText(`${tmp.path}/dir/x.txt`)).toBe("THE USER'S")
    }).pipe(provideInstance(tmp.path))
  }),
)

it.instance(
  "revert keeps a file that an exclude outside the snapshots hid for a while",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const exclude = path.join(tmp.path, ".git", "info", "exclude")
      yield* write(`${tmp.path}/new.txt`, "NEW")
      const first = yield* snapshot.patch(before)
      yield* write(exclude, "a.txt\n")
      const middle = yield* snapshot.track()
      yield* write(exclude, "\n")
      const second = yield* snapshot.patch(middle!)
      expect(second.files).toEqual([fwd(tmp.path, "a.txt")])

      expect((yield* snapshot.revert([first, second])).kept).toEqual([{ file: path.join(tmp.path, "a.txt"), reason: "hidden" }])
      expect(yield* readText(`${tmp.path}/a.txt`)).toBe(tmp.extra.aContent)
      expect(yield* exists(`${tmp.path}/new.txt`)).toBe(false)
    }),
  ),
  { git: true },
)

for (const listed of [".gitignore", "other.txt"])
  it.instance(
    `revert keeps a created file when the first snapshot cannot be read, ${listed} changed`,
    withTrackedSnapshot(({ tmp, snapshot, before }) =>
      Effect.gen(function* () {
        yield* write(`${tmp.path}/new.txt`, "NEW")
        const patch = yield* snapshot.patch(before)
        const gone = { hash: "0".repeat(39) + "1", files: [fwd(tmp.path, listed)] }

        expect((yield* snapshot.revert([gone, patch])).kept).toContainEqual({
          file: path.join(tmp.path, "new.txt"),
          reason: "missing",
        })
        expect(yield* readText(`${tmp.path}/new.txt`)).toBe("NEW")
      }),
    ),
    { git: true },
  )

it.instance(
  "revert says when a file it cannot restore is still missing",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* rm(yield* looseObject(yield* snapshotStore(tmp.path), "a.txt"))
      yield* rm(`${tmp.path}/a.txt`)
      expect((yield* snapshot.revert([{ hash: before, files: [fwd(tmp.path, "a.txt")] }])).kept).toEqual([
        { file: path.join(tmp.path, "a.txt"), reason: "absent" },
      ])
    }),
  ),
  { git: true },
)

it.instance(
  "revert says so when a later step's files take the place of a restored file",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* rm(`${tmp.path}/a.txt`)
      yield* write(`${tmp.path}/a.txt/made.txt`, "MADE")
      const first = yield* snapshot.patch(before)
      yield* write(`${tmp.path}/a.txt/user.txt`, "THE USER'S")
      const middle = yield* snapshot.track()
      yield* rm(`${tmp.path}/a.txt/user.txt`)
      const second = yield* snapshot.patch(middle!)

      expect((yield* snapshot.revert([first, second])).kept).toEqual([
        { file: path.join(tmp.path, "a.txt"), reason: "replaced" },
      ])
      expect(yield* readText(`${tmp.path}/a.txt/user.txt`)).toBe("THE USER'S")
    }),
  ),
  { git: true },
)

it.instance(
  "revert keeps a file that was too large for the first snapshot and shrank",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    yield* write(`${tmp.path}/big.log`, "x".repeat(2 * 1024 * 1024 + 1))
    const snapshot = yield* Snapshot.Service
    const before = yield* snapshot.track()
    yield* write(`${tmp.path}/big.log`, "SMALL")
    yield* write(`${tmp.path}/new.txt`, "NEW")
    const patch = yield* snapshot.patch(before!)
    expect(patch.files).toContain(fwd(tmp.path, "big.log"))

    expect((yield* snapshot.revert([patch])).kept).toEqual([{ file: path.join(tmp.path, "big.log"), reason: "large" }])
    expect(yield* readText(`${tmp.path}/big.log`)).toBe("SMALL")
    expect(yield* exists(`${tmp.path}/new.txt`)).toBe(false)
  }),
  { git: true },
)

for (const [name, end] of [
  ["has no snapshot from its end", undefined],
  ["has an end snapshot that is gone", "1".repeat(40)],
] as const)
  it.instance(
    `revert keeps a file listed by an older step that ${name}`,
    withTrackedSnapshot(({ tmp, snapshot, before }) =>
      Effect.gen(function* () {
        // The step's patch lists the file, but that can be a change as well as a deletion.
        const steps = [{ start: before, end, files: [fwd(tmp.path, "a.txt")] }]
        yield* write(`${tmp.path}/a.txt`, "CHANGED")
        yield* write(`${tmp.path}/.git/info/exclude`, "a.txt\n")
        const hash = (yield* snapshot.track())!
        yield* write(`${tmp.path}/.git/info/exclude`, "")
        const patch = yield* snapshot.patch(hash)
        expect(patch.files).toEqual([fwd(tmp.path, "a.txt")])

        expect((yield* snapshot.revert([patch], { starts: [{ hash, step: 0 }], steps })).kept).toEqual([
          { file: path.join(tmp.path, "a.txt"), reason: "hidden" },
        ])
        expect(yield* readText(`${tmp.path}/a.txt`)).toBe("CHANGED")
      }),
    ),
    { git: true },
  )

it.instance(
  "revert finds a file in an older snapshot listed after a damaged one",
  withTrackedSnapshot(({ tmp, snapshot }) =>
    Effect.gen(function* () {
      // Large enough for its header to survive, so git stops at it.
      yield* Effect.forEach(Array.from({ length: 200 }), () => write(`${tmp.path}/${crypto.randomUUID()}`, ""))
      yield* write(`${tmp.path}/notes.txt`, "THE USER'S")
      const damaged = (yield* snapshot.track())!
      yield* write(`${tmp.path}/b.txt`, "CHANGED")
      const whole = (yield* snapshot.track())!
      yield* write(`${tmp.path}/.git/info/exclude`, "notes.txt\n")
      const hash = (yield* snapshot.track())!
      yield* write(`${tmp.path}/.git/info/exclude`, "")
      const patch = yield* snapshot.patch(hash)
      expect(patch.files).toEqual([fwd(tmp.path, "notes.txt")])
      const object = path.join(yield* snapshotStore(tmp.path), "objects", damaged.slice(0, 2), damaged.slice(2))
      yield* cutObject(object)

      const steps = [damaged, whole].map((start) => ({ start, files: [] }))
      expect((yield* snapshot.revert([patch], { starts: [{ hash, step: 0 }], steps })).kept).toEqual([
        { file: path.join(tmp.path, "notes.txt"), reason: "hidden" },
      ])
      expect(yield* readText(`${tmp.path}/notes.txt`)).toBe("THE USER'S")
    }),
  ),
  { git: true },
)

for (const [name, offset, kept] of [
  ["keeps a file changed in the millisecond the undone part began", 0, true],
  ["deletes a file changed a millisecond later", -1, false],
] as const)
  it.instance(
    `revert ${name}`,
    withTrackedSnapshot(({ tmp, snapshot, before }) =>
      Effect.gen(function* () {
        const file = path.join(tmp.path, "new.txt")
        yield* write(file, "NEW")
        const patch = yield* snapshot.patch(before)
        // Stored times are whole milliseconds, change times are finer.
        const since = Math.floor((yield* Effect.promise(() => fs.lstat(file))).ctimeMs) + offset

        expect((yield* snapshot.revert([patch], { starts: [], steps: [], since })).kept).toEqual(
          kept ? [{ file, reason: "older" }] : [],
        )
        expect(yield* exists(file)).toBe(kept)
      }),
    ),
    { git: true },
  )

it.instance(
  "revert keeps a folder moved in from outside",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const outside = `${tmp.path}-outside`
      yield* write(`${outside}/a.txt`, tmp.extra.aContent)
      const since = Math.ceil((yield* Effect.promise(() => fs.lstat(`${outside}/a.txt`))).ctimeMs)
      yield* Effect.promise(() => fs.rename(outside, `${tmp.path}/in`))
      const patch = yield* snapshot.patch(before)
      expect(patch.files).toEqual([fwd(tmp.path, "in/a.txt")])

      expect((yield* snapshot.revert([patch], { starts: [], steps: [], since })).kept).toEqual([
        { file: path.join(tmp.path, "in/a.txt"), reason: "older" },
      ])
      expect(yield* exists(`${tmp.path}/in/a.txt`)).toBe(true)
    }),
  ),
  { git: true },
)

for (const [name, from, left] of [
  ["in a folder that still exists", "from/x.txt", true],
  ["under another name", "from/y.txt", false],
] as const)
  it.instance(
    `revert does not take an older file for a moved one when a deleted file had its content ${name}`,
    Effect.gen(function* () {
      const tmp = yield* bootstrap()
      const snapshot = yield* Snapshot.Service
      yield* write(`${tmp.path}/${from}`, "SAME")
      if (left) yield* write(`${tmp.path}/from/left.txt`, "LEFT")
      yield* write(`${tmp.path}/app/x.txt`, "SAME")
      yield* write(`${tmp.path}/.git/info/exclude`, "app/\n")
      const before = (yield* snapshot.track())!
      const since = Math.ceil((yield* Effect.promise(() => fs.lstat(`${tmp.path}/app/x.txt`))).ctimeMs)
      yield* write(`${tmp.path}/.git/info/exclude`, "")
      yield* rm(left ? `${tmp.path}/${from}` : `${tmp.path}/from`)
      const patch = yield* snapshot.patch(before)
      expect(patch.files.toSorted()).toEqual([fwd(tmp.path, "app/x.txt"), fwd(tmp.path, from)])

      expect((yield* snapshot.revert([patch], { starts: [], steps: [], since })).kept).toEqual([
        { file: path.join(tmp.path, "app/x.txt"), reason: "older" },
      ])
      expect(yield* readText(`${tmp.path}/app/x.txt`)).toBe("SAME")
      expect(yield* readText(`${tmp.path}/${from}`)).toBe("SAME")
    }),
    { git: true },
  )

// Each case moves or deletes folders. `hidden` files were there before, unseen, and show up in the same step.
for (const { name, files, hidden, change, gone, kept } of [
  {
    name: "undoes the move of a folder with several files of the same name and content",
    files: { "a/__init__.py": "", "a/x/__init__.py": "", "a/y/__init__.py": "", "a/x/m.py": "M" },
    hidden: {},
    change: async (dir) => fs.rename(`${dir}/a`, `${dir}/b`),
    gone: ["b/__init__.py", "b/x/__init__.py", "b/y/__init__.py", "b/x/m.py"],
    kept: {},
  },
  {
    name: "undoes the move of folders into a new one, a file added since included",
    files: { "a/f.ts": "A", "c/f.ts": "C" },
    hidden: {},
    change: async (dir) => {
      await fs.mkdir(`${dir}/lib`)
      await fs.rename(`${dir}/a`, `${dir}/lib/a`)
      await fs.rename(`${dir}/c`, `${dir}/lib/c`)
      await fs.writeFile(`${dir}/lib/a/new.ts`, "NEW")
    },
    gone: ["lib/a/f.ts", "lib/c/f.ts", "lib/a/new.ts"],
    kept: {},
  },
  {
    name: "keeps an older empty file when a folder with another empty file was deleted",
    files: { "other/__init__.py": "" },
    hidden: { "app/__init__.py": "" },
    change: async (dir) => fs.rm(`${dir}/other`, { recursive: true }),
    gone: [],
    kept: { "app/__init__.py": "older" },
  },
  {
    name: "keeps an older folder that only partly matches a deleted one",
    files: { "other/LICENSE": "SAME" },
    hidden: { "app/LICENSE": "SAME", "app/main.ts": "MAIN" },
    change: async (dir) => fs.rm(`${dir}/other`, { recursive: true }),
    gone: [],
    kept: { "app/LICENSE": "older", "app/main.ts": "older" },
  },
  {
    name: "keeps an older folder whose files match different deleted ones",
    files: { "one/a.ts": "A", "two/b.ts": "B" },
    hidden: { "app/a.ts": "A", "app/b.ts": "B" },
    change: async (dir) => {
      await fs.rm(`${dir}/one`, { recursive: true })
      await fs.rm(`${dir}/two`, { recursive: true })
    },
    gone: [],
    kept: { "app/a.ts": "older", "app/b.ts": "older" },
  },
  {
    name: "keeps an older file that a deleted folder matches when its own folder was there before",
    files: { "other/x.ts": "SAME", "app/main.ts": "MAIN" },
    hidden: { "app/x.ts": "SAME" },
    change: async (dir) => fs.rm(`${dir}/other`, { recursive: true }),
    gone: [],
    kept: { "app/x.ts": "older" },
  },
  {
    name: "keeps an older folder that two deleted ones match",
    files: { "one/LICENSE": "SAME", "two/LICENSE": "SAME" },
    hidden: { "app/LICENSE": "SAME" },
    change: async (dir) => {
      await fs.rm(`${dir}/one`, { recursive: true })
      await fs.rm(`${dir}/two`, { recursive: true })
    },
    gone: [],
    kept: { "app/LICENSE": "older" },
  },
] satisfies {
  name: string
  files: Record<string, string>
  hidden: Record<string, string>
  change: (dir: string) => Promise<void>
  gone: string[]
  kept: Record<string, KeptReason>
}[])
  it.instance(
    `revert ${name}`,
    Effect.gen(function* () {
      const tmp = yield* bootstrap()
      const snapshot = yield* Snapshot.Service
      for (const [file, content] of Object.entries({ ...files, ...hidden })) yield* write(`${tmp.path}/${file}`, content)
      yield* write(`${tmp.path}/.git/info/exclude`, Object.keys(hidden).join("\n") + "\n")
      const before = (yield* snapshot.track())!
      const fileTime = Effect.gen(function* () {
        yield* write(`${tmp.path}/mark`, "")
        const { ctimeMs } = yield* Effect.promise(() => fs.lstat(`${tmp.path}/mark`))
        yield* rm(`${tmp.path}/mark`)
        return ctimeMs
      })
      const since = Math.ceil(yield* fileTime)
      // The next change has to fall into a later millisecond by the clock of the files. On Linux that one can be some
      // milliseconds behind Date.now().
      while (Math.floor(yield* fileTime) <= since) yield* Effect.yieldNow
      yield* write(`${tmp.path}/.git/info/exclude`, "")
      yield* Effect.promise(() => change(tmp.path))
      const patch = yield* snapshot.patch(before)

      const { kept: result } = yield* snapshot.revert([patch], { starts: [], steps: [], since })
      expect(Object.fromEntries(result.map((item) => [fwd(path.relative(tmp.path, item.file)), item.reason]))).toEqual(kept)
      for (const file of gone) expect(yield* exists(`${tmp.path}/${file}`)).toBe(false)
      for (const [file, content] of Object.entries({ ...files, ...hidden }))
        expect(yield* readText(`${tmp.path}/${file}`)).toBe(content)
    }),
    { git: true },
  )

it.instance(
  "revert keeps the files of a former repository that a deleted folder matches",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    yield* write(`${tmp.path}/other/f.ts`, "SAME")
    yield* write(`${tmp.path}/app/f.ts`, "SAME")
    yield* exec(`${tmp.path}/app`, ["git", "init", "-q"])
    yield* exec(`${tmp.path}/app`, ["git", "add", "-A"])
    yield* exec(`${tmp.path}/app`, ["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first"])
    const before = (yield* snapshot.track())!
    const since = Date.now() + 1
    yield* rm(`${tmp.path}/app/.git`)
    yield* rm(`${tmp.path}/other`)
    const patch = yield* snapshot.patch(before)

    expect((yield* snapshot.revert([patch], { starts: [], steps: [], since })).kept).toEqual([
      { file: path.join(tmp.path, "app/f.ts"), reason: "repository" },
    ])
    expect(yield* readText(`${tmp.path}/app/f.ts`)).toBe("SAME")
    expect(yield* readText(`${tmp.path}/other/f.ts`)).toBe("SAME")
  }),
  { git: true },
)

it.instance(
  "revert keeps the files of a former repository that only an older snapshot links to",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    yield* write(`${tmp.path}/app/f.ts`, "F")
    yield* exec(`${tmp.path}/app`, ["git", "init", "-q"])
    yield* exec(`${tmp.path}/app`, ["git", "add", "-A"])
    yield* exec(`${tmp.path}/app`, ["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first"])
    const linked = (yield* snapshot.track())!
    yield* write(`${tmp.path}/.git/info/exclude`, "app\n")
    const hash = (yield* snapshot.track())!
    yield* write(`${tmp.path}/.git/info/exclude`, "")
    yield* rm(`${tmp.path}/app/.git`)
    const patch = yield* snapshot.patch(hash)
    expect(patch.files).toEqual([fwd(tmp.path, "app/f.ts")])

    expect((yield* snapshot.revert([patch], { starts: [], steps: [{ start: linked, files: [] }] })).kept).toEqual([
      { file: path.join(tmp.path, "app/f.ts"), reason: "repository" },
    ])
    expect(yield* readText(`${tmp.path}/app/f.ts`)).toBe("F")
  }),
  { git: true },
)

it.instance(
  "revert keeps a file that a later patch's snapshot has",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/one.txt`, "ONE")
      const first = yield* snapshot.patch(before)
      yield* write(`${tmp.path}/notes.txt`, "THE USER'S")
      const second = (yield* snapshot.track())!
      yield* write(`${tmp.path}/two.txt`, "TWO")
      yield* write(`${tmp.path}/.git/info/exclude`, "notes.txt\n")
      const patch = yield* snapshot.patch(second)
      const third = (yield* snapshot.track())!
      yield* write(`${tmp.path}/.git/info/exclude`, "")

      expect((yield* snapshot.revert([first, patch, yield* snapshot.patch(third)])).kept).toEqual([
        { file: path.join(tmp.path, "notes.txt"), reason: "hidden" },
      ])
      expect(yield* readText(`${tmp.path}/notes.txt`)).toBe("THE USER'S")
    }),
  ),
  { git: true },
)

it.instance(
  "revert keeps created files when no copy of them can be made",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/new.txt`, "NEW")
      const patch = yield* snapshot.patch(before)
      const store = path.join(Global.Path.data, "undo")
      yield* rm(store)
      yield* write(store, "in the way")

      const result = yield* snapshot.revert([patch]).pipe(Effect.ensuring(rm(store)))
      expect(result).toEqual({ kept: [{ file: path.join(tmp.path, "new.txt"), reason: "unsaved" }] })
      expect(yield* readText(`${tmp.path}/new.txt`)).toBe("NEW")
    }),
  ),
  { git: true },
)

it.instance(
  "revert and restore keep files that there is no room to save",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/new.txt`, "NEW")
      yield* write(`${tmp.path}/a.txt`, "CHANGED")
      const patch = yield* snapshot.patch(before)
      const store = path.join(Global.Path.data, "undo", "u-00000000")
      yield* write(`${store}/0`, "")
      yield* Effect.promise(() => fs.truncate(`${store}/0`, 2 * 1024 ** 3))

      const results = yield* Effect.all([
        snapshot.revert([patch]),
        snapshot.restore(before),
        // A second undo comes across the same file twice.
        snapshot.revert([patch], undefined, undefined, { snapshot: before, patches: [] }),
      ]).pipe(Effect.ensuring(rm(store)))
      const kept = (names: string[]) => names.map((name) => ({ file: path.join(tmp.path, name), reason: "space" as const }))
      expect(results.map((item) => item.kept.toSorted((a, b) => a.file.localeCompare(b.file)))).toEqual([
        kept(["a.txt", "new.txt"]),
        kept(["a.txt"]),
        kept(["a.txt", "new.txt"]),
      ])
      expect(yield* readText(`${tmp.path}/new.txt`)).toBe("NEW")
      expect(yield* readText(`${tmp.path}/a.txt`)).toBe("CHANGED")
    }),
  ),
  { git: true },
)

it.live(
  "revert keeps a file that was written to after its copy was made",
  Effect.gen(function* () {
    const dir = yield* scopedTmpdir()
    yield* write(`${dir}/new.txt`, "NEW")
    yield* write(`${dir}/other.txt`, "OTHER")
    const copies = keepRemoved({ worktree: dir })
    const hash = "b".repeat(40)
    const { kept, used } = yield* revertFiles({
      worktree: dir,
      patches: [{ hash, files: [fwd(dir, "new.txt"), fwd(dir, "other.txt")] }],
      earlier: { starts: [], steps: [] },
      // The earlier snapshot is an empty folder.
      git: (_, command) => {
        const text = command[0] === "cat-file" ? `${hash} tree 0\n\n` : ""
        return Effect.succeed({ code: 0, text, stdout: Buffer.from(text), stderr: "" })
      },
      ignored: () => Effect.succeed(new Set<string>()),
      indexed: () => Effect.succeed([]),
      oversized: () => Effect.succeed([]),
      excludesChanged: () => Effect.succeed(false),
      refused: copies.refused,
      save: (files, kind) =>
        Effect.promise(async () => {
          const saved = await copies.save(files, kind)
          await fs.appendFile(path.join(dir, "new.txt"), " AND MORE")
          return saved
        }),
    })
    yield* Effect.promise(() => copies.finish(new Set()))
    expect(kept).toEqual([{ file: path.join(dir, "new.txt"), reason: "written" }])
    expect([...used].map((item) => item.path)).toEqual(["other.txt"])
    expect(yield* readText(`${dir}/new.txt`)).toBe("NEW AND MORE")
  }),
)

it.live(
  "restore in a subfolder leaves the rest of the project alone",
  Effect.gen(function* () {
    const tmp = yield* bootstrapScoped()
    yield* write(`${tmp.path}/app/mine.txt`, "0")
    yield* write(`${tmp.path}/other/theirs.txt`, "0")
    // A session of the whole project puts both into the store's index, which one of the subfolder writes back.
    yield* Snapshot.Service.use((snapshot) => snapshot.track()).pipe(provideInstance(tmp.path))
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      yield* write(`${tmp.path}/app/mine.txt`, "1")
      const before = (yield* snapshot.track())!
      yield* write(`${tmp.path}/app/mine.txt`, "2")
      yield* write(`${tmp.path}/other/theirs.txt`, "SOMEBODY ELSE'S")

      const { kept, undo } = yield* snapshot.restore(before)

      expect(yield* readText(`${tmp.path}/app/mine.txt`)).toBe("1")
      expect(yield* readText(`${tmp.path}/other/theirs.txt`)).toBe("SOMEBODY ELSE'S")
      expect(kept).toEqual([])
      expect(undo).toMatchObject({ overwritten: 1 })
    }).pipe(provideInstance(`${tmp.path}/app`))
  }),
)

for (const [name, inTheWay] of [
  ["a file", (dir: string) => fs.writeFile(`${dir}/src`, "THE USER'S")],
  ["a link", (dir: string) => fs.symlink("elsewhere", `${dir}/src`)],
] as const)
  nonWindowsInstance(
    `restore saves ${name} in place of a folder before the folder comes back`,
    withTrackedSnapshot(({ tmp, snapshot }) =>
      Effect.gen(function* () {
        yield* write(`${tmp.path}/src/a.ts`, "A")
        yield* write(`${tmp.path}/src/b.ts`, "B")
        const full = (yield* snapshot.track())!
        yield* rm(`${tmp.path}/src`)
        yield* mkdirp(`${tmp.path}/elsewhere`)
        yield* Effect.promise(() => inTheWay(tmp.path))

        const { kept, undo } = yield* snapshot.restore(full)

        expect(kept).toEqual([])
        expect(undo).toMatchObject({ removed: 0, changed: 0, overwritten: 1 })
        expect(yield* readText(`${tmp.path}/src/a.ts`)).toBe("A")
        expect(yield* Effect.promise(() => fs.readdir(`${tmp.path}/elsewhere`))).toEqual([])
        const saved = (yield* Effect.promise(() => listRemoved())).find((item) => item.id === undo!.id)!
        const [back] = yield* Effect.promise(() => recoverRemoved(saved, saved.files))
        expect(back).toMatchObject({ path: "src", result: "beside" })
        if (name === "a file") expect(yield* readText(back!.target!)).toBe("THE USER'S")
        if (name === "a link") expect(yield* Effect.promise(() => fs.readlink(back!.target!))).toBe("elsewhere")
      }),
    ),
    { git: true },
  )

for (const action of ["revert", "restore"] as const)
  it.live(
    `${action} does not overwrite a file that was written to after its copy was made`,
    Effect.gen(function* () {
      const dir = yield* scopedTmpdir()
      yield* write(`${dir}/a.txt`, "NOW")
      const hash = "b".repeat(40)
      const id = "a".repeat(40)
      const copies = keepRemoved({ worktree: dir })
      const commands: string[] = []
      const input = {
        worktree: dir,
        patches: [{ hash, files: [fwd(dir, "a.txt")] }],
        git: (_: string[], command: string[]) => {
          commands.push(command[0]!)
          const text =
            command[0] === "ls-tree"
              ? `100644 blob ${id}\ta.txt\0`
              : command[0] === "cat-file"
                ? `${id} blob 9\n`
                : ""
          return Effect.succeed({ code: 0, text, stdout: Buffer.from(text), stderr: "" })
        },
        different: () => Effect.succeed({ code: 0, text: "a.txt\0", stdout: Buffer.from("a.txt\0"), stderr: "" }),
        refused: copies.refused,
        save: (files: string[], kind?: "changed" | "overwritten") =>
          Effect.promise(async () => {
            const saved = await copies.save(files, kind)
            await fs.appendFile(path.join(dir, "a.txt"), " AND MORE")
            return saved
          }),
      }
      const { kept, used } =
        action === "restore"
          ? yield* restoreFiles({ ...input, directory: input.worktree, snapshot: hash })
          : yield* revertFiles({
              ...input,
              earlier: { starts: [], steps: [] },
              ignored: () => Effect.succeed(new Set<string>()),
              indexed: () => Effect.succeed([]),
              oversized: () => Effect.succeed([]),
              excludesChanged: () => Effect.succeed(false),
            })
      yield* Effect.promise(() => copies.finish(new Set()))
      expect(kept).toEqual([{ file: path.join(dir, "a.txt"), reason: "written" }])
      expect(used.size).toBe(0)
      expect(commands).not.toContain("checkout")
      expect(commands).not.toContain("checkout-index")
      expect(yield* readText(`${dir}/a.txt`)).toBe("NOW AND MORE")
    }),
  )

it.instance(
  "revert keeps moved files whose originals cannot be brought back",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    yield* write(`${tmp.path}/old/big.txt`, incompressible())
    yield* write(`${tmp.path}/old/small.txt`, "SMALL")
    const before = (yield* snapshot.track())!
    const object = yield* looseObject(yield* snapshotStore(tmp.path), "old/big.txt")
    const since = Date.now() + 1
    while (Date.now() <= since) yield* Effect.yieldNow
    yield* Effect.promise(() => fs.rename(`${tmp.path}/old`, `${tmp.path}/new`))
    const patch = yield* snapshot.patch(before)
    yield* cutObject(object)

    const { kept } = yield* snapshot.revert([patch], { starts: [], steps: [], since })
    expect(kept.toSorted((a, b) => a.file.localeCompare(b.file))).toEqual([
      { file: path.join(tmp.path, "new/big.txt"), reason: "original" },
      { file: path.join(tmp.path, "old/big.txt"), reason: "absent" },
    ])
    expect(yield* exists(`${tmp.path}/new/big.txt`)).toBe(true)
    expect(yield* exists(`${tmp.path}/new/small.txt`)).toBe(false)
    expect(yield* readText(`${tmp.path}/old/small.txt`)).toBe("SMALL")
  }),
  { git: true },
)

it.instance(
  "revert keeps created files when the project's git index cannot be read",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/new.txt`, "NEW")
      const patch = yield* snapshot.patch(before)
      yield* write(`${tmp.path}/.git/index`, "damaged")

      expect((yield* snapshot.revert([patch])).kept).toEqual([{ file: path.join(tmp.path, "new.txt"), reason: "unreadable" }])
      expect(yield* readText(`${tmp.path}/new.txt`)).toBe("NEW")
    }),
  ),
  { git: true },
)

it.instance(
  "revert keeps created files when no snapshot from before the first step exists",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/new.txt`, "NEW")
      yield* write(`${tmp.path}/a.txt`, "CHANGED")
      const patch = yield* snapshot.patch(before)

      expect((yield* snapshot.revert([patch], { first: "", starts: [], steps: [] })).kept).toEqual([{ file: path.join(tmp.path, "new.txt"), reason: "missing" }])
      expect(yield* readText(`${tmp.path}/new.txt`)).toBe("NEW")
      expect(yield* readText(`${tmp.path}/a.txt`)).toBe(tmp.extra.aContent)
    }),
  ),
  { git: true },
)

it.instance(
  "revert deletes a created file although a later step changed .gitignore",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/new.txt`, "NEW")
      const first = yield* snapshot.patch(before)
      const middle = yield* snapshot.track()
      yield* write(`${tmp.path}/.gitignore`, "other\n")
      const second = yield* snapshot.patch(middle!)

      expect((yield* snapshot.revert([first, second])).kept).toEqual([])
      expect(yield* exists(`${tmp.path}/new.txt`)).toBe(false)
    }),
  ),
  { git: true },
)

it.instance(
  "revert deletes a created file that only a created .gitignore ignores",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/log.txt`, "NEW")
      const first = yield* snapshot.patch(before)
      const middle = yield* snapshot.track()
      yield* write(`${tmp.path}/.gitignore`, "log.txt\n")
      const second = yield* snapshot.patch(middle!)

      expect((yield* snapshot.revert([first, second])).kept).toEqual([])
      expect(yield* exists(`${tmp.path}/log.txt`)).toBe(false)
      expect(yield* exists(`${tmp.path}/.gitignore`)).toBe(false)
    }),
  ),
  { git: true },
)

it.instance(
  "revert keeps a folder with other files where a file was",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* rm(`${tmp.path}/a.txt`)
      yield* rm(`${tmp.path}/b.txt`)
      yield* write(`${tmp.path}/a.txt/made.txt`, "MADE")
      yield* write(`${tmp.path}/b.txt/deep/made.txt`, "MADE")
      const patch = yield* snapshot.patch(before)
      yield* write(`${tmp.path}/a.txt/user.txt`, "THE USER'S")

      expect((yield* snapshot.revert([patch])).kept).toEqual([{ file: path.join(tmp.path, "a.txt"), reason: "folder" }])
      expect(yield* readText(`${tmp.path}/a.txt/user.txt`)).toBe("THE USER'S")
      expect(yield* exists(`${tmp.path}/a.txt/made.txt`)).toBe(false)
      expect(yield* readText(`${tmp.path}/b.txt`)).toBe(tmp.extra.bContent)
    }),
  ),
  { git: true },
)

it.instance(
  "revert non-existent file",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* snapshot.revert([{ hash: before, files: [`${tmp.path}/nonexistent.txt`] }])
    }),
  ),
  { git: true },
)

it.instance(
  "unicode filenames",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const unicodeFiles = [
        { path: fwd(tmp.path, "文件.txt"), content: "chinese content" },
        { path: fwd(tmp.path, "🚀rocket.txt"), content: "emoji content" },
        { path: fwd(tmp.path, "café.txt"), content: "accented content" },
        { path: fwd(tmp.path, "файл.txt"), content: "cyrillic content" },
      ]
      yield* Effect.all(
        unicodeFiles.map((file) => write(file.path, file.content)),
        { concurrency: "unbounded" },
      )
      const patch = yield* snapshot.patch(before)
      expect(patch.files.length).toBe(4)
      for (const file of unicodeFiles) expect(patch.files).toContain(file.path)
      yield* snapshot.revert([patch])
      for (const file of unicodeFiles) expect(yield* exists(file.path)).toBe(false)
    }),
  ),
  { git: true },
)

it.instance.skip(
  "unicode filenames modification and restore",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    const chineseFile = fwd(tmp.path, "文件.txt")
    const cyrillicFile = fwd(tmp.path, "файл.txt")
    yield* write(chineseFile, "original chinese")
    yield* write(cyrillicFile, "original cyrillic")
    const before = yield* snapshot.track()
    expect(before).toBeTruthy()
    yield* write(chineseFile, "modified chinese")
    yield* write(cyrillicFile, "modified cyrillic")
    const patch = yield* snapshot.patch(before!)
    expect(patch.files).toContain(chineseFile)
    expect(patch.files).toContain(cyrillicFile)
    yield* snapshot.revert([patch])
    expect(yield* readText(chineseFile)).toBe("original chinese")
    expect(yield* readText(cyrillicFile)).toBe("original cyrillic")
  }),
  { git: true },
)

it.instance(
  "unicode filenames in subdirectories",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* mkdirp(`${tmp.path}/目录/подкаталог`)
      const deepFile = fwd(tmp.path, "目录", "подкаталог", "文件.txt")
      yield* write(deepFile, "deep unicode content")
      const patch = yield* snapshot.patch(before)
      expect(patch.files).toContain(deepFile)
      yield* snapshot.revert([patch])
      expect(yield* exists(deepFile)).toBe(false)
    }),
  ),
  { git: true },
)

it.instance(
  "very long filenames",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const longFile = fwd(tmp.path, `${"a".repeat(200)}.txt`)
      yield* write(longFile, "long filename content")
      const patch = yield* snapshot.patch(before)
      expect(patch.files).toContain(longFile)
      yield* snapshot.revert([patch])
      expect(yield* exists(longFile)).toBe(false)
    }),
  ),
  { git: true },
)

it.instance(
  "hidden files",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/.hidden`, "hidden content")
      yield* write(`${tmp.path}/.gitignore`, "*.log")
      yield* write(`${tmp.path}/.config`, "config content")
      const patch = yield* snapshot.patch(before)
      expect(patch.files).toContain(fwd(tmp.path, ".hidden"))
      expect(patch.files).toContain(fwd(tmp.path, ".gitignore"))
      expect(patch.files).toContain(fwd(tmp.path, ".config"))
    }),
  ),
  { git: true },
)

it.instance(
  "nested symlinks",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* mkdirp(`${tmp.path}/sub/dir`)
      yield* write(`${tmp.path}/sub/dir/target.txt`, "target content")
      yield* Effect.promise(() => fs.symlink(`${tmp.path}/sub/dir/target.txt`, `${tmp.path}/sub/dir/link.txt`, "file"))
      yield* Effect.promise(() => fs.symlink(`${tmp.path}/sub`, `${tmp.path}/sub-link`, "dir"))
      const patch = yield* snapshot.patch(before)
      expect(patch.files).toContain(fwd(tmp.path, "sub", "dir", "link.txt"))
      expect(patch.files).toContain(fwd(tmp.path, "sub-link"))
    }),
  ),
  { git: true },
)

it.instance(
  "file permissions and ownership changes",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() => fs.chmod(`${tmp.path}/a.txt`, 0o600))
      yield* Effect.promise(() => fs.chmod(`${tmp.path}/a.txt`, 0o755))
      yield* Effect.promise(() => fs.chmod(`${tmp.path}/a.txt`, 0o644))
      expect((yield* snapshot.patch(before)).files.length).toBe(0)
    }),
  ),
  { git: true },
)

it.instance(
  "circular symlinks",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        fs.symlink(`${tmp.path}/circular`, `${tmp.path}/circular`, "dir").catch(() => undefined),
      )
      expect((yield* snapshot.patch(before)).files.length).toBeGreaterThanOrEqual(0)
    }),
  ),
  { git: true },
)

it.live(
  "source project gitignore is respected - ignored files are not snapshotted",
  Effect.gen(function* () {
    const dir = yield* scopedGitTmpdir()
    yield* write(`${dir}/.gitignore`, "*.ignored\nbuild/\nnode_modules/\n")
    yield* write(`${dir}/tracked.txt`, "tracked content")
    yield* write(`${dir}/ignored.ignored`, "ignored content")
    yield* mkdirp(`${dir}/build`)
    yield* write(`${dir}/build/output.js`, "build output")
    yield* write(`${dir}/normal.js`, "normal js")
    yield* exec(dir, ["git", "add", "."])
    yield* exec(dir, ["git", "commit", "-m", "init"])
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      expect(before).toBeTruthy()
      yield* write(`${dir}/tracked.txt`, "modified tracked")
      yield* write(`${dir}/new.ignored`, "new ignored")
      yield* write(`${dir}/new-tracked.txt`, "new tracked")
      yield* write(`${dir}/build/new-build.js`, "new build file")
      const patch = yield* snapshot.patch(before!)
      expect(patch.files).toContain(fwd(dir, "new-tracked.txt"))
      expect(patch.files).toContain(fwd(dir, "tracked.txt"))
      expect(patch.files).not.toContain(fwd(dir, "new.ignored"))
      expect(patch.files).not.toContain(fwd(dir, "ignored.ignored"))
      expect(patch.files).not.toContain(fwd(dir, "build/output.js"))
      expect(patch.files).not.toContain(fwd(dir, "build/new-build.js"))
    }).pipe(provideInstance(dir))
  }),
)

it.live(
  "subdirectory snapshots include scoped changes only",
  Effect.gen(function* () {
    const dir = yield* scopedGitTmpdir()
    const frontend = path.join(dir, "frontend")
    yield* write(`${frontend}/tracked.txt`, "initial")
    yield* write(`${frontend}/deleted.txt`, "initial")
    yield* write(`${dir}/backend/tracked.txt`, "initial")
    yield* write(`${dir}/backend/deleted.txt`, "initial")
    yield* exec(dir, ["git", "add", "."])
    yield* exec(dir, ["git", "commit", "-m", "init"])
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      expect(before).toBeTruthy()
      yield* write(`${frontend}/tracked.txt`, "changed")
      yield* write(`${frontend}/untracked.txt`, "new")
      yield* rm(`${frontend}/deleted.txt`)
      yield* write(`${dir}/backend/tracked.txt`, "changed")
      yield* rm(`${dir}/backend/deleted.txt`)
      const patch = yield* snapshot.patch(before!)
      const diff = yield* snapshot.diff(before!)
      expect(patch.files).toContain(fwd(frontend, "tracked.txt"))
      expect(patch.files).toContain(fwd(frontend, "untracked.txt"))
      expect(patch.files).toContain(fwd(frontend, "deleted.txt"))
      expect(patch.files).not.toContain(fwd(dir, "backend", "tracked.txt"))
      expect(patch.files).not.toContain(fwd(dir, "backend", "deleted.txt"))
      expect(diff).not.toContain("backend/tracked.txt")
      expect(diff).not.toContain("backend/deleted.txt")
    }).pipe(provideInstance(frontend))
  }),
)

nonWindowsIt(
  "subdirectory snapshots treat wildcard characters literally",
  Effect.gen(function* () {
    const dir = yield* scopedGitTmpdir()
    const subdir = path.join(dir, "src*")
    yield* write(`${subdir}/file.txt`, "initial")
    yield* write(`${subdir}/later-ignored.txt`, "initial")
    yield* write(`${dir}/srca/file.txt`, "initial")
    yield* exec(dir, ["git", "add", "."])
    yield* exec(dir, ["git", "commit", "-m", "init"])
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      expect(before).toBeTruthy()
      yield* write(`${subdir}/file.txt`, "changed")
      yield* write(`${subdir}/later-ignored.txt`, "changed")
      yield* write(`${subdir}/.gitignore`, "later-ignored.txt\n")
      yield* write(`${dir}/srca/file.txt`, "changed")
      const patch = yield* snapshot.patch(before!)
      const diff = yield* snapshot.diff(before!)
      expect(patch.files).toContain(fwd(subdir, "file.txt"))
      expect(patch.files).toContain(fwd(subdir, ".gitignore"))
      expect(patch.files).not.toContain(fwd(subdir, "later-ignored.txt"))
      expect(patch.files).not.toContain(fwd(dir, "srca", "file.txt"))
      expect(diff).toContain("src*/later-ignored.txt")
      expect(diff).toContain("deleted file mode")
      expect(diff).not.toContain("srca/file.txt")
    }).pipe(provideInstance(subdir))
  }),
)

nonWindowsIt(
  "subdirectory snapshots treat leading colons literally",
  Effect.gen(function* () {
    const dir = yield* scopedGitTmpdir()
    const subdir = path.join(dir, ":src")
    yield* write(`${subdir}/kept.txt`, "initial")
    yield* write(`${subdir}/later-ignored.txt`, "initial")
    yield* exec(dir, ["git", "add", "."])
    yield* exec(dir, ["git", "commit", "-m", "init"])
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      expect(before).toBeTruthy()
      yield* write(`${subdir}/kept.txt`, "changed")
      yield* write(`${subdir}/later-ignored.txt`, "changed")
      yield* write(`${subdir}/.gitignore`, "later-ignored.txt\n")
      const patch = yield* snapshot.patch(before!)
      const diff = yield* snapshot.diff(before!)
      expect(patch.files).toContain(fwd(subdir, "kept.txt"))
      expect(patch.files).toContain(fwd(subdir, ".gitignore"))
      expect(patch.files).not.toContain(fwd(subdir, "later-ignored.txt"))
      expect(diff).toContain(":src/later-ignored.txt")
      expect(diff).toContain("deleted file mode")
    }).pipe(provideInstance(subdir))
  }),
)

for (const color of ["auto", "always"])
  it.instance(
    `diff names a file that git ignores by now, without its content, with color.ui=${color}`,
    Effect.gen(function* () {
      const tmp = yield* bootstrap()
      yield* write(`${tmp.path}/.env`, "SECRET\n@@ -1 +1 @@\n-- SECRET\n")
      yield* write(`${tmp.path}/gone.txt`, "GONE")
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      yield* storeGit(yield* snapshotStore(tmp.path), ["config", "color.ui", color])
      yield* write(`${tmp.path}/a.txt`, "CHANGED")
      yield* rm(`${tmp.path}/gone.txt`)
      yield* write(`${tmp.path}/.gitignore`, ".env\n")

      const diff = yield* snapshot.diff(before!)
      expect(diff).toContain("+CHANGED")
      expect(diff).toContain("-GONE")
      expect(diff).toContain("+.env")
      expect(diff).toContain("--- a/.env")
      expect(diff).not.toContain("SECRET")
    }),
    { git: true },
  )

it.instance(
  "diffs leave out the content of ignored files also when a link stands in place of a folder",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    yield* write(`${tmp.path}/.env`, "SECRET")
    yield* write(`${tmp.path}/config/keys.txt`, "BEHIND THE LINK")
    yield* mkdirp(`${tmp.path}/elsewhere`)
    const snapshot = yield* Snapshot.Service
    const before = yield* snapshot.track()
    yield* write(`${tmp.path}/a.txt`, "CHANGED")
    yield* write(`${tmp.path}/.gitignore`, ".env\n")
    yield* rm(`${tmp.path}/config`)
    yield* Effect.promise(() => fs.symlink("elsewhere", `${tmp.path}/config`))

    const diff = yield* snapshot.diff(before!)
    expect(diff).toContain("+CHANGED")
    expect(diff).toContain("+++ b/config\n")
    expect(diff.split("--- a/config/keys.txt")).toHaveLength(2)
    expect(diff).not.toContain("SECRET")
    expect(diff).not.toContain("BEHIND THE LINK")

    const after = yield* snapshot.track()
    const files = new Map((yield* snapshot.diffFull(before!, after!)).map((item) => [item.file, item]))
    expect(files.get("a.txt")?.patch).toContain("+CHANGED")
    expect(files.has(".env")).toBe(false)
    expect(files.get("config/keys.txt")).toMatchObject({ status: "deleted", patch: "", additions: 0, deletions: 0 })
  }),
  { git: true },
)

it.instance(
  "diffs leave out the content of a file that was ignored on only one side",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    yield* write(`${tmp.path}/.env`, "SECRET\n")
    yield* write(`${tmp.path}/.gitignore`, ".env\n")
    const folders = process.platform === "win32" ? ["sub"] : ["sub", ":odd", "[a] ż"]
    for (const folder of folders) {
      yield* write(`${tmp.path}/${folder}/key.pem`, "SECRET\n")
      yield* write(`${tmp.path}/${folder}/.gitignore`, "*.pem\n")
    }
    const snapshot = yield* Snapshot.Service
    const hides = yield* snapshot.track()
    // As the undo of a turn that had added the rules.
    yield* rm(`${tmp.path}/.gitignore`)
    for (const folder of folders) yield* rm(`${tmp.path}/${folder}/.gitignore`)
    yield* write(`${tmp.path}/sub/new.txt`, "ORDINARY\n")

    const diff = yield* snapshot.diff(hides!)
    expect(diff).not.toContain("SECRET")
    expect(diff).toContain("diff --git a/.env b/.env\n")
    expect(diff).toContain("diff --git a/sub/key.pem b/sub/key.pem\n")
    expect(diff).toContain("+ORDINARY")

    const shows = yield* snapshot.track()
    for (const [from, to, status] of [[hides, shows, "added"], [shows, hides, "deleted"]] as const) {
      const files = new Map((yield* snapshot.diffFull(from!, to!)).map((item) => [item.file, item]))
      for (const file of [".env", ...folders.map((folder) => `${folder}/key.pem`)])
        expect(files.get(file)).toMatchObject({ status, patch: "", additions: 0, deletions: 0 })
      expect(files.get("sub/new.txt")?.patch).toContain("ORDINARY")
    }
  }),
  { git: true },
)

it.instance(
  "gitignore changes",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/.gitignore`, "*.ignored")
      yield* write(`${tmp.path}/test.ignored`, "ignored content")
      yield* write(`${tmp.path}/normal.txt`, "normal content")
      const patch = yield* snapshot.patch(before)
      expect(patch.files).toContain(fwd(tmp.path, ".gitignore"))
      expect(patch.files).toContain(fwd(tmp.path, "normal.txt"))
      expect(patch.files).not.toContain(fwd(tmp.path, "test.ignored"))
    }),
  ),
  { git: true },
)

it.instance(
  "files tracked in snapshot but now gitignored are filtered out",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    yield* write(`${tmp.path}/later-ignored.txt`, "initial content")
    const before = yield* snapshot.track()
    expect(before).toBeTruthy()
    yield* write(`${tmp.path}/later-ignored.txt`, "modified content")
    yield* write(`${tmp.path}/.gitignore`, "later-ignored.txt\n")
    yield* write(`${tmp.path}/still-tracked.txt`, "new tracked file")
    const patch = yield* snapshot.patch(before!)
    expect(patch.files).not.toContain(fwd(tmp.path, "later-ignored.txt"))
    expect(patch.files).toContain(fwd(tmp.path, ".gitignore"))
    expect(patch.files).toContain(fwd(tmp.path, "still-tracked.txt"))
  }),
  { git: true },
)

it.instance(
  "gitignore updated between track calls filters from diff",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/a.txt`, "modified content")
      yield* write(`${tmp.path}/.gitignore`, "a.txt\n")
      yield* write(`${tmp.path}/b.txt`, "also modified")
      const after = yield* snapshot.track()
      expect(after).toBeTruthy()
      const diffs = yield* snapshot.diffFull(before, after!)
      expect(diffs.some((x) => x.file === "a.txt")).toBe(false)
      expect(diffs.some((x) => x.file === ".gitignore")).toBe(true)
      expect(diffs.some((x) => x.file === "b.txt")).toBe(true)
    }),
  ),
  { git: true },
)

it.instance(
  "git info exclude changes",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const file = `${tmp.path}/.git/info/exclude`
      yield* write(file, `${(yield* Effect.promise(() => Bun.file(file).text())).trimEnd()}\nignored.txt\n`)
      yield* write(`${tmp.path}/ignored.txt`, "ignored content")
      yield* write(`${tmp.path}/normal.txt`, "normal content")
      const patch = yield* snapshot.patch(before)
      expect(patch.files).toContain(fwd(tmp.path, "normal.txt"))
      expect(patch.files).not.toContain(fwd(tmp.path, "ignored.txt"))
      const after = yield* snapshot.track()
      const diffs = yield* snapshot.diffFull(before, after!)
      expect(diffs.some((x) => x.file === "normal.txt")).toBe(true)
      expect(diffs.some((x) => x.file === "ignored.txt")).toBe(false)
    }),
  ),
  { git: true },
)

it.instance(
  "git info exclude keeps global excludes",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const global = `${tmp.path}/global.ignore`
    const config = `${tmp.path}/global.gitconfig`
    yield* write(global, "global.tmp\n")
    yield* write(config, `[core]\n\texcludesFile = ${global.replaceAll("\\", "/")}\n`)
    yield* withGitConfigGlobal(
      config,
      Effect.gen(function* () {
        const snapshot = yield* Snapshot.Service
        const before = yield* snapshot.track()
        expect(before).toBeTruthy()
        const file = `${tmp.path}/.git/info/exclude`
        yield* write(file, `${(yield* Effect.promise(() => Bun.file(file).text())).trimEnd()}\ninfo.tmp\n`)
        yield* write(`${tmp.path}/global.tmp`, "global content")
        yield* write(`${tmp.path}/info.tmp`, "info content")
        yield* write(`${tmp.path}/normal.txt`, "normal content")
        const patch = yield* snapshot.patch(before!)
        expect(patch.files).toContain(fwd(tmp.path, "normal.txt"))
        expect(patch.files).not.toContain(fwd(tmp.path, "global.tmp"))
        expect(patch.files).not.toContain(fwd(tmp.path, "info.tmp"))
      }),
    )
  }),
  { git: true },
)

it.instance(
  "concurrent file operations during patch",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      const fiber = yield* Effect.gen(function* () {
        for (let i = 0; i < 10; i++) {
          yield* write(`${tmp.path}/concurrent${i}.txt`, `concurrent${i}`)
          yield* Effect.sleep("1 millis")
        }
      }).pipe(Effect.forkScoped)
      const patch = yield* snapshot.patch(before)
      yield* Fiber.join(fiber)
      expect(patch.files.length).toBeGreaterThanOrEqual(0)
    }),
  ),
  { git: true },
)

it.live(
  "snapshot state isolation between projects",
  Effect.gen(function* () {
    const tmp1 = yield* bootstrapScoped()
    const tmp2 = yield* bootstrapScoped()
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before1 = yield* snapshot.track()
      yield* write(`${tmp1.path}/project1.txt`, "project1 content")
      const patch1 = yield* snapshot.patch(before1!)
      expect(patch1.files).toContain(fwd(tmp1.path, "project1.txt"))
    }).pipe(provideInstance(tmp1.path))
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before2 = yield* snapshot.track()
      yield* write(`${tmp2.path}/project2.txt`, "project2 content")
      const patch2 = yield* snapshot.patch(before2!)
      expect(patch2.files).toContain(fwd(tmp2.path, "project2.txt"))
      expect(patch2.files).not.toContain(fwd(tmp1.path, "project1.txt"))
    }).pipe(provideInstance(tmp2.path))
  }),
)

it.live(
  "patch detects changes in secondary worktree",
  Effect.gen(function* () {
    const tmp = yield* bootstrapScoped()
    const worktreePath = `${tmp.path}-worktree`
    yield* exec(tmp.path, ["git", "worktree", "add", worktreePath, "HEAD"])
    yield* Effect.addFinalizer(() => cleanupWorktree(tmp.path, worktreePath))
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      expect(yield* snapshot.track()).toBeTruthy()
    }).pipe(provideInstance(tmp.path))
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      expect(before).toBeTruthy()
      const worktreeFile = fwd(worktreePath, "worktree.txt")
      yield* write(worktreeFile, "worktree content")
      expect((yield* snapshot.patch(before!)).files).toContain(worktreeFile)
    }).pipe(provideInstance(worktreePath))
  }),
)

it.live(
  "revert only removes files in invoking worktree",
  Effect.gen(function* () {
    const tmp = yield* bootstrapScoped()
    const worktreePath = `${tmp.path}-worktree`
    const primaryFile = `${tmp.path}/worktree.txt`
    yield* exec(tmp.path, ["git", "worktree", "add", worktreePath, "HEAD"])
    yield* Effect.addFinalizer(() => cleanupWorktree(tmp.path, worktreePath, [primaryFile]))
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      expect(yield* snapshot.track()).toBeTruthy()
    }).pipe(provideInstance(tmp.path))
    yield* write(primaryFile, "primary content")
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      expect(before).toBeTruthy()
      const worktreeFile = fwd(worktreePath, "worktree.txt")
      yield* write(worktreeFile, "worktree content")
      const patch = yield* snapshot.patch(before!)
      yield* snapshot.revert([patch])
      expect(yield* exists(worktreeFile)).toBe(false)
    }).pipe(provideInstance(worktreePath))
    expect(yield* readText(primaryFile)).toBe("primary content")
  }),
)

it.live(
  "diff reports worktree-only/shared edits and ignores primary-only",
  Effect.gen(function* () {
    const tmp = yield* bootstrapScoped()
    const worktreePath = `${tmp.path}-worktree`
    yield* exec(tmp.path, ["git", "worktree", "add", worktreePath, "HEAD"])
    yield* Effect.addFinalizer(() =>
      cleanupWorktree(tmp.path, worktreePath, [`${tmp.path}/shared.txt`, `${tmp.path}/primary-only.txt`]),
    )
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      expect(yield* snapshot.track()).toBeTruthy()
    }).pipe(provideInstance(tmp.path))
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const before = yield* snapshot.track()
      expect(before).toBeTruthy()
      yield* write(`${worktreePath}/worktree-only.txt`, "worktree diff content")
      yield* write(`${worktreePath}/shared.txt`, "worktree edit")
      yield* write(`${tmp.path}/shared.txt`, "primary edit")
      yield* write(`${tmp.path}/primary-only.txt`, "primary change")
      const diff = yield* snapshot.diff(before!)
      expect(diff).toContain("worktree-only.txt")
      expect(diff).toContain("shared.txt")
      expect(diff).not.toContain("primary-only.txt")
    }).pipe(provideInstance(worktreePath))
  }),
)

it.instance(
  "track with no changes returns same hash",
  withTrackedSnapshot(({ snapshot, before }) =>
    Effect.gen(function* () {
      expect(yield* snapshot.track()).toBe(before)
      expect(yield* snapshot.track()).toBe(before)
    }),
  ),
  { git: true },
)

it.instance(
  "diff function with various changes",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* rm(`${tmp.path}/a.txt`)
      yield* write(`${tmp.path}/new.txt`, "new content")
      yield* write(`${tmp.path}/b.txt`, "modified content")
      const diff = yield* snapshot.diff(before)
      expect(diff).toContain("a.txt")
      expect(diff).toContain("b.txt")
      expect(diff).toContain("new.txt")
    }),
  ),
  { git: true },
)

it.instance(
  "restore function",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* rm(`${tmp.path}/a.txt`)
      yield* write(`${tmp.path}/new.txt`, "new content")
      yield* write(`${tmp.path}/b.txt`, "modified")
      yield* snapshot.restore(before)
      expect(yield* exists(`${tmp.path}/a.txt`)).toBe(true)
      expect(yield* readText(`${tmp.path}/a.txt`)).toBe(tmp.extra.aContent)
      expect(yield* exists(`${tmp.path}/new.txt`)).toBe(true)
      expect(yield* readText(`${tmp.path}/b.txt`)).toBe(tmp.extra.bContent)
    }),
  ),
  { git: true },
)

it.instance(
  "revert should not delete files that existed but were deleted in snapshot",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    const snapshot1 = yield* snapshot.track()
    expect(snapshot1).toBeTruthy()
    yield* rm(`${tmp.path}/a.txt`)
    const snapshot2 = yield* snapshot.track()
    expect(snapshot2).toBeTruthy()
    yield* write(`${tmp.path}/a.txt`, "recreated content")
    const patch = yield* snapshot.patch(snapshot2!)
    expect(patch.files).toContain(fwd(tmp.path, "a.txt"))
    yield* snapshot.revert([patch])
    expect(yield* exists(`${tmp.path}/a.txt`)).toBe(false)
  }),
  { git: true },
)

it.instance(
  "revert preserves file that existed in snapshot when deleted then recreated",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    yield* write(`${tmp.path}/existing.txt`, "original content")
    const hash = yield* snapshot.track()
    expect(hash).toBeTruthy()
    yield* rm(`${tmp.path}/existing.txt`)
    yield* write(`${tmp.path}/existing.txt`, "recreated")
    yield* write(`${tmp.path}/newfile.txt`, "new")
    const patch = yield* snapshot.patch(hash!)
    expect(patch.files).toContain(fwd(tmp.path, "existing.txt"))
    expect(patch.files).toContain(fwd(tmp.path, "newfile.txt"))
    yield* snapshot.revert([patch])
    expect(yield* exists(`${tmp.path}/newfile.txt`)).toBe(false)
    expect(yield* exists(`${tmp.path}/existing.txt`)).toBe(true)
    expect(yield* readText(`${tmp.path}/existing.txt`)).toBe("original content")
  }),
  { git: true },
)

it.instance(
  "diffFull sets status based on git change type",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    yield* write(`${tmp.path}/grow.txt`, "one\n")
    yield* write(`${tmp.path}/trim.txt`, "line1\nline2\n")
    yield* write(`${tmp.path}/delete.txt`, "gone")
    const before = yield* snapshot.track()
    expect(before).toBeTruthy()
    yield* write(`${tmp.path}/grow.txt`, "one\ntwo\n")
    yield* write(`${tmp.path}/trim.txt`, "line1\n")
    yield* rm(`${tmp.path}/delete.txt`)
    yield* write(`${tmp.path}/added.txt`, "new")
    const after = yield* snapshot.track()
    expect(after).toBeTruthy()
    const diffs = yield* snapshot.diffFull(before!, after!)
    expect(diffs.length).toBe(4)
    expect(diffs.find((d) => d.file === "added.txt")!.status).toBe("added")
    expect(diffs.find((d) => d.file === "delete.txt")!.status).toBe("deleted")
    const grow = diffs.find((d) => d.file === "grow.txt")!
    expect(grow.status).toBe("modified")
    expect(grow.additions).toBeGreaterThan(0)
    expect(grow.deletions).toBe(0)
    const trim = diffs.find((d) => d.file === "trim.txt")!
    expect(trim.status).toBe("modified")
    expect(trim.additions).toBe(0)
    expect(trim.deletions).toBeGreaterThan(0)
  }),
  { git: true },
)

it.instance(
  "diffFull with new file additions",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/new.txt`, "new content")
      const after = yield* snapshot.track()
      expect(after).toBeTruthy()
      const diffs = yield* snapshot.diffFull(before, after!)
      expect(diffs.length).toBe(1)
      expect(diffs[0].file).toBe("new.txt")
      expect(diffs[0].patch).toContain("+new content")
      expect(diffs[0].additions).toBe(1)
      expect(diffs[0].deletions).toBe(0)
    }),
  ),
  { git: true },
)

it.instance(
  "diffFull with a large interleaved mixed diff",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    const ids = Array.from({ length: MIXED_BATCH_GROUP_COUNT }, (_, i) => i.toString().padStart(3, "0"))
    const mod = ids.map((id) => fwd(tmp.path, "mix", `${id}-mod.txt`))
    const del = ids.map((id) => fwd(tmp.path, "mix", `${id}-del.txt`))
    const add = ids.map((id) => fwd(tmp.path, "mix", `${id}-add.txt`))
    const bin = ids.map((id) => fwd(tmp.path, "mix", `${id}-bin.bin`))
    yield* mkdirp(`${tmp.path}/mix`)
    yield* Effect.all(
      [
        ...mod.map((file, i) => write(file, `before-${ids[i]}-é\n🙂\nline`)),
        ...del.map((file, i) => write(file, `gone-${ids[i]}\n你好`)),
        ...bin.map((file, i) => write(file, new Uint8Array([0, i, 255, i % 251]))),
      ],
      { concurrency: "unbounded" },
    )
    const before = yield* snapshot.track()
    expect(before).toBeTruthy()
    yield* Effect.all(
      [
        ...mod.map((file, i) => write(file, `after-${ids[i]}-é\n🚀\nline`)),
        ...add.map((file, i) => write(file, `new-${ids[i]}\nこんにちは`)),
        ...bin.map((file, i) => write(file, new Uint8Array([9, i, 8, i % 251]))),
        ...del.map((file) => rm(file)),
      ],
      { concurrency: "unbounded" },
    )
    const after = yield* snapshot.track()
    expect(after).toBeTruthy()
    const diffs = yield* snapshot.diffFull(before!, after!)
    expect(diffs).toHaveLength(ids.length * 4)
    const map = new Map(diffs.map((item) => [item.file, item]))
    for (let i = 0; i < ids.length; i++) {
      const m = map.get(fwd("mix", `${ids[i]}-mod.txt`))
      expect(m).toBeDefined()
      expect(m!.patch).toContain(`-before-${ids[i]}-é`)
      expect(m!.patch).toContain(`+after-${ids[i]}-é`)
      expect(m!.status).toBe("modified")
      const d = map.get(fwd("mix", `${ids[i]}-del.txt`))
      expect(d).toBeDefined()
      expect(d!.patch).toContain(`-gone-${ids[i]}`)
      expect(d!.status).toBe("deleted")
      const a = map.get(fwd("mix", `${ids[i]}-add.txt`))
      expect(a).toBeDefined()
      expect(a!.patch).toContain(`+new-${ids[i]}`)
      expect(a!.status).toBe("added")
      const b = map.get(fwd("mix", `${ids[i]}-bin.bin`))
      expect(b).toBeDefined()
      expect(b!.patch).toBe("")
      expect(b!.additions).toBe(0)
      expect(b!.deletions).toBe(0)
      expect(b!.status).toBe("modified")
    }
  }),
  { git: true },
)

it.instance(
  "diffFull preserves git diff order across batch boundaries",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    const ids = Array.from({ length: OVER_BATCH_COUNT }, (_, i) => i.toString().padStart(3, "0"))
    yield* mkdirp(`${tmp.path}/order`)
    yield* Effect.all(
      ids.map((id) => write(`${tmp.path}/order/${id}.txt`, `before-${id}`)),
      { concurrency: "unbounded" },
    )
    const before = yield* snapshot.track()
    expect(before).toBeTruthy()
    yield* Effect.all(
      ids.map((id) => write(`${tmp.path}/order/${id}.txt`, `after-${id}`)),
      { concurrency: "unbounded" },
    )
    const after = yield* snapshot.track()
    expect(after).toBeTruthy()
    expect((yield* snapshot.diffFull(before!, after!)).map((item) => item.file)).toEqual(
      ids.map((id) => `order/${id}.txt`),
    )
  }),
  { git: true },
)

it.instance(
  "diffFull keeps only the lines around a change",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    const lines = Array.from({ length: 50_000 }, (_, index) => `line ${index + 1}`)
    yield* write(`${tmp.path}/large.txt`, lines.join("\n") + "\n")
    yield* write(`${tmp.path}/top.txt`, lines.slice(0, 100).join("\n") + "\n")
    const before = yield* snapshot.track()
    yield* write(`${tmp.path}/large.txt`, lines.with(24_999, "changed").join("\n") + "\n")
    yield* write(`${tmp.path}/new.txt`, "one\ntwo\n")
    yield* write(`${tmp.path}/top.txt`, lines.slice(0, 100).with(0, "changed").join("\n") + "\n")
    const after = yield* snapshot.track()

    const [large, added, top] = yield* snapshot.diffFull(before!, after!)
    expect(large).toEqual({
      file: "large.txt",
      patch: [
        "Index: large.txt",
        "===================================================================",
        "--- large.txt",
        "+++ large.txt",
        "@@ -24997,7 +24997,7 @@",
        " line 24997",
        " line 24998",
        " line 24999",
        "-line 25000",
        "+changed",
        " line 25001",
        " line 25002",
        " line 25003",
        "",
      ].join("\n"),
      additions: 1,
      deletions: 1,
      status: "modified",
    })
    // The tab after the names tells the web app that a patch holds the whole file.
    expect(added?.patch).toContain("--- new.txt\t\n+++ new.txt\t\n@@ -0,0 +1,2 @@")
    expect(top?.patch).toContain("--- top.txt\n+++ top.txt\n@@ -1,4 +1,4 @@")
  }),
  { git: true },
)

it.instance(
  "diffFull leaves out patches that do not fit the bound",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    const before = yield* snapshot.track()
    yield* write(`${tmp.path}/new-1.txt`, "small\n")
    yield* write(`${tmp.path}/new-2.txt`, "0123456789\n".repeat(Math.ceil(Snapshot.maxPatchBytes / 11)))
    yield* write(`${tmp.path}/new-3.txt`, "small\n")
    const after = yield* snapshot.track()

    const diffs = yield* snapshot.diffFull(before!, after!)
    expect(diffs.map((item) => [item.file, item.status, item.additions, item.patch === ""])).toEqual([
      ["new-1.txt", "added", 1, false],
      ["new-2.txt", "added", Math.ceil(Snapshot.maxPatchBytes / 11), true],
      ["new-3.txt", "added", 1, false],
    ])
  }),
  { git: true },
)

it.instance(
  "diffFull bounds patches by their size in stored JSON",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    const before = yield* snapshot.track()
    // JSON writes each tab as two bytes, so this fits the bound as text only.
    yield* write(`${tmp.path}/tabs.txt`, ("\t".repeat(99) + "\n").repeat(Math.ceil((Snapshot.maxPatchBytes * 0.6) / 100)))
    const after = yield* snapshot.track()

    expect((yield* snapshot.diffFull(before!, after!)).map((item) => [item.file, item.patch])).toEqual([["tabs.txt", ""]])
  }),
  { git: true },
)

for (const became of ["a symlink", "a file"] as const)
  it.instance(
    `diffFull patches a path with thousands of lines that became ${became}`,
    Effect.gen(function* () {
      const tmp = yield* bootstrap()
      const snapshot = yield* Snapshot.Service
      const states = [
        write(`${tmp.path}/large.txt`, Array.from({ length: 5_000 }, (_, i) => `line ${i}\n`).join("")),
        Effect.promise(() => fs.symlink("elsewhere", `${tmp.path}/large.txt`, "file")),
      ]
      const [first, second] = became === "a symlink" ? states : states.toReversed()
      yield* first
      const before = yield* snapshot.track()
      yield* rm(`${tmp.path}/large.txt`)
      yield* second
      const after = yield* snapshot.track()

      const [large] = yield* snapshot.diffFull(before!, after!)
      const [text, link] = became === "a symlink" ? ["-", "+"] : ["+", "-"]
      expect(large).toMatchObject({
        file: "large.txt", status: "modified",
        additions: text === "+" ? 5_000 : 1, deletions: text === "-" ? 5_000 : 1,
      })
      const lines = large?.patch?.split("\n") ?? []
      expect(lines.filter((line) => line.startsWith(`${text}line `))).toHaveLength(5_000)
      expect(lines).toContain(`${link}elsewhere`)
    }),
    { git: true },
  )

it.instance(
  "diffFull patches a file with thousands of changed lines",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    const lines = Array.from({ length: 6_000 }, (_, index) => `line ${index + 1}`)
    const next = lines.map((line, index) => (index >= 1_000 && index < 5_000 ? `changed ${index + 1}` : line))
    yield* write(`${tmp.path}/large.txt`, lines.join("\n"))
    const before = yield* snapshot.track()
    yield* write(`${tmp.path}/large.txt`, next.with(-1, "last").join("\n"))
    const after = yield* snapshot.track()

    const [large] = yield* snapshot.diffFull(before!, after!)
    expect(large).toMatchObject({ file: "large.txt", additions: 4_001, deletions: 4_001, status: "modified" })
    expect(large?.patch).toStartWith("Index: large.txt\n")
    expect(large?.patch).toContain("\n--- large.txt\n+++ large.txt\n@@ -998,4006 +998,4006 @@")
    expect(applyPatch(lines.join("\n"), large?.patch ?? "")).toBe(next.with(-1, "last").join("\n"))
  }),
  { git: true },
)

nonWindowsInstance(
  "diffFull patches files whose names git would quote",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    const names = ['quote".txt', "tab\tname.txt", "two\nlines.txt"]
    yield* Effect.forEach(names, (name) => write(`${tmp.path}/${name}`, "one\n"))
    const before = yield* snapshot.track()
    yield* Effect.forEach(names, (name) => write(`${tmp.path}/${name}`, "two\n"))
    const after = yield* snapshot.track()

    const diffs = yield* snapshot.diffFull(before!, after!)
    expect(diffs.map((item) => [item.file, item.additions, item.status])).toEqual(
      names.map((name) => [name, 1, "modified"]),
    )
    for (const item of diffs) {
      expect(parsePatch(item.patch ?? "")).toHaveLength(1)
      expect(applyPatch("one\n", item.patch ?? "")).toBe("two\n")
    }
  }),
  { git: true },
)

it.instance(
  "diffFull with file modifications",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/b.txt`, "modified content")
      const after = yield* snapshot.track()
      expect(after).toBeTruthy()
      const diffs = yield* snapshot.diffFull(before, after!)
      expect(diffs.length).toBe(1)
      expect(diffs[0].file).toBe("b.txt")
      expect(diffs[0].patch).toContain(`-${tmp.extra.bContent}`)
      expect(diffs[0].patch).toContain("+modified content")
      expect(diffs[0].additions).toBeGreaterThan(0)
      expect(diffs[0].deletions).toBeGreaterThan(0)
    }),
  ),
  { git: true },
)

it.instance(
  "diffFull with file deletions",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* rm(`${tmp.path}/a.txt`)
      const after = yield* snapshot.track()
      expect(after).toBeTruthy()
      const diffs = yield* snapshot.diffFull(before, after!)
      expect(diffs.length).toBe(1)
      expect(diffs[0].file).toBe("a.txt")
      expect(diffs[0].patch).toContain(`-${tmp.extra.aContent}`)
      expect(diffs[0].additions).toBe(0)
      expect(diffs[0].deletions).toBe(1)
    }),
  ),
  { git: true },
)

it.instance(
  "diffFull with multiple line additions",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/multi.txt`, "line1\nline2\nline3")
      const after = yield* snapshot.track()
      expect(after).toBeTruthy()
      const diffs = yield* snapshot.diffFull(before, after!)
      expect(diffs.length).toBe(1)
      expect(diffs[0].file).toBe("multi.txt")
      expect(diffs[0].patch).toContain("+line1")
      expect(diffs[0].patch).toContain("+line3")
      expect(diffs[0].additions).toBe(3)
      expect(diffs[0].deletions).toBe(0)
    }),
  ),
  { git: true },
)

it.instance(
  "diffFull with addition and deletion",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/added.txt`, "added content")
      yield* rm(`${tmp.path}/a.txt`)
      const after = yield* snapshot.track()
      expect(after).toBeTruthy()
      const diffs = yield* snapshot.diffFull(before, after!)
      expect(diffs.length).toBe(2)
      const added = diffs.find((d) => d.file === "added.txt")!
      expect(added.patch).toContain("+added content")
      expect(added.additions).toBe(1)
      expect(added.deletions).toBe(0)
      const removed = diffs.find((d) => d.file === "a.txt")!
      expect(removed.patch).toContain(`-${tmp.extra.aContent}`)
      expect(removed.additions).toBe(0)
      expect(removed.deletions).toBe(1)
    }),
  ),
  { git: true },
)

it.instance(
  "diffFull with multiple additions and deletions",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/multi1.txt`, "line1\nline2\nline3")
      yield* write(`${tmp.path}/multi2.txt`, "single line")
      yield* rm(`${tmp.path}/a.txt`)
      yield* rm(`${tmp.path}/b.txt`)
      const after = yield* snapshot.track()
      expect(after).toBeTruthy()
      const diffs = yield* snapshot.diffFull(before, after!)
      expect(diffs.length).toBe(4)
      expect(diffs.find((d) => d.file === "multi1.txt")!.additions).toBe(3)
      expect(diffs.find((d) => d.file === "multi1.txt")!.deletions).toBe(0)
      expect(diffs.find((d) => d.file === "multi2.txt")!.additions).toBe(1)
      expect(diffs.find((d) => d.file === "multi2.txt")!.deletions).toBe(0)
      expect(diffs.find((d) => d.file === "a.txt")!.additions).toBe(0)
      expect(diffs.find((d) => d.file === "a.txt")!.deletions).toBe(1)
      expect(diffs.find((d) => d.file === "b.txt")!.additions).toBe(0)
      expect(diffs.find((d) => d.file === "b.txt")!.deletions).toBe(1)
    }),
  ),
  { git: true },
)

it.instance(
  "diffFull with no changes",
  withTrackedSnapshot(({ snapshot, before }) =>
    Effect.gen(function* () {
      const after = yield* snapshot.track()
      expect(after).toBeTruthy()
      expect((yield* snapshot.diffFull(before, after!)).length).toBe(0)
    }),
  ),
  { git: true },
)

it.instance(
  "diffFull with binary file changes",
  withTrackedSnapshot(({ tmp, snapshot, before }) =>
    Effect.gen(function* () {
      yield* write(`${tmp.path}/binary.bin`, new Uint8Array([0x00, 0x01, 0x02, 0x03]))
      const after = yield* snapshot.track()
      expect(after).toBeTruthy()
      const diffs = yield* snapshot.diffFull(before, after!)
      expect(diffs.length).toBe(1)
      expect(diffs[0].file).toBe("binary.bin")
      expect(diffs[0].patch).toBe("")
    }),
  ),
  { git: true },
)

it.instance(
  "diffFull with whitespace changes",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    yield* write(`${tmp.path}/whitespace.txt`, "line1\nline2")
    const before = yield* snapshot.track()
    expect(before).toBeTruthy()
    yield* write(`${tmp.path}/whitespace.txt`, "line1\n\nline2\n")
    const after = yield* snapshot.track()
    expect(after).toBeTruthy()
    const diffs = yield* snapshot.diffFull(before!, after!)
    expect(diffs.length).toBe(1)
    expect(diffs[0].file).toBe("whitespace.txt")
    expect(diffs[0].additions).toBeGreaterThan(0)
  }),
  { git: true },
)

it.instance(
  "revert with overlapping files across patches uses first patch hash",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    yield* write(`${tmp.path}/shared.txt`, "v1")
    const snap1 = yield* snapshot.track()
    expect(snap1).toBeTruthy()
    yield* write(`${tmp.path}/shared.txt`, "v2")
    const snap2 = yield* snapshot.track()
    expect(snap2).toBeTruthy()
    yield* write(`${tmp.path}/shared.txt`, "v3")
    const patch1 = yield* snapshot.patch(snap1!)
    const patch2 = yield* snapshot.patch(snap2!)
    expect(patch1.files).toContain(fwd(tmp.path, "shared.txt"))
    expect(patch2.files).toContain(fwd(tmp.path, "shared.txt"))
    yield* snapshot.revert([patch1, patch2])
    expect(yield* readText(`${tmp.path}/shared.txt`)).toBe("v1")
  }),
  { git: true },
)

it.instance(
  "revert preserves patch order when the same hash appears again",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    yield* mkdirp(`${tmp.path}/foo`)
    yield* write(`${tmp.path}/foo/bar`, "v1")
    yield* write(`${tmp.path}/a.txt`, "v1")
    const snap1 = yield* snapshot.track()
    expect(snap1).toBeTruthy()
    yield* rm(`${tmp.path}/foo`)
    yield* write(`${tmp.path}/foo`, "v2")
    yield* write(`${tmp.path}/a.txt`, "v2")
    const snap2 = yield* snapshot.track()
    expect(snap2).toBeTruthy()
    yield* rm(`${tmp.path}/foo`)
    yield* write(`${tmp.path}/a.txt`, "v3")
    yield* snapshot.revert([
      { hash: snap1!, files: [fwd(tmp.path, "a.txt")] },
      { hash: snap2!, files: [fwd(tmp.path, "foo")] },
      { hash: snap1!, files: [fwd(tmp.path, "foo", "bar")] },
    ])
    expect(yield* readText(`${tmp.path}/a.txt`)).toBe("v1")
    expect((yield* Effect.promise(() => fs.stat(`${tmp.path}/foo`))).isDirectory()).toBe(true)
    expect(yield* readText(`${tmp.path}/foo/bar`)).toBe("v1")
  }),
  { git: true },
)

it.instance(
  "revert handles large mixed batches across chunk boundaries",
  Effect.gen(function* () {
    const tmp = yield* bootstrap()
    const snapshot = yield* Snapshot.Service
    const base = Array.from({ length: OVER_BATCH_COUNT }, (_, i) => fwd(tmp.path, "batch", `${i}.txt`))
    const fresh = [fwd(tmp.path, "fresh", "0.txt")]
    yield* mkdirp(`${tmp.path}/batch`)
    yield* mkdirp(`${tmp.path}/fresh`)
    yield* Effect.all(
      base.map((file, i) => write(file, `base-${i}`)),
      { concurrency: "unbounded" },
    )
    const snap = yield* snapshot.track()
    expect(snap).toBeTruthy()
    yield* Effect.all(
      [...base.map((file, i) => write(file, `next-${i}`)), ...fresh.map((file, i) => write(file, `fresh-${i}`))],
      { concurrency: "unbounded" },
    )
    const patch = yield* snapshot.patch(snap!)
    expect(patch.files.length).toBe(base.length + fresh.length)
    yield* snapshot.revert([patch])
    for (let i = 0; i < base.length; i++) expect(yield* readText(base[i])).toBe(`base-${i}`)
    for (const file of fresh) expect(yield* exists(file)).toBe(false)
  }),
  { git: true },
)
