import { expect, test } from "bun:test"
import { existsSync } from "fs"
import { join } from "path"
import { Effect } from "effect"
import { layerFromPath, Service } from "../src/database/database"
import { SqliteLibrary } from "../src/database/sqlite-library"
import { tmpdir } from "./fixture/tmpdir"

const homebrew = "/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib"

function run(input: Partial<Parameters<typeof SqliteLibrary.choose>[0]>) {
  const loaded: string[] = []
  const selection = SqliteLibrary.choose({
    platform: "darwin",
    env: {},
    exists: (file) => file === homebrew,
    load: (file) => loaded.push(file),
    ...input,
  })
  return { selection, loaded }
}

test("macOS loads Homebrew's SQLite", () => {
  expect(run({})).toEqual({ selection: { kind: "homebrew", path: homebrew }, loaded: [homebrew] })
})

test("HOMEBREW_PREFIX is looked at first", () => {
  expect(run({ env: { HOMEBREW_PREFIX: "/custom" }, exists: () => true }).selection).toEqual({
    kind: "homebrew",
    path: "/custom/opt/sqlite/lib/libsqlite3.dylib",
  })
})

test("Linux keeps Bun's own SQLite", () => {
  expect(run({ platform: "linux" })).toEqual({ selection: { kind: "bundled" }, loaded: [] })
})

test("without Homebrew's sqlite, Apple's stays", () => {
  expect(run({ exists: () => false }).selection).toEqual({ kind: "system", reason: "Homebrew's sqlite is not installed" })
})

test("a Homebrew library that fails to load selects Apple's again, since Bun keeps a failed path", () => {
  const result = run({
    load: (file) => {
      if (file === homebrew) throw new Error("dlopen failed\ndetail")
    },
  })
  expect(result.selection).toEqual({ kind: "system", reason: "dlopen failed" })
})

test.skipIf(process.platform !== "darwin" || !existsSync(homebrew))(
  "the opencode database runs on Homebrew's SQLite with full-fsync checkpoints",
  async () => {
    await using tmp = await tmpdir()
    const row = await Effect.runPromise(
      Effect.gen(function* () {
        const { db } = yield* Service
        const version = yield* db.all<{ version: string }>("SELECT sqlite_version() AS version")
        const fsync = yield* db.all<{ checkpoint_fullfsync: number }>("PRAGMA checkpoint_fullfsync")
        return { version: version[0]?.version, fsync: fsync[0]?.checkpoint_fullfsync }
      }).pipe(Effect.provide(layerFromPath(join(tmp.path, "opencode.db")))),
    )
    expect(SqliteLibrary.selection.kind).toBe("homebrew")
    expect(row.fsync).toBe(1)
    const memory = new (await import("bun:sqlite")).Database(":memory:").query<{ v: string }, []>("SELECT sqlite_version() AS v").get()
    expect(row.version).toBe(memory?.v ?? "")
  },
)
