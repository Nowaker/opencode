import { expect } from "bun:test"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppProcess } from "@opencode-ai/core/process"
import { Effect, Layer } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { $ } from "bun"
import fs from "fs/promises"
import path from "path"
import { Snapshot } from "../../src/snapshot"
import { provideInstance, testInstanceStoreLayer, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(LayerNode.compile(CrossSpawnSpawner.node), testInstanceStoreLayer))

type Store = {
  readonly directory: string
  readonly snapshot: Snapshot.Interface
  readonly write: (file: string, text: string) => Effect.Effect<void>
  /** Runs git on the snapshot store itself, as another opencode process on the same worktree does. */
  readonly git: (...args: string[]) => Effect.Effect<void>
  /** Runs `work` and tells whether it scanned the worktree into the store. */
  readonly scans: <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<{ value: A; scans: number }, E, R>
}

const withStore = <E, R>(check: (store: Store) => Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    const directory = yield* tmpdirScoped({ git: true })
    const real = yield* ChildProcessSpawner.ChildProcessSpawner
    let count = 0
    let gitdir = ""
    const spawner = ChildProcessSpawner.make((command) => {
      if (ChildProcess.isStandardCommand(command) && command.args.includes("--work-tree")) {
        if (command.args.includes("diff-files")) count++
        if (command.args.includes("write-tree")) gitdir = command.args[command.args.indexOf("--git-dir") + 1] ?? ""
      }
      return real.spawn(command)
    })
    const processLayer = Layer.fresh(
      LayerNode.compile(AppProcess.node, [
        [CrossSpawnSpawner.node, Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)],
      ]),
    )
    yield* Effect.gen(function* () {
      const snapshot = yield* Snapshot.Service
      const write = (file: string, text: string) =>
        Effect.promise(() => Bun.write(path.join(directory, file), text)).pipe(Effect.asVoid)
      yield* write("tracked.txt", "tracked\n")
      yield* check({
        directory,
        snapshot,
        write,
        git: (...args) =>
          Effect.promise(() => $`git --git-dir ${gitdir} --work-tree ${directory} ${args}`.cwd(directory).quiet()).pipe(
            Effect.asVoid,
          ),
        scans: (work) =>
          Effect.gen(function* () {
            const before = count
            const value = yield* work
            return { value, scans: count - before }
          }),
      })
    }).pipe(
      Effect.scoped,
      Effect.provide(LayerNode.compile(Snapshot.node, [[AppProcess.node, processLayer]])),
      provideInstance(directory),
    )
  })

const seed = (store: Store) =>
  store.snapshot.track().pipe(
    Effect.map((tree) => {
      if (!tree) throw new Error("could not seed the snapshot store")
      return tree
    }),
  )

/** Tracks with a known tree, and checks the answer against a scan that is told nothing. */
const agree = Effect.fnUntraced(function* (store: Store, known: string) {
  const checked = yield* store.scans(store.snapshot.track(undefined, known))
  expect(checked.value).toBe(yield* store.snapshot.track())
  return { tree: checked.value, scanned: checked.scans > 0 }
})

it.live("an unchanged worktree gives the known tree without a scan", () =>
  withStore((store) =>
    Effect.gen(function* () {
      const tree = yield* seed(store)
      expect(yield* agree(store, tree)).toEqual({ tree, scanned: false })
      expect(yield* store.scans(store.snapshot.track())).toEqual({ value: tree, scans: 1 })
    }),
  ),
)

for (const [name, change] of Object.entries<(store: Store) => Effect.Effect<unknown>>({
  "a changed file": (store) => store.write("tracked.txt", "changed\n"),
  "a new file": (store) => store.write("dir/new.txt", "new\n"),
  "a deleted file": (store) => Effect.promise(() => fs.rm(path.join(store.directory, "tracked.txt"))),
  "a new file another process already staged": (store) =>
    store.write("new.txt", "new\n").pipe(Effect.andThen(store.git("add", "new.txt"))),
  "a change another process already staged": (store) =>
    store.write("tracked.txt", "changed\n").pipe(Effect.andThen(store.git("add", "tracked.txt"))),
  "a new ignore rule": (store) => store.write(".gitignore", "tracked.txt\n"),
  "a change that keeps the size and the modification time": (store) =>
    Effect.promise(async () => {
      const file = path.join(store.directory, "tracked.txt")
      const { mtime } = await fs.stat(file)
      await Bun.write(file, "TRACKED\n")
      await fs.utimes(file, mtime, mtime)
    }),
})) {
  it.live(`${name} is scanned`, () =>
    withStore((store) =>
      Effect.gen(function* () {
        // A whole second in the past, so a test can put the exact modification time back.
        const past = new Date("2020-01-01T00:00:00Z")
        yield* Effect.promise(() => fs.utimes(path.join(store.directory, "tracked.txt"), past, past))
        const tree = yield* seed(store)
        yield* change(store)
        const result = yield* agree(store, tree)
        expect(result.scanned).toBe(true)
        expect(result.tree).not.toBe(tree)
      }),
    ),
  )
}

// Git compares a file's size and times with its index before it reads the file. With the change time and the inode
// left out, a same-size change that puts the modification time back looks like no change: to the scan as well.
it.live("a change git's own file times cannot show is missed exactly as a scan misses it", () =>
  withStore((store) =>
    Effect.gen(function* () {
      const file = path.join(store.directory, "tracked.txt")
      const past = new Date("2020-01-01T00:00:00Z")
      yield* seed(store)
      yield* store.git("config", "core.trustctime", "false")
      yield* store.git("config", "core.checkStat", "minimal")
      yield* Effect.promise(() => fs.utimes(file, past, past))
      const tree = yield* seed(store)
      yield* Effect.promise(async () => {
        await Bun.write(file, "TRACKED\n")
        await fs.utimes(file, past, past)
      })
      expect(yield* agree(store, tree)).toEqual({ tree, scanned: false })
    }),
  ),
)

it.live("ignored files stay out, and a changed ignore list is scanned", () =>
  withStore((store) =>
    Effect.gen(function* () {
      const exclude = path.join(store.directory, ".git", "info", "exclude")
      yield* Effect.promise(async () => {
        await fs.mkdir(path.dirname(exclude), { recursive: true })
        await Bun.write(exclude, "ignored.txt\n")
      })
      const tree = yield* seed(store)
      yield* store.write("ignored.txt", "ignored\n")
      expect(yield* agree(store, tree)).toEqual({ tree, scanned: false })

      yield* Effect.promise(() => Bun.write(exclude, ""))
      const result = yield* agree(store, tree)
      expect(result.scanned).toBe(true)
      expect(result.tree).not.toBe(tree)
    }),
  ),
)

it.live("a file over the size limit stays out until it shrinks", () =>
  withStore((store) =>
    Effect.gen(function* () {
      const large = "x".repeat(2 * 1024 * 1024 + 1)
      const tree = yield* seed(store)
      yield* store.write("large.txt", large)
      expect(yield* agree(store, tree)).toEqual({ tree, scanned: true })
      expect(yield* agree(store, tree)).toEqual({ tree, scanned: false })

      yield* store.write("large.txt", "small\n")
      const result = yield* agree(store, tree)
      expect(result.scanned).toBe(true)
      expect(result.tree).not.toBe(tree)
    }),
  ),
)

it.live("a worktree with a nested repository is always scanned", () =>
  withStore((store) =>
    Effect.gen(function* () {
      const nested = path.join(store.directory, "nested")
      yield* Effect.promise(async () => {
        await fs.mkdir(nested)
        await $`git init -q && git -c user.name=t -c user.email=t@example.test -c commit.gpgsign=false commit -q --allow-empty -m one`
          .cwd(nested)
          .quiet()
      })
      const tree = yield* seed(store)
      expect(yield* agree(store, tree)).toEqual({ tree, scanned: true })
    }),
  ),
)

it.live("a known tree the store does not have is scanned", () =>
  withStore((store) =>
    Effect.gen(function* () {
      const tree = yield* seed(store)
      expect(yield* agree(store, "0123456789012345678901234567890123456789")).toEqual({ tree, scanned: true })
    }),
  ),
)

it.live("a patch between two stored trees lists what a scan would, without one", () =>
  withStore((store) =>
    Effect.gen(function* () {
      yield* store.write("removed.txt", "removed\n")
      const from = yield* seed(store)
      yield* store.write("tracked.txt", "changed\n")
      yield* store.write("dir/new file.txt", "new\n")
      yield* Effect.promise(() => fs.rm(path.join(store.directory, "removed.txt")))
      const to = yield* seed(store)

      const stored = yield* store.scans(store.snapshot.patch(from, undefined, to))
      expect(stored.scans).toBe(0)
      expect(stored.value).toEqual(yield* store.snapshot.patch(from))
      expect(stored.value.files.toSorted()).toEqual(
        ["dir/new file.txt", "removed.txt", "tracked.txt"].map((file) => path.join(store.directory, file)),
      )
    }),
  ),
)
