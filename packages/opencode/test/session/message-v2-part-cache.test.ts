import { expect } from "bun:test"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { PartTable } from "@opencode-ai/core/session/sql"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID } from "@/session/schema"
import { Session } from "@/session/session"
import { testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([Session.node, MessageV2.node, SessionProjector.node])))

const createMessage = Effect.fnUntraced(function* () {
  const sessions = yield* Session.Service
  const session = yield* sessions.create({})
  return yield* sessions.updateMessage({
    id: MessageID.ascending(),
    sessionID: session.id,
    role: "user",
    time: { created: 1 },
    agent: "build",
    model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") },
  })
})

it.instance("evicts older parts by serialized byte weight across exact and page reads without changing their payloads", () =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const old = yield* createMessage()
    const small = yield* createMessage()
    const recent = yield* createMessage()
    // Each large row is 12 MiB in UTF-8, so even all three appear to fit if counted as characters.
    const text = "界".repeat(4 * 1024 * 1024)
    const metadata = { fixture: "cache" }
    const rows = [old, small, recent, recent].map((message) => ({
      id: PartID.ascending(),
      session_id: message.sessionID,
      message_id: message.id,
      time_created: 1,
      time_updated: 1,
      data: { type: "text" as const, text: message === small ? "small" : text, metadata },
    }))
    yield* Effect.addFinalizer(() => Effect.sync(() => rows.forEach((row) => MessageV2.forgetPart(row.id))))
    for (const row of rows) yield* db.insert(PartTable).values(row).run().pipe(Effect.orDie)

    const [oldFirst] = yield* MessageV2.parts(old.id)
    const [smallFirst] = yield* MessageV2.parts(small.id)
    const { items } = yield* MessageV2.page({ sessionID: recent.sessionID, limit: 1 })
    const [smallAgain] = yield* MessageV2.parts(small.id)
    const [oldAgain] = yield* MessageV2.parts(old.id)

    expect(items.flatMap((item) => item.parts.map((part) => part.id))).toEqual(rows.slice(2).map((row) => row.id))
    expect(items[0]?.parts.every((part) => part.type === "text" && part.text === text)).toBe(true)
    expect(smallAgain?.id).toBe(rows[1]?.id)
    expect(smallAgain === smallFirst).toBe(true)
    expect(oldFirst?.id).toBe(rows[0]?.id)
    expect(oldAgain?.id).toBe(rows[0]?.id)
    expect(oldAgain?.type === "text" && oldAgain.text === text).toBe(true)
    expect(oldAgain?.type === "text" && oldAgain.metadata).toEqual(metadata)
    expect(oldAgain === oldFirst).toBe(false)
  }),
)

it.instance("invalidates cached parts on a session write even when time_updated is unchanged", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const { db } = yield* Database.Service
    const message = yield* createMessage()
    const part = yield* sessions.updatePart({
      id: PartID.ascending(),
      sessionID: message.sessionID,
      messageID: message.id,
      type: "text",
      text: "before",
    })
    const sameTimestamp = db.update(PartTable).set({ time_updated: 1 }).where(eq(PartTable.id, part.id))
    yield* sameTimestamp.run().pipe(Effect.orDie)
    const [before] = yield* MessageV2.parts(message.id)
    expect(before).toMatchObject({ id: part.id, text: "before" })

    yield* sessions.updatePart({ ...part, text: "after" })
    // Force the same persisted timestamp without relying on two operations landing in one real millisecond.
    yield* sameTimestamp.run().pipe(Effect.orDie)

    const [after] = yield* MessageV2.parts(message.id)
    expect(after).toMatchObject({ id: part.id, text: "after" })
  }),
)
