import { expect } from "bun:test"
import { join } from "node:path"
import { Database as BunDatabase } from "bun:sqlite"
import { sql } from "drizzle-orm"
import { Effect, Fiber, Schedule } from "effect"
import { Database } from "../src/database/database"
import { DatabaseTransaction } from "../src/database/transaction"
import { SlowStatement } from "../src/database/slow-statement"
import { tmpdir } from "./fixture/tmpdir"
import { it } from "./lib/effect"

it.live(
  "a transaction waiting for another connection's write lock never holds the event loop in BEGIN",
  () =>
    Effect.gen(function* () {
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir()),
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      )
      const filename = join(tmp.path, "begin-wait.sqlite")
      yield* Effect.gen(function* () {
        const db = (yield* Database.Service).db
        yield* db.run(sql`create table waited (x integer)`)
        // Another process's writer, as Vibeterm's collector or another tab holds opencode.db.
        using writer = new BunDatabase(filename, { create: false })
        writer.run("BEGIN IMMEDIATE")

        const begins: SlowStatement.Slow[] = []
        const stop = SlowStatement.observe((statement) => {
          if (statement.label === "begin immediate") begins.push(statement)
        }, 0)
        const transaction = yield* DatabaseTransaction.immediate(db, () =>
          db.run(sql`insert into waited (x) values (1)`),
        ).pipe(Effect.ensuring(Effect.sync(stop)), Effect.forkScoped)

        yield* Effect.sync(() => begins.filter((begin) => begin.failed).length).pipe(
          Effect.repeat({ until: (failed) => failed >= 2, schedule: Schedule.spaced("5 millis") }),
          Effect.timeout("20 seconds"),
        )
        writer.run("COMMIT")
        yield* Fiber.join(transaction)

        // Each refused BEGIN came back at once (the busy_timeout of 5 s once held the thread for all of it) and the
        // retry after the writer committed went through.
        expect(begins.filter((begin) => begin.failed).length).toBeGreaterThanOrEqual(2)
        expect(Math.max(...begins.map((begin) => begin.ms))).toBeLessThan(100)
        expect(begins.at(-1)?.failed).toBe(false)
        expect(yield* db.get<{ n: number }>(sql`select count(*) as n from waited`)).toEqual({ n: 1 })
        // A statement outside a retried transaction still waits as before.
        expect(yield* db.get<{ timeout: number }>(sql`pragma busy_timeout`)).toEqual({ timeout: 5000 })
      }).pipe(Effect.provide(Database.layerFromPath(filename)), Effect.scoped)
    }),
  60_000,
)
