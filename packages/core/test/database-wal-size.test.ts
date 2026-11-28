import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { join } from "path"
import { Effect } from "effect"
import { layerFromPath, Service } from "../src/database/database"
import { tmpdir } from "./fixture/tmpdir"

test("the writer retains at most 64 MiB after a WAL reset", async () => {
  await using tmp = await tmpdir()
  const filename = join(tmp.path, "opencode.db")
  const wal = Bun.file(`${filename}-wal`)
  const limit = 64 * 1024 * 1024

  await Effect.runPromise(
    Effect.gen(function* () {
      const { db } = yield* Service
      yield* db.run("PRAGMA wal_autocheckpoint = 0")
      yield* db.run("PRAGMA busy_timeout = 0")
      yield* db.run("CREATE TABLE wal_fixture (payload BLOB)")
      yield* db.run("INSERT INTO wal_fixture VALUES (zeroblob(8))")

      using reader = new Database(filename, { readonly: true })
      reader.run("BEGIN")
      const count = reader.query<{ count: number }, []>("SELECT count(*) AS count FROM wal_fixture")
      expect(count.get()?.count).toBe(1)

      yield* db.run("INSERT INTO wal_fixture VALUES (zeroblob(70 * 1024 * 1024))")
      expect(count.get()?.count).toBe(1)
      expect(yield* db.get("SELECT count(*) AS count FROM wal_fixture")).toEqual({ count: 2 })
      expect(wal.size).toBeGreaterThan(limit)

      reader.run("COMMIT")
      yield* db.get("PRAGMA wal_checkpoint(PASSIVE)")
      expect(Bun.file(`${filename}-wal`).size).toBeGreaterThan(limit)
      yield* db.run("INSERT INTO wal_fixture VALUES (zeroblob(8))")

      expect(Bun.file(`${filename}-wal`).size).toBe(limit)
      expect(count.get()?.count).toBe(3)
    }).pipe(Effect.provide(layerFromPath(filename)), Effect.scoped),
  )
}, 20_000)
