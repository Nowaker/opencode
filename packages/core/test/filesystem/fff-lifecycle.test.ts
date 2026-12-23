import { expect, spyOn } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Duration, Effect, Fiber, Queue } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { Fff } from "#fff"
import { FileSystemSearch } from "@opencode-ai/core/filesystem/search"
import { RelativePath } from "@opencode-ai/core/schema"
import { searchLayer } from "../fixture/search"
import { tmpdir } from "../fixture/tmpdir"
import { it } from "../lib/effect"

it.live("allocates a native finder only when searched and releases it with the location", () =>
  Effect.promise(async () => {
    await using tmp = await tmpdir()
    await fs.writeFile(path.join(tmp.path, "first.ts"), "needle\n")
    const createNative = Fff.create
    const finders: Fff.Picker[] = []
    const create = spyOn(Fff, "create").mockImplementation((options) => {
      const result = createNative(options)
      if (result.ok) finders.push(result.value)
      return result
    })
    const layer = searchLayer(tmp.path, undefined, "fff")
    try {
      await Effect.runPromise(FileSystemSearch.Service.pipe(Effect.provide(layer)))
      expect(create).not.toHaveBeenCalled()

      await Effect.runPromise(
        Effect.gen(function* () {
          const search = yield* FileSystemSearch.Service
          const [files, glob, grep] = yield* Effect.all(
            [search.find({ query: "first.ts" }), search.glob({ pattern: "*.ts" }), search.grep({ pattern: "needle" })],
            { concurrency: "unbounded" },
          )
          const expected = [RelativePath.make("first.ts")]
          expect(files.map((item) => item.path)).toEqual(expected)
          expect(glob.map((item) => item.path)).toEqual(expected)
          expect(grep.map((item) => item.entry.path)).toEqual(expected)
          expect(create).toHaveBeenCalledTimes(1)
        }).pipe(Effect.provide(layer)),
      )
      expect(finders.map((finder) => finder.fileSearch("first.ts").ok)).toEqual([false])
    } finally {
      create.mockRestore()
    }
  }),
)

it.effect("rescans before a search once the index is older than its maximum age", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    )
    const first = RelativePath.make("first.ts")
    const added = RelativePath.make("added.ts")
    yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, first), "needle\n"))
    yield* Effect.gen(function* () {
      const search = yield* FileSystemSearch.Service
      const paths = Effect.all([
        search.find({ query: added, type: "file" }),
        search.glob({ pattern: "*.ts" }),
        search.grep({ pattern: "needle" }).pipe(Effect.map((matches) => matches.map((match) => match.entry))),
      ]).pipe(Effect.map((results) => results.map((entries) => entries.map((entry) => entry.path).toSorted())))

      expect(yield* paths).toEqual([[], [first], [first]])
      yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, added), "needle\n"))
      // Nothing watches the tree: within its maximum age the index is reused as it is.
      expect(yield* paths).toEqual([[], [first], [first]])

      yield* TestClock.adjust(FileSystemSearch.indexMaxAge)
      expect(yield* paths).toEqual([[added], [added, first], [added, first]])
    }).pipe(Effect.provide(searchLayer(tmp.path, undefined, "fff")))
  }),
)

// A finder whose scans the test ends by hand. Each wait for a scan is held in `waits` until the test answers it: true when
// the scan finished, false when the wait gave up.
const heldScans = Effect.gen(function* () {
  const waits = yield* Queue.unbounded<(finished: boolean) => void>()
  const scan = { running: true, restarts: 0 }
  const createNative = Fff.create
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      spyOn(Fff, "create").mockImplementation((options) => {
        const result = createNative(options)
        if (!result.ok) return result
        return {
          ok: true,
          value: {
            ...result.value,
            isScanning: () => scan.running,
            reindex: () => {
              scan.running = true
              scan.restarts++
              return { ok: true, value: undefined }
            },
            waitForScan: () =>
              new Promise((resolve) =>
                Queue.offerUnsafe(waits, (finished) => {
                  scan.running = !finished
                  resolve({ ok: true, value: finished })
                }),
              ),
          },
        }
      }),
    ),
    (create) => Effect.sync(() => create.mockRestore()),
  )
  return { waits, scan }
})

it.effect("waits for a running scan instead of restarting it", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    )
    const { waits, scan } = yield* heldScans
    yield* Effect.gen(function* () {
      const search = yield* FileSystemSearch.Service
      const slowScan = Effect.gen(function* () {
        const finds = yield* Effect.all(
          Array.from({ length: 4 }, () => search.find({ query: "first.ts" })),
          { concurrency: "unbounded" },
        ).pipe(Effect.forkScoped)
        const timeOut = yield* Queue.take(waits)
        yield* TestClock.adjust(Duration.times(FileSystemSearch.indexMaxAge, 3))
        timeOut(false)
        const finish = yield* Queue.take(waits)
        finish(true)
        yield* Fiber.join(finds)
      })

      yield* slowScan
      expect(scan.restarts).toBe(0)

      yield* TestClock.adjust(FileSystemSearch.indexMaxAge)
      yield* slowScan
      expect(scan.restarts).toBe(1)
    }).pipe(Effect.provide(searchLayer(tmp.path, undefined, "fff")))
  }),
)

it.effect("rescans when the last scan finished after its search was aborted", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    )
    const { waits, scan } = yield* heldScans
    yield* Effect.gen(function* () {
      const search = yield* FileSystemSearch.Service
      const aborted = yield* search.find({ query: "first.ts" }).pipe(Effect.forkScoped)
      const finishUnseen = yield* Queue.take(waits)
      yield* Fiber.interrupt(aborted)
      finishUnseen(true)

      yield* TestClock.adjust(FileSystemSearch.indexMaxAge)
      const next = yield* search.find({ query: "first.ts" }).pipe(Effect.forkScoped)
      const finish = yield* Queue.take(waits)
      finish(true)
      yield* Fiber.join(next)
      expect(scan.restarts).toBe(1)
    }).pipe(Effect.provide(searchLayer(tmp.path, undefined, "fff")))
  }),
)

it.effect("uses the index of a scan that outlasted the wait for it", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    )
    const { waits, scan } = yield* heldScans
    yield* Effect.gen(function* () {
      const search = yield* FileSystemSearch.Service
      const find = Effect.gen(function* () {
        const found = yield* search.find({ query: "first.ts" }).pipe(Effect.forkScoped)
        return { found, end: yield* Queue.take(waits) }
      })
      const gaveUp = yield* find
      gaveUp.end(false)
      yield* Fiber.join(gaveUp.found)
      scan.running = false

      yield* TestClock.adjust(Duration.times(FileSystemSearch.indexMaxAge, 3))
      const next = yield* find
      expect(scan.restarts).toBe(0)
      next.end(true)
      yield* Fiber.join(next.found)

      yield* TestClock.adjust(FileSystemSearch.indexMaxAge)
      const later = yield* find
      expect(scan.restarts).toBe(1)
      later.end(true)
      yield* Fiber.join(later.found)
    }).pipe(Effect.provide(searchLayer(tmp.path, undefined, "fff")))
  }),
)
