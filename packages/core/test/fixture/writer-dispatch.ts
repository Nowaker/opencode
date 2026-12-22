import { Effect, Scheduler } from "effect"
import { WriteHold } from "../../src/database/write-hold"

/*
 * Runs `work` on a scheduler that yields often and, at every dispatch, asks a second connection whether the engine
 * holds SQLite's writer. A dispatch while it does means the transaction gave the event loop away: on a loaded engine
 * every other fiber runs inside it, and a transaction of a few dozen statements held m2pro's writer for a minute
 * (2026-12-21). Holds on the engine's one connection never overlap, so each such dispatch counts against the hold
 * that ends next.
 */
export const writerDispatches = <A, E, R>(filename: string, work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const { Database, SQLiteError } = yield* Effect.promise(() => import("bun:sqlite"))
    const probe = new Database(filename, { create: false })
    probe.run("PRAGMA busy_timeout = 0")
    // Fibers `work` forked keep this scheduler after it returns and the probe is closed.
    let closed = false
    const held = () => {
      if (closed) return false
      try {
        probe.run("BEGIN IMMEDIATE")
      } catch (error) {
        if (error instanceof SQLiteError && error.code === "SQLITE_BUSY") return true
        throw error
      }
      probe.run("ROLLBACK")
      return false
    }
    const holds: (WriteHold.Released & { readonly dispatches: number })[] = []
    let dispatches = 0
    const stop = WriteHold.observe((hold) => {
      holds.push({ ...hold, dispatches })
      dispatches = 0
    })
    const scheduler = new Scheduler.MixedScheduler("async", (resume) => {
      const handle = setImmediate(() => {
        if (held()) dispatches++
        resume()
      })
      return () => clearImmediate(handle)
    })
    const result = yield* work.pipe(
      Effect.provideService(Scheduler.Scheduler, scheduler),
      Effect.provideService(Scheduler.MaxOpsBeforeYield, 32),
      Effect.ensuring(
        Effect.sync(() => {
          stop()
          closed = true
          probe.close()
        }),
      ),
    )
    return { result, holds }
  })
