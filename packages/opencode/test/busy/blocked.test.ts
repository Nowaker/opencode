import { describe, expect } from "bun:test"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Busy } from "@/busy"
import { pollWithTimeout, testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([Database.node])))

// A recursive count SQLite cannot shortcut: it holds the thread for well over the 100 ms slow-statement threshold.
const slow = (to: number) =>
  sql`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < ${to}) SELECT count(*) AS c FROM n`

const session = () => `ses_blocked_${Math.random().toString(36).slice(2)}`

describe("blocking attribution", () => {
  it.live("records a slow statement under the work whose fiber issued it", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const id = session()
      yield* db.get(slow(3_000_000)).pipe(Effect.orDie, Busy.track("history.page", { session: id, root: true }))

      const recorded = Busy.snapshot().recent.filter((span) => span.session === id)
      expect(recorded.map((span) => span.name)).toEqual(["sqlite.query", "history.page"])
      expect(recorded[0].detail).toStartWith("with n · 1 rows")
      expect(recorded[0].parent).toBe(recorded[1].id)
      expect(recorded[0].end - recorded[0].start).toBeGreaterThanOrEqual(100)
    }),
  )

  it.live("blames a blocked event loop on the statement that held it, and shows it on the waiting session's stage", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const waiting = session()
      const reader = session()
      // A session waiting on its model while another's history read holds the thread for about 3 s: the writer due
      // during it runs at least 2 s late, past the 1 s that counts as a block.
      const turn = Busy.enter("session.turn", { session: waiting, root: true })
      const wait = Busy.enter("llm.wait", { parent: turn })
      const before = Busy.snapshot().blocks.length
      yield* db.get(slow(30_000_000)).pipe(
        Effect.orDie,
        Busy.track("history.page", { session: reader, root: true, detail: "GET /session/:ses/message · omo" }),
      )

      const block = yield* pollWithTimeout(
        Effect.sync(() => Busy.snapshot().blocks.slice(before).at(-1)),
        "the late writer never recorded the block",
        "5 seconds",
      )
      expect(block.ms).toBeGreaterThanOrEqual(1_000)
      expect(block.by).toStartWith("sqlite.query with n · 1 rows")
      expect(block.by).toContain("< history.page GET /session/:ses/message · omo")
      expect(Busy.stage(waiting)?.blocked).toEqual(block)
      expect(Busy.snapshot().recent.some((span) => span.name === "loop.blocked" && span.detail === `by ${block.by}`)).toBe(true)
      Busy.exit(wait)
      Busy.exit(turn)
    }),
  )
})
