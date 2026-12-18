import { expect } from "bun:test"
import path from "path"
import { Effect, Layer } from "effect"
import { eq, sql } from "drizzle-orm"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { SlowStatement } from "@opencode-ai/core/database/slow-statement"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Session } from "@/session/session"
import { SessionPause } from "@/session/pause"
import { SessionID } from "@/session/schema"
import { tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(
  LayerNode.compile(LayerNode.group([SessionPause.node, Session.node, SessionProjector.node, Database.node]), [
    [
      Database.node,
      Layer.unwrap(
        tmpdirScoped().pipe(Effect.map((dir) => Database.layerFromPath(path.join(dir, "pause-list.sqlite")))),
      ).pipe(Layer.provide(LayerNode.compile(CrossSpawnSpawner.node)), Layer.orDie),
    ],
  ]),
)

const pause = (at: number): SessionPause.Info => ({
  at,
  mode: "soft",
  state: "paused",
  source: { kind: "api", client: "test" },
  reason: "fixture",
})

// Every statement `work` runs, with its kind, first table, result size and whether it failed.
const statements = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const seen: SlowStatement.Slow[] = []
    const stop = SlowStatement.observe((statement) => seen.push(statement), 0)
    const result = yield* work.pipe(Effect.ensuring(Effect.sync(stop)))
    return { result, seen }
  })

it.instance("listing paused sessions reads only their pauses, and nothing until something commits", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const pauses = yield* SessionPause.Service
    const { db } = yield* Database.Service
    const template = yield* sessions.create({})
    const row = yield* db.select().from(SessionTable).where(eq(SessionTable.id, template.id)).get().pipe(Effect.orDie)
    if (!row) throw new Error("expected the template session row")

    // 3,000 sessions, each with 2 KB of other metadata like Vibeterm's, every tenth paused and others cleared (`null`).
    const other = { vibeterm: { lastExecution: { note: "x".repeat(2000) } } }
    const paused: SessionID[] = []
    const rows = Array.from({ length: 3000 }, (_, i) => {
      const id = SessionID.descending()
      if (i % 10 === 0) paused.push(id)
      const metadata = { ...other, pause: i % 10 === 0 ? pause(1000 + i) : i % 10 === 1 ? null : undefined }
      return { ...row, id, slug: `fixture-${i}`, metadata }
    })
    for (let i = 0; i < rows.length; i += 200)
      yield* db.insert(SessionTable).values(rows.slice(i, i + 200)).run().pipe(Effect.orDie)

    // Without the partial index: the change probe, then the project's paused rows.
    const cold = yield* statements(pauses.list())
    expect([...cold.result.keys()].sort()).toEqual([...paused].sort())
    expect(cold.seen.map((statement) => statement.failed)).toEqual([false, false])
    expect(cold.seen[1]!.rows).toBe(300)
    // The pause objects alone (about 100 bytes each), never the 2 KB of other metadata.
    expect(cold.seen[1]!.bytes).toBeLessThan(300 * 200)

    // Nothing committed since: the probe alone, one row.
    const warm = yield* statements(pauses.list())
    expect(warm.result).toEqual(cold.result)
    expect(warm.seen.map((statement) => statement.rows)).toEqual([1])

    // A pause written here commits on this connection: read again.
    yield* pauses.write(template.id, pause(5))
    const written = yield* statements(pauses.list())
    expect(written.result.get(template.id)?.at).toBe(5)
    expect(written.seen.map((statement) => statement.failed)).toEqual([false, false])

    // Another connection's commit (Vibeterm's session sync clearing a pause) is seen as well.
    const paths = yield* db.all<{ name: string; file: string }>(sql`PRAGMA database_list`).pipe(Effect.orDie)
    const filename = paths.find((entry) => entry.name === "main")?.file
    if (!filename) throw new Error("expected a file-backed database")
    const { Database: SqliteDatabase } = yield* Effect.promise(() => import("bun:sqlite"))
    using writer = new SqliteDatabase(filename, { create: false })
    writer.run("UPDATE session SET metadata = json_set(metadata, '$.pause', json('null')) WHERE id = ?", [paused[0]!])
    const cleared = yield* statements(pauses.list())
    expect(cleared.result.has(SessionID.make(paused[0]!))).toBe(false)
    expect(cleared.result.size).toBe(300)
    expect(cleared.seen).toHaveLength(2)

    // Once Vibeterm's collector builds the partial index, the next read goes through it.
    writer.run(
      "CREATE INDEX vt_session_paused_idx ON session(id) WHERE (CASE WHEN json_valid(session.metadata) THEN json_type(session.metadata, '$.pause') = 'object' ELSE 0 END)",
    )
    const indexed = yield* statements(pauses.list())
    expect(indexed.result).toEqual(cleared.result)
    expect(indexed.seen.map((statement) => statement.failed)).toEqual([false, false])
    expect(indexed.seen[1]!.rows).toBe(300)
    expect(indexed.seen[1]!.bytes).toBeLessThan(300 * 200)
    const plan = yield* db
      .all<{ detail: string }>(
        sql`explain query plan select id, json_extract(metadata, '$.pause') from session indexed by vt_session_paused_idx
          where (CASE WHEN json_valid(session.metadata) THEN json_type(session.metadata, '$.pause') = 'object' ELSE 0 END)
          and project_id = ${row.project_id}`,
      )
      .pipe(Effect.orDie)
    expect(plan.map((step) => step.detail).join("\n")).toContain("USING INDEX vt_session_paused_idx")
  }),
)
