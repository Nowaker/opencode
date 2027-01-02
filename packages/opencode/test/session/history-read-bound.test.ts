import { expect } from "bun:test"
import { Effect } from "effect"
import { eq, sql } from "drizzle-orm"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { SlowStatement } from "@opencode-ai/core/database/slow-statement"
import { MessageTable, PartTable } from "@opencode-ai/core/session/sql"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { EventV2Bridge } from "@/event-v2-bridge"
import { MessageV2 } from "@/session/message-v2"
import { ParkedChildResubmission } from "@/session/parked-child-resubmission"
import { Session } from "@/session/session"
import { SessionRevert } from "@/session/revert"
import { SessionSummary } from "@/session/summary"
import { Snapshot } from "@/snapshot"
import { MessageID, PartID, type SessionID } from "@/session/schema"
import { testEffect } from "../lib/effect"

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Session.node,
      SessionRevert.node,
      SessionSummary.node,
      Snapshot.node,
      SessionProjector.node,
      MessageV2.node,
      CrossSpawnSpawner.node,
      EventV2Bridge.node,
    ]),
  ),
)
const ref = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") }

// A long session whose user messages carry diff bodies, like the 15.8k-message coordinator sessions on m4max.
const longHistory = Effect.fnUntraced(function* (sessionID: SessionID, turns: number, diffBytes: number) {
  const { db } = yield* Database.Service
  const body = "x".repeat(diffBytes * 3)
  const start = Date.now() - turns * 10
  const users: MessageID[] = []
  const messages: (typeof MessageTable.$inferInsert)[] = []
  const parts: (typeof PartTable.$inferInsert)[] = []
  for (let i = 0; i < turns; i++) {
    const created = start + i * 10
    const user = MessageID.ascending()
    const assistant = MessageID.ascending()
    users.push(user)
    messages.push(
      {
        id: user,
        session_id: sessionID,
        time_created: created,
        time_updated: created,
        data: {
          role: "user",
          time: { created },
          agent: "build",
          model: ref,
          summary: { diffs: [{ file: "a.ts", patch: body, additions: 1, deletions: 1 }] },
        },
      } as typeof MessageTable.$inferInsert,
      {
        id: assistant,
        session_id: sessionID,
        time_created: created + 1,
        time_updated: created + 1,
        data: {
          role: "assistant",
          parentID: user,
          time: { created: created + 1, completed: created + 2 },
          modelID: ref.modelID,
          providerID: ref.providerID,
          agent: "build",
          mode: "build",
          path: { cwd: "/", root: "/" },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
        },
      } as typeof MessageTable.$inferInsert,
    )
    for (const [messageID, at, text] of [
      [user, created, `question ${i}`],
      [assistant, created + 1, `answer ${i} ${"y".repeat(1000)}`],
    ] as const)
      parts.push({
        id: PartID.ascending(),
        message_id: messageID,
        session_id: sessionID,
        time_created: at,
        time_updated: at,
        data: { type: "text", text },
      } as typeof PartTable.$inferInsert)
  }
  for (let i = 0; i < messages.length; i += 400)
    yield* db.insert(MessageTable).values(messages.slice(i, i + 400)).run().pipe(Effect.orDie)
  for (let i = 0; i < parts.length; i += 400)
    yield* db.insert(PartTable).values(parts.slice(i, i + 400)).run().pipe(Effect.orDie)
  return users
})

// Every statement `work` runs, with its kind, first table and result size.
const statements = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const seen: SlowStatement.Slow[] = []
    const stop = SlowStatement.observe((statement) => seen.push(statement), 0)
    const result = yield* work.pipe(Effect.ensuring(Effect.sync(stop)))
    return { result, seen }
  })

const labels = (seen: SlowStatement.Slow[]) => seen.map((statement) => statement.label)

it.instance("a history page reads each message's JSON once and then answers from memory", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const session = yield* sessions.create({})
    yield* longHistory(session.id, 600, 4000)

    const cold = yield* statements(MessageV2.page({ sessionID: session.id, limit: 512 }))
    expect(cold.result.items).toHaveLength(512)
    // Message keys, the projection over the JSON of the rows not cached yet (only those), part keys, part JSON.
    expect(labels(cold.seen)).toEqual(["select message", "select json_each", "select part", "select part"])
    expect(cold.seen[1]!.rows).toBe(512)
    expect(cold.seen[3]!.rows).toBe(512)

    const warm = yield* statements(MessageV2.page({ sessionID: session.id, limit: 512 }))
    expect(warm.result.items).toEqual(cold.result.items)
    expect(labels(warm.seen)).toEqual(["select message", "select part"])
    // Key rows only: ids, times and sizes, no JSON (each user row stores 12 KB of diff bodies, each answer 1 KB).
    expect(warm.seen.map((statement) => statement.rows)).toEqual([513, 512])
    for (const statement of warm.seen) expect(statement.bytes).toBeLessThan(statement.rows * 200)
  }),
)

it.instance("message info pages preserve pagination without querying the part table", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const session = yield* sessions.create({})
    yield* longHistory(session.id, 5, 100)

    const input = { sessionID: session.id, limit: 4 }
    const metadata = yield* statements(MessageV2.page({ ...input, parts: false }))
    const ordinary = yield* MessageV2.page(input)

    expect(ordinary.items.every(({ parts }) => parts.length > 0)).toBe(true)
    expect(metadata.result).toEqual({ ...ordinary, items: ordinary.items.map(({ info }) => ({ info, parts: [] })) })
    expect(labels(metadata.seen)).not.toContain("select part")
  }),
)

it.instance("a turn's history scan reads no message JSON once the messages are cached", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const session = yield* sessions.create({})
    yield* longHistory(session.id, 600, 4000)
    yield* MessageV2.filterCompactedEffect(session.id)

    const warm = yield* statements(MessageV2.filterCompactedEffect(session.id))
    expect(warm.result).toHaveLength(1200)
    // 50 messages per page: one message key read and one part key read each, never any stored JSON.
    expect(new Set(labels(warm.seen))).toEqual(new Set(["select message", "select part"]))
    expect(warm.seen.length).toBeLessThanOrEqual(50)
    for (const statement of warm.seen) expect(statement.bytes).toBeLessThanOrEqual(statement.rows * 200)
  }),
)

it.instance("summarizing a turn evaluates only that turn's messages, not the session's earlier history", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const summary = yield* SessionSummary.Service
    const { db } = yield* Database.Service
    const session = yield* sessions.create({})
    const users = yield* longHistory(session.id, 200, 100)
    // Earlier rows that any JSON function over them would fail on: the filter must never reach them.
    for (let i = 0; i < 20; i++)
      yield* db
        .run(sql`insert into message (id, session_id, time_created, time_updated, data)
          values (${MessageID.ascending()}, ${session.id}, ${i}, ${i}, ${"not json"})`)
        .pipe(Effect.orDie)

    yield* summary.summarize({ sessionID: session.id, messageID: users.at(-1)! })
    const stored = yield* MessageV2.get({ sessionID: session.id, messageID: users.at(-1)! })
    expect(stored.info.role === "user" && stored.info.summary?.diffs).toEqual([])
  }),
)

it.instance("revert cleanup reads the reverted tail, not the whole history", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const revert = yield* SessionRevert.Service
    const session = yield* sessions.create({})
    const users = yield* longHistory(session.id, 1500, 4000)
    const target = users.at(-2)!
    yield* sessions.setRevert({
      sessionID: session.id,
      revert: { messageID: target },
      summary: { additions: 0, deletions: 0, files: 0 },
    })

    const cleanup = yield* statements(revert.cleanup(yield* sessions.get(session.id)))
    // The target and the three messages after it, by ID: prompt admission runs this under the write lock without
    // yielding, so it loads no message. A full read was 60 pages of 50 for these 3000 messages.
    const history = cleanup.seen.filter((item) => item.label === "select message" || item.label === "select json_each")
    expect(history.map((item) => item.label)).toEqual(["select message", "select message"])
    expect(history.reduce((sum, item) => sum + item.rows, 0)).toBe(4)
    expect(history.reduce((sum, item) => sum + item.bytes, 0)).toBeLessThan(1000)

    const left = yield* sessions.messages({ sessionID: session.id, limit: 3 })
    expect(left.map((msg) => msg.info.id)).not.toContain(target)
    expect(left.at(-1)?.info.role).toBe("assistant")
    expect((yield* sessions.get(session.id)).revert).toBeUndefined()
  }),
)

it.instance("revert cleanup looks for a linked input's replies only among the rows since that input", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const revert = yield* SessionRevert.Service
    const { db } = yield* Database.Service
    const session = yield* sessions.create({})
    const users = yield* longHistory(session.id, 1500, 100)
    const target = users.at(-2)!
    const { info: source } = yield* MessageV2.get({ sessionID: session.id, messageID: target })
    if (source.role !== "user") throw new Error("the target is no prompt")
    // Rows from long before the linked input, which any JSON function over them would fail on.
    const early = Array.from({ length: 20 }, () => MessageID.ascending())
    for (const [at, id] of early.entries())
      yield* db
        .run(sql`insert into message (id, session_id, time_created, time_updated, data)
          values (${id}, ${session.id}, ${at}, ${at}, ${"not json"})`)
        .pipe(Effect.orDie)
    // A copy of the session can bring a linked input in front of its original, so that the reverted tail has it not.
    const created = source.time.created - 5
    const linked = yield* sessions.createMessage({ ...source, id: MessageID.ascending(), summary: undefined, time: { created }, resubmittedFrom: target })
    const { info: answer } = yield* MessageV2.get({ sessionID: session.id, messageID: (yield* sessions.messages({ sessionID: session.id, limit: 1 }))[0]!.info.id })
    if (answer.role !== "assistant") throw new Error("the history ends without an answer")
    const reply = yield* sessions.updateMessage({ ...answer, id: MessageID.ascending(), parentID: linked.id, time: { created, completed: created } })
    yield* ParkedChildResubmission.write(sessions, yield* sessions.get(session.id), [{
      operationID: "linked", fingerprint: "linked", messageID: linked.id, retryUserID: target, sourceID: target,
      selection: { agent: "build", model: ref }, sourceDigest: "digest", constraintsDigest: "constraints", waiterID: "waiter",
      admittedAt: created, state: "settled",
      fence: { machineId: "revert-fixture", authority: { kind: "execution", epoch: 0 }, deadlineMs: 1 },
    }])
    yield* sessions.setRevert({
      sessionID: session.id,
      revert: { messageID: target },
      summary: { additions: 0, deletions: 0, files: 0 },
    })
    const ids = Effect.map(
      db.select({ id: MessageTable.id }).from(MessageTable).where(eq(MessageTable.session_id, session.id)).all().pipe(Effect.orDie),
      (rows) => new Set(rows.map(({ id }) => id)),
    )
    const before = yield* ids

    const cleanup = yield* statements(revert.cleanup(yield* sessions.get(session.id)))
    // The reverted tail as above, and one lookup that finds the linked input and its reply.
    const history = cleanup.seen.filter((item) => item.label === "select message" || item.label === "select json_each")
    expect(history.length).toBeLessThanOrEqual(5)
    expect(history.reduce((sum, item) => sum + item.rows, 0)).toBeLessThanOrEqual(10)

    const after = yield* ids
    const removed = [...before].filter((id) => !after.has(id))
    expect(removed).toHaveLength(6)
    expect(removed).toEqual(expect.arrayContaining([target, users.at(-1)!, linked.id, reply.id]))
    expect(early.every((id) => after.has(id))).toBe(true)
    expect(ParkedChildResubmission.receipts(yield* sessions.get(session.id))).toEqual([])
  }),
)
