import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectDrizzleSqlite } from "@opencode-ai/effect-drizzle-sqlite"
import { Effect } from "effect"
import { sql } from "drizzle-orm"
import { DatabaseMigration } from "@opencode-ai/core/database/migration"
import movedPromptIndex from "@opencode-ai/core/database/migration/20261229054657_moved_prompt_index"

test("moved prompt lookup searches only alias candidates", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* EffectDrizzleSqlite.makeWithDefaults()
      yield* DatabaseMigration.apply(db)
      yield* db.run(sql`DROP INDEX message_moved_prompt_session_idx`)
      yield* db.run(sql`DELETE FROM migration WHERE id = ${movedPromptIndex.id}`)
      yield* db.run(sql`PRAGMA foreign_keys = OFF`)
      yield* db.run(sql`
        WITH RECURSIVE ordinary(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM ordinary WHERE n < 34000)
        INSERT INTO message (id, session_id, time_created, time_updated, data)
        SELECT 'ordinary-' || n, 'session', n, n, '{"role":"user"}' FROM ordinary
      `)
      yield* db.run(sql`
        INSERT INTO message (id, session_id, time_created, time_updated, data)
        VALUES ('moved', 'session', 1, 1, '{"role":"user","movedFrom":["msg_ffffffffffff_future"]}')
      `)
      yield* DatabaseMigration.apply(db)
      const lookup = (id: string) => sql`
        SELECT id FROM message
        WHERE session_id = 'session' AND json_extract(data, '$.role') = 'user'
          AND json_type(data, '$.movedFrom') = 'array'
          AND (id = ${id} OR EXISTS (SELECT 1 FROM json_each(data, '$.movedFrom') WHERE value = ${id}))
        LIMIT 1
      `
      const plan = yield* db.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${lookup("fresh")}`)
      expect(plan.map((row) => row.detail).join("\n")).toContain("USING INDEX message_moved_prompt_session_idx")
      expect(yield* db.all(lookup("fresh"))).toEqual([])

      yield* db.run(sql`
        UPDATE message SET data = '{"role":"user","movedFrom":["imported-id"]}' WHERE id = 'ordinary-1'
      `)
      for (const id of ["msg_ffffffffffff_future", "moved"]) {
        expect(yield* db.all(lookup(id))).toEqual([{ id: "moved" }])
      }
      expect(yield* db.all(lookup("imported-id"))).toEqual([{ id: "ordinary-1" }])
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })), Effect.scoped),
  )
})
