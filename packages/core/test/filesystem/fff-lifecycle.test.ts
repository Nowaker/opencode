import { expect, spyOn } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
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
    const layer = searchLayer(tmp.path, undefined, "watched")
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

          yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, "added.ts"), "needle\n"))
          const added = RelativePath.make("added.ts")
          const appeared = yield* Effect.gen(function* () {
            while (true) {
              const entries = yield* search.find({ query: added, type: "file" })
              if (entries.some((entry) => entry.path === added)) return true
              yield* Effect.sleep("50 millis")
            }
          }).pipe(Effect.timeoutOption("5 seconds"))
          expect(appeared._tag).toBe("Some")
          expect(create).toHaveBeenCalledTimes(1)
        }).pipe(Effect.provide(layer)),
      )
      expect(finders.map((finder) => finder.fileSearch("first.ts").ok)).toEqual([false])
    } finally {
      create.mockRestore()
    }
  }),
)
