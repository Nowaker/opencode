import { expect } from "bun:test"
import { Database } from "@opencode-ai/core/database/database"
import { EventV2 } from "@opencode-ai/core/event"
import { EventSequenceTable } from "@opencode-ai/core/event/sql"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { PartTable } from "@opencode-ai/core/session/sql"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID } from "@/session/schema"
import { Session } from "@/session/session"
import { testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([Session.node, MessageV2.node, SessionProjector.node, EventV2.node])))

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

// Three messages of one session, each with one 12 MiB part: 36 MiB together, over the part cache's 32 MiB.
const largeHistory = Effect.fnUntraced(function* () {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const session = yield* sessions.create({})
  const messages = yield* Effect.forEach([1, 2, 3], (created) =>
    sessions.updateMessage({
      id: MessageID.ascending(),
      sessionID: session.id,
      role: "user",
      time: { created },
      agent: "build",
      model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") },
    }),
  )
  const rows = messages.map((message) => ({
    id: PartID.ascending(),
    session_id: session.id,
    message_id: message.id,
    time_created: 1,
    time_updated: 1,
    data: { type: "text" as const, text: "界".repeat(4 * 1024 * 1024) },
  }))
  yield* Effect.addFinalizer(() => Effect.sync(() => rows.forEach((row) => MessageV2.forgetPart(row.id))))
  for (const row of rows) yield* db.insert(PartTable).values(row).run().pipe(Effect.orDie)
  return { sessionID: session.id, messages }
})

it.instance("keeps serving a history walked page by page in a loop that is larger than the part cache", () =>
  Effect.gen(function* () {
    const history = yield* largeHistory()
    // Newest page first, then older pages through the cursor, the way a client walks a whole history.
    const walk = Effect.gen(function* () {
      const newest = yield* MessageV2.page({ sessionID: history.sessionID, limit: 1 })
      const middle = yield* MessageV2.page({ sessionID: history.sessionID, limit: 1, before: newest.cursor })
      const oldest = yield* MessageV2.page({ sessionID: history.sessionID, limit: 1, before: middle.cursor })
      return [newest, middle, oldest].map((page) => page.items[0]?.parts[0])
    })
    const first = yield* walk
    const second = yield* walk

    expect(second.map((part) => part?.id)).toEqual(first.map((part) => part?.id))
    // The newest and middle parts fit and are served from the cache; the oldest did not fit and was not let in.
    expect(second.map((part, index) => part === first[index])).toEqual([true, true, false])
  }),
)

it.instance("evicts the part read longest ago, not the one stored first", () =>
  Effect.gen(function* () {
    const history = yield* largeHistory()
    const [oldest, middle, newest] = history.messages
    const [oldestFirst] = yield* MessageV2.parts(oldest!.id)
    const [middleFirst] = yield* MessageV2.parts(middle!.id)
    yield* MessageV2.parts(oldest!.id)
    yield* MessageV2.parts(newest!.id)

    expect((yield* MessageV2.parts(oldest!.id))[0] === oldestFirst).toBe(true)
    expect((yield* MessageV2.parts(middle!.id))[0] === middleFirst).toBe(false)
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

// Event replay (another process's writes reaching this database) projects a part row without telling this process's
// part cache; a cached part is then dropped only because the row's time_updated no longer matches. That rule is
// unchanged here, and it is not a freshness guarantee: a replayed write in the same millisecond as a cached read
// keeps the old part, before and after this change. Pinning the stored time to 1 makes the replay's write land later.
it.instance("serves a replayed part write on the next read, from the newest page, an older page and an exact read", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const events = yield* EventV2.Service
    const { db } = yield* Database.Service
    const session = yield* sessions.create({})
    const messages = yield* Effect.forEach([1, 2], (created) =>
      sessions.updateMessage({
        id: MessageID.ascending(),
        sessionID: session.id,
        role: "user",
        time: { created },
        agent: "build",
        model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") },
      }),
    )
    const parts = yield* Effect.forEach(messages, (message) =>
      sessions.updatePart({ id: PartID.ascending(), sessionID: session.id, messageID: message.id, type: "text", text: "before" }),
    )
    yield* Effect.addFinalizer(() => Effect.sync(() => parts.forEach((part) => MessageV2.forgetPart(part.id))))
    for (const part of parts) yield* db.update(PartTable).set({ time_updated: 1 }).where(eq(PartTable.id, part.id)).run()

    const texts = Effect.gen(function* () {
      const newest = yield* MessageV2.page({ sessionID: session.id, limit: 1 })
      const older = yield* MessageV2.page({ sessionID: session.id, limit: 1, before: newest.cursor })
      const [exact] = yield* MessageV2.parts(messages[0]!.id)
      return [newest, older].map((page) => page.items[0]?.parts[0]).concat(exact).map((part) => part?.type === "text" && part.text)
    })
    expect(yield* texts).toEqual(["before", "before", "before"])
    // A second read is served from the cache, so the replay below has entries to make stale.
    expect(yield* texts).toEqual(["before", "before", "before"])

    for (const part of parts) {
      const latest = yield* db.select({ seq: EventSequenceTable.seq }).from(EventSequenceTable)
        .where(eq(EventSequenceTable.aggregate_id, session.id)).get()
      yield* events.replay({
        id: EventV2.ID.create(),
        aggregateID: session.id,
        seq: (latest?.seq ?? -1) + 1,
        type: EventV2.versionedType(SessionV1.Event.PartUpdated.type, 1),
        data: { sessionID: session.id, part: { ...part, text: "replayed" }, time: 2 },
      })
    }

    expect(yield* texts).toEqual(["replayed", "replayed", "replayed"])
  }),
)
