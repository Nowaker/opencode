import { Effect, Schema } from "effect"
import { eq, sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import { MessageTable } from "@opencode-ai/core/session/sql"
import type { SessionID } from "./schema"

export const Info = Schema.Struct({
  ms: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description: "Milliseconds the session has spent working, over every turn",
  }),
}).annotate({ identifier: "SessionRuntime" })
export type Info = Schema.Schema.Type<typeof Info>

export type Step = {
  readonly id: string
  readonly role: string
  readonly parentID?: string
  readonly created: number
  readonly completed?: number
}

// Milliseconds a session has spent working: each turn runs from its prompt to its last step's end, and
// turns that overlap, as a prompt queued mid-turn does, count once. `now` ends a step still running;
// without it, as when the session is idle, a step that never completed ends where it began.
export function total(steps: readonly Step[], now?: number) {
  const prompts = new Map(steps.filter((x) => x.role === "user").map((x) => [x.id, x.created]))
  const turns = new Map<string, { start: number; end: number }>()
  for (const step of steps) {
    if (step.role !== "assistant" || !step.parentID) continue
    const end = step.completed ?? now ?? step.created
    const turn = turns.get(step.parentID)
    if (turn) {
      turn.end = Math.max(turn.end, end)
      continue
    }
    turns.set(step.parentID, { start: Math.min(prompts.get(step.parentID) ?? step.created, step.created), end })
  }
  return [...turns.values()]
    .toSorted((a, b) => a.start - b.start)
    .reduce(
      (sum, turn) => {
        const start = Math.max(turn.start, sum.reached)
        if (turn.end <= start) return sum
        return { ms: sum.ms + turn.end - start, reached: turn.end }
      },
      { ms: 0, reached: -Infinity },
    ).ms
}

// Reads only the timing fields of the session's messages, through the session's message index.
export const read = Effect.fn("SessionRuntime.read")(function* (sessionID: SessionID, now?: number) {
  const { db } = yield* Database.Service
  const rows = yield* db
    .select({
      id: MessageTable.id,
      role: sql<string>`json_extract(${MessageTable.data}, '$.role')`,
      parentID: sql<string | null>`json_extract(${MessageTable.data}, '$.parentID')`,
      created: sql<number | null>`json_extract(${MessageTable.data}, '$.time.created')`,
      completed: sql<number | null>`json_extract(${MessageTable.data}, '$.time.completed')`,
    })
    .from(MessageTable)
    .where(eq(MessageTable.session_id, sessionID))
    .all()
    .pipe(Effect.orDie)
  const steps = rows.flatMap((row) =>
    typeof row.created === "number"
      ? [
          {
            id: row.id,
            role: row.role,
            parentID: row.parentID ?? undefined,
            created: row.created,
            completed: row.completed ?? undefined,
          },
        ]
      : [],
  )
  return { ms: total(steps, now) }
})

export * as SessionRuntime from "./runtime"
