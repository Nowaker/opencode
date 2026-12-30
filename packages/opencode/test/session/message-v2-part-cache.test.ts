import { expect, test } from "bun:test"
import { Database } from "@opencode-ai/core/database/database"
import { EventV2 } from "@opencode-ai/core/event"
import { EventSequenceTable } from "@opencode-ai/core/event/sql"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { MessageTable, PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { createPartCache } from "@/session/message-part-cache"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID, SessionID } from "@/session/schema"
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

const MINUTE = 60_000

// Part rows of one new session that report `dataBytes` as their stored size, so a full cache needs no large text.
function sizedRows(count: number, dataBytes: number) {
  const sessionID = SessionID.descending()
  const messageID = MessageID.ascending()
  return Array.from({ length: count }, () => ({
    id: PartID.ascending(),
    session_id: sessionID,
    message_id: messageID,
    time_created: 1,
    time_updated: 1,
    data: { type: "text" as const, text: "part" },
    dataBytes,
  }))
}

function clockedCache() {
  const clock = { now: 0 }
  const cache = createPartCache(
    (row) => ({ id: row.id, sessionID: row.session_id, messageID: row.message_id, type: "text", text: "part" }),
    () => clock.now,
  )
  return { cache, clock }
}

test("lets another session's older pages into a cache full of parts nobody has read for five minutes", () => {
  const { cache, clock } = clockedCache()
  const idle = sizedRows(50, 800 * 1024)
  const older = sizedRows(92, 40 * 1024)
  const walk = () => older.map((row) => cache.read(row, "fill"))
  idle.forEach((row) => cache.read(row))

  // The first session was read just now: its parts stay, and at most the free room is filled.
  const early = walk()
  expect(walk().filter((part, index) => part === early[index]).length).toBeLessThan(older.length)
  expect(cache.cached(idle.at(-1)!)).toBeDefined()

  clock.now = 5 * MINUTE + 1
  const first = walk()
  expect(walk().every((part, index) => part === first[index])).toBe(true)
  // Only as many idle parts left as the older pages needed.
  expect(cache.cached(idle.at(-1)!)).toBeDefined()
})

test("an older page evicts idle parts only up to the first one read within five minutes", () => {
  const { cache, clock } = clockedCache()
  // 40 parts of 800 KB fill the cache; there is no room for a 41st.
  const parts = sizedRows(40, 800 * 1024)
  parts.forEach((row) => cache.read(row))
  clock.now = 4 * MINUTE
  parts.slice(2).forEach((row) => cache.cached(row))

  clock.now = 5 * MINUTE + 1
  const older = sizedRows(4, 800 * 1024)
  older.forEach((row) => cache.read(row, "fill"))

  expect(older.map((row) => cache.has(row.id))).toEqual([true, true, false, false])
  expect(older.map((row) => cache.cached(row) !== undefined)).toEqual([true, true, false, false])
  expect(parts.map((row) => cache.cached(row) !== undefined)).toEqual(parts.map((_, index) => index >= 2))
})

// A session with one message and one text part, stored with a fixed time_updated and already in the part cache.
const cachedPart = Effect.fnUntraced(function* () {
  const { db } = yield* Database.Service
  const message = yield* createMessage()
  const row = {
    id: PartID.ascending(),
    session_id: message.sessionID,
    message_id: message.id,
    time_created: 1,
    time_updated: 1,
    data: { type: "text" as const, text: "before" },
  }
  yield* Effect.addFinalizer(() => Effect.sync(() => MessageV2.forgetPart(row.id)))
  yield* db.insert(PartTable).values(row).run().pipe(Effect.orDie)
  yield* MessageV2.parts(message.id)
  return { message, row }
})

for (const [path, read] of [
  ["a page", (message: SessionV1.Info) =>
    MessageV2.page({ sessionID: message.sessionID, limit: 1 }).pipe(Effect.map((page) => page.items[0]?.parts[0]))],
  ["an exact read", (message: SessionV1.Info) => MessageV2.parts(message.id).pipe(Effect.map((parts) => parts[0]))],
] as const)
  it.instance(`${path} re-reads a cached part whose stored size changed under the same time_updated`, () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const { message, row } = yield* cachedPart()
      const data = { type: "text" as const, text: "rewritten" }
      yield* db.update(PartTable).set({ data, time_updated: row.time_updated })
        .where(eq(PartTable.id, row.id)).run().pipe(Effect.orDie)

      expect(yield* read(message)).toMatchObject({ id: row.id, text: "rewritten" })
    }),
  )

test("re-reads a cached part that was moved to another message without a new time_updated", () => {
  const { cache } = clockedCache()
  const row = sizedRows(1, 1024)[0]!
  cache.read(row)
  const moved = { ...row, message_id: MessageID.ascending() }

  expect(cache.cached(moved)).toBeUndefined()
  expect(cache.read(moved).messageID).toBe(moved.message_id)
})

// Storing the removed rows again with other text of the same size and the same time_updated tells a forgotten part from
// one still held: the cache would answer with the old text.
for (const [name, remove] of [
  ["removePart", (sessions: Session.Interface, message: SessionV1.Info, partID: PartID) =>
    sessions.removePart({ sessionID: message.sessionID, messageID: message.id, partID })],
  ["removeMessage", (sessions: Session.Interface, message: SessionV1.Info) =>
    sessions.removeMessage({ sessionID: message.sessionID, messageID: message.id })],
  ["remove", (sessions: Session.Interface, message: SessionV1.Info) => sessions.remove(message.sessionID)],
] as const)
  it.instance(`Session.${name} drops the removed parts from the part cache`, () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const { db } = yield* Database.Service
      const { message, row } = yield* cachedPart()
      const session = yield* db.select().from(SessionTable).where(eq(SessionTable.id, message.sessionID)).get().pipe(Effect.orDie)
      const stored = yield* db.select().from(MessageTable).where(eq(MessageTable.id, message.id)).get().pipe(Effect.orDie)

      yield* remove(sessions, message, row.id)
      expect(yield* MessageV2.parts(message.id)).toEqual([])

      yield* db.insert(SessionTable).values(session!).onConflictDoNothing().run().pipe(Effect.orDie)
      yield* db.insert(MessageTable).values(stored!).onConflictDoNothing().run().pipe(Effect.orDie)
      const again = { ...row, data: { type: "text" as const, text: "after!" } }
      yield* db.insert(PartTable).values(again).run().pipe(Effect.orDie)
      expect(yield* MessageV2.parts(message.id)).toMatchObject([{ id: row.id, text: "after!" }])
    }),
  )

for (const [name, vanish] of [
  ["another process removed before the message went", (row: typeof PartTable.$inferInsert) =>
    Database.Service.use(({ db }) => db.delete(PartTable).where(eq(PartTable.id, row.id!)).run().pipe(Effect.orDie))],
  ["was stored and read while the message was being removed", Effect.fnUntraced(function* (row: typeof PartTable.$inferInsert) {
    const database = yield* Database.Service
    const { db } = database
    const events = yield* EventV2.Service
    const stored = yield* db.select().from(MessageTable).where(eq(MessageTable.id, row.message_id)).get().pipe(Effect.orDie)
    yield* db.delete(PartTable).where(eq(PartTable.id, row.id!)).run().pipe(Effect.orDie)
    MessageV2.forgetPart(row.id!)
    // Runs inside the removal's transaction, after anything that was looked up before it.
    yield* events.project(SessionV1.Event.MessageRemoved, (event) =>
      Effect.gen(function* () {
        if (event.data.messageID !== row.message_id) return
        yield* db.insert(MessageTable).values(stored!).run().pipe(Effect.orDie)
        yield* db.insert(PartTable).values(row).run().pipe(Effect.orDie)
        expect(yield* MessageV2.parts(row.message_id).pipe(Effect.provideService(Database.Service, database))).toHaveLength(1)
        yield* db.delete(MessageTable).where(eq(MessageTable.id, row.message_id)).run().pipe(Effect.orDie)
      }),
    )
  })],
] as const)
  it.instance(`Session.removeMessage drops a cached part that ${name}`, () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const { db } = yield* Database.Service
      const { message, row } = yield* cachedPart()
      const stored = yield* db.select().from(MessageTable).where(eq(MessageTable.id, message.id)).get().pipe(Effect.orDie)
      yield* vanish(row)

      yield* sessions.removeMessage({ sessionID: message.sessionID, messageID: message.id })
      expect(yield* MessageV2.parts(message.id)).toEqual([])

      yield* db.insert(MessageTable).values(stored!).run().pipe(Effect.orDie)
      const again = { ...row, data: { type: "text" as const, text: "after!" } }
      yield* db.insert(PartTable).values(again).run().pipe(Effect.orDie)
      expect(yield* MessageV2.parts(message.id)).toMatchObject([{ id: row.id, text: "after!" }])
    }),
  )

it.instance("Session.updatePart drops what was read of the part before its new row was committed", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const events = yield* EventV2.Service
    const database = yield* Database.Service
    const { message, row } = yield* cachedPart()
    const store = (data: typeof row.data) =>
      database.db.update(PartTable).set({ data, time_updated: row.time_updated })
        .where(eq(PartTable.id, row.id)).run().pipe(Effect.orDie)
    // A reader gets the old row while the write is still under way; the new one has the same size and time_updated.
    yield* events.project(SessionV1.Event.PartUpdated, (event) =>
      Effect.gen(function* () {
        if (event.data.part.id !== row.id) return
        yield* store(row.data)
        const read = yield* MessageV2.parts(message.id).pipe(Effect.provideService(Database.Service, database))
        expect(read).toMatchObject([{ text: "before" }])
        yield* store({ type: "text", text: "after!" })
      }),
    )

    yield* sessions.updatePart({ id: row.id, sessionID: message.sessionID, messageID: message.id, type: "text", text: "after!" })
    expect(yield* MessageV2.parts(message.id)).toMatchObject([{ id: row.id, text: "after!" }])
  }),
)

test("forgets a removed message's parts, and only those, whichever way they came and went", () => {
  const { cache } = clockedCache()
  const [moved, evicted, kept] = sizedRows(3, 1024)
  const messageID = MessageID.ascending()
  cache.read(moved!)
  const now = { ...moved!, message_id: messageID }
  cache.read(now)

  // Its old message no longer holds it.
  cache.forgetMessage(moved!.message_id)
  expect(cache.has(now.id)).toBe(true)

  const inMessage = [now, { ...evicted!, message_id: messageID }]
  cache.read(inMessage[1]!)
  cache.read(kept!)
  cache.forget(inMessage[1]!.id)
  cache.read(inMessage[1]!)
  cache.forgetMessage(messageID)
  expect([...inMessage, kept!].map((row) => cache.has(row.id))).toEqual([false, false, true])
})

/** The same database, but `then` runs between the answer to each query for rows and whoever asked for it. */
function answeredBefore<T extends object>(query: T, then: () => void): T {
  return new Proxy(query, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key)
      if (typeof value !== "function") return value
      return (...args: unknown[]) => {
        const result: unknown = Reflect.apply(value, target, args)
        if (key === "all") return (result as Effect.Effect<unknown>).pipe(Effect.tap(() => Effect.sync(then)))
        return typeof result === "object" && result !== null ? answeredBefore(result, then) : result
      }
    },
  })
}

for (const [name, read] of [
  ["one message's parts", (message: SessionV1.Info) => MessageV2.parts(message.id)],
  ["a prompt's texts", (message: SessionV1.Info) =>
    MessageV2.getUserText({ sessionID: message.sessionID, messageID: message.id }).pipe(Effect.map((found) => found!.parts))],
  ["a page", (message: SessionV1.Info) => MessageV2.page({ sessionID: message.sessionID, limit: 1 }).pipe(Effect.map(({ items }) => items[0]!.parts))],
] as const)
  for (const [invalidation, forget] of [
    ["the part was rewritten", (message: SessionV1.Info, id: PartID) => MessageV2.forgetPart(id)],
    ["its message was removed", (message: SessionV1.Info) => MessageV2.forgetMessageParts(message.id)],
    ["its session was removed", (message: SessionV1.Info) => MessageV2.forgetSessionParts(new Set([message.sessionID]))],
  ] as const)
    it.instance(`a read of ${name} does not put back what it fetched before ${invalidation}`, () =>
      Effect.gen(function* () {
        const database = yield* Database.Service
        const message = yield* createMessage()
        const rows = ["old", "other"].map((text) => ({
          id: PartID.ascending(), session_id: message.sessionID, message_id: message.id, time_created: 1, time_updated: 1,
          data: { type: "text" as const, text },
        }))
        for (const row of rows) yield* database.db.insert(PartTable).values(row).run().pipe(Effect.orDie)
        const [changed, other] = rows
        const stale = yield* read(message).pipe(
          Effect.provideService(Database.Service, { ...database, db: answeredBefore(database.db, () => forget(message, changed!.id)) }),
        )
        expect(stale.map((part) => part.id)).toEqual(rows.map((row) => row.id))

        // The same size and time, as a write within the same millisecond leaves it.
        const data = { type: "text" as const, text: "new" }
        yield* database.db.update(PartTable).set({ data, time_updated: 1 }).where(eq(PartTable.id, changed!.id)).run().pipe(Effect.orDie)
        const fresh = yield* read(message)
        expect(fresh[0]).toMatchObject({ text: "new" })
        // Only what was invalidated is read again.
        expect(fresh[1] === stale[1]).toBe(invalidation === "the part was rewritten")
        expect((yield* read(message))[0] === fresh[0]).toBe(true)
        expect(other!.id).toBe(fresh[1]!.id)
      }),
    )
