export * as SessionTodo from "./todo"

import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { SessionTodo } from "@opencode-ai/schema/session-todo"
import { Database } from "../database/database"
import { makeLocationNode } from "../effect/app-node"
import { EventV2 } from "../event"
import { SessionSchema } from "./schema"
import { MessageTable, PartTable, TodoTable } from "./sql"
import { TodoMerge } from "./todo-merge"

export const Info = SessionTodo.Info
export type Info = typeof Info.Type
export const Change = SessionTodo.Change
export type Change = typeof Change.Type
export const Event = SessionTodo.Event

export interface Interface {
  readonly update: (input: {
    readonly sessionID: SessionSchema.ID
    readonly todos: ReadonlyArray<Info>
  }) => Effect.Effect<void>
  /** Changes and adds the given items, by their numbers, and leaves the others alone. */
  readonly merge: (input: {
    readonly sessionID: SessionSchema.ID
    readonly changes: ReadonlyArray<Change>
  }) => Effect.Effect<TodoMerge.Result>
  readonly get: (sessionID: SessionSchema.ID) => Effect.Effect<ReadonlyArray<TodoMerge.Item>>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/v2/SessionTodo") {}

type Db = Database.Interface["db"]

export const rows = (db: Pick<Db, "select">, sessionID: SessionSchema.ID) =>
  db
    .select()
    .from(TodoTable)
    .where(eq(TodoTable.session_id, sessionID))
    .orderBy(asc(TodoTable.position))
    .all()
    .pipe(Effect.map(TodoMerge.numbered))

/** Replaces the whole list. An item without a number gets its place in the list as one. */
export const replaceRows = (
  db: Pick<Db, "delete" | "insert">,
  sessionID: SessionSchema.ID,
  todos: ReadonlyArray<Info>,
) =>
  Effect.gen(function* () {
    yield* db.delete(TodoTable).where(eq(TodoTable.session_id, sessionID)).run()
    if (todos.length === 0) return
    yield* db
      .insert(TodoTable)
      .values(
        todos.map((todo, index) => ({
          session_id: sessionID,
          content: todo.content,
          status: todo.status,
          priority: todo.priority,
          position: todo.id ?? index + 1,
        })),
      )
      .run()
  })

/** How far back a call is looked for that still gave numbers. What came before is long out of the model's sight. */
const REMEMBERED = 1_000

/** The highest number in the recent to-do calls of a session. Only read when the list itself can't tell. */
const usedNumber = (db: Pick<Db, "select">, sessionID: SessionSchema.ID) => {
  const recent = db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(eq(MessageTable.session_id, sessionID))
    .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
    .limit(REMEMBERED)
    .as("recent")
  return db
    .select({
      last: sql<
        number | null
      >`max((select max(value ->> 'id') from json_each(${PartTable.data}, '$.state.metadata.todos')))`,
    })
    .from(recent)
    .innerJoin(PartTable, eq(PartTable.message_id, recent.id))
    .where(sql`json_valid(${PartTable.data}) and ${PartTable.data} ->> '$.tool' = 'todowrite'`)
    .get()
    .pipe(Effect.map((row) => row?.last ?? 0))
}

/** Moves the positions of a list that starts at 0. By way of negative ones, because no two rows may meet. */
const renumberRows = (db: Pick<Db, "update">, sessionID: SessionSchema.ID, first: number) =>
  Effect.gen(function* () {
    const move = (position: SQL) =>
      db
        .update(TodoTable)
        .set({ position, time_updated: sql`${TodoTable.time_updated}` })
        .where(eq(TodoTable.session_id, sessionID))
        .run()
    yield* move(sql`-${TodoTable.position} - ${first}`)
    yield* move(sql`-${TodoTable.position}`)
  })

/** Reads the list and writes what the changes make of it, all in the caller's transaction: two calls at once both count. */
export const mergeRows = (
  db: Pick<Db, "select" | "delete" | "insert" | "update">,
  sessionID: SessionSchema.ID,
  changes: ReadonlyArray<Change>,
) =>
  Effect.gen(function* () {
    const stored = yield* db.select().from(TodoTable).where(eq(TodoTable.session_id, sessionID)).all()
    // An older version wrote this list and numbered it from 0, or it is empty, perhaps because one cleared it.
    const rewritten = TodoMerge.rewritten(stored)
    const used = rewritten || stored.length === 0 ? yield* usedNumber(db, sessionID) : 0
    const items = TodoMerge.numbered(stored, used)
    // The numbers are kept from here on, also when a call only looks: the next one goes by what it was shown.
    if (rewritten) yield* renumberRows(db, sessionID, items[0].id)
    const merged = TodoMerge.merge(items, changes, used)
    const result = rewritten && used > 0 ? { ...merged, renumbered: true } : merged
    if (result.changed.length + result.added.length === 0) return result
    // Only the rows that changed, so that each item keeps the times it was added and last changed.
    yield* Effect.forEach(
      result.changed,
      ({ after }) =>
        db
          .update(TodoTable)
          .set({ content: after.content, status: after.status, priority: after.priority })
          .where(and(eq(TodoTable.session_id, sessionID), eq(TodoTable.position, after.id)))
          .run(),
      { discard: true },
    )
    if (result.added.length > 0)
      yield* db
        .insert(TodoTable)
        .values(result.added.map(({ id, ...item }) => ({ ...item, session_id: sessionID, position: id })))
        .run()
    return result
  })

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const events = yield* EventV2.Service

    const update = Effect.fn("SessionTodo.update")(function* (input: {
      readonly sessionID: SessionSchema.ID
      readonly todos: ReadonlyArray<Info>
    }) {
      yield* db.transaction((tx) => replaceRows(tx, input.sessionID, input.todos)).pipe(Effect.orDie)
      yield* events.publish(Event.Updated, input)
    })

    const merge = Effect.fn("SessionTodo.merge")(function* (input: {
      readonly sessionID: SessionSchema.ID
      readonly changes: ReadonlyArray<Change>
    }) {
      const result = yield* db
        .transaction((tx) => mergeRows(tx, input.sessionID, input.changes), { behavior: "immediate" })
        .pipe(Effect.orDie)
      if (result.changed.length + result.added.length > 0 || result.renumbered)
        yield* events.publish(Event.Updated, { sessionID: input.sessionID, todos: result.list })
      return result
    })

    const get = Effect.fn("SessionTodo.get")((sessionID: SessionSchema.ID) => rows(db, sessionID).pipe(Effect.orDie))

    return Service.of({ update, merge, get })
  }),
)

export const node = makeLocationNode({ service: Service, layer, deps: [EventV2.node, Database.node] })
