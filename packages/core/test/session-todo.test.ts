import { describe, expect } from "bun:test"
import { asc } from "drizzle-orm"
import { Effect } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { EventV2 } from "@opencode-ai/core/event"
import { Project } from "@opencode-ai/core/project"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionV2 } from "@opencode-ai/core/session"
import { MessageID, PartID } from "@opencode-ai/core/v1/session"
import { MessageTable, PartTable, SessionTable, TodoTable } from "@opencode-ai/core/session/sql"
import { SessionTodo } from "@opencode-ai/core/session/todo"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node, SessionTodo.node])))
const sessionID = SessionV2.ID.make("ses_todo_test")

const setup = Effect.gen(function* () {
  const { db } = yield* Database.Service
  yield* db
    .insert(ProjectTable)
    .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
    .run()
    .pipe(Effect.orDie)
  yield* db
    .insert(SessionTable)
    .values({
      id: sessionID,
      project_id: Project.ID.global,
      slug: "todo",
      directory: "/project",
      title: "todo",
      version: "test",
    })
    .run()
    .pipe(Effect.orDie)
})

describe("SessionTodo", () => {
  it.effect("replaces persisted todos in order and publishes updates", () =>
    Effect.gen(function* () {
      yield* setup
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      const todos = yield* SessionTodo.Service
      const published = new Array<EventV2.Payload>()
      const unsubscribe = yield* events.listen((event) =>
        Effect.sync(() => {
          if (event.type === SessionTodo.Event.Updated.type) published.push(event)
        }),
      )
      yield* Effect.addFinalizer(() => unsubscribe)

      yield* todos.update({
        sessionID,
        todos: [
          { content: "second", status: "pending", priority: "low" },
          { content: "first", status: "in_progress", priority: "high" },
        ],
      })
      expect(yield* todos.get(sessionID)).toEqual([
        { id: 1, content: "second", status: "pending", priority: "low" },
        { id: 2, content: "first", status: "in_progress", priority: "high" },
      ])
      expect(
        (yield* db.select().from(TodoTable).orderBy(asc(TodoTable.position)).all().pipe(Effect.orDie)).map((row) => ({
          content: row.content,
          position: row.position,
        })),
      ).toEqual([
        { content: "second", position: 1 },
        { content: "first", position: 2 },
      ])

      yield* todos.update({ sessionID, todos: [{ content: "replacement", status: "completed", priority: "medium" }] })
      expect(yield* todos.get(sessionID)).toEqual([
        { id: 1, content: "replacement", status: "completed", priority: "medium" },
      ])

      yield* todos.update({ sessionID, todos: [] })
      expect(yield* todos.get(sessionID)).toEqual([])
      expect(published.map((event) => event.data)).toEqual([
        {
          sessionID,
          todos: [
            { content: "second", status: "pending", priority: "low" },
            { content: "first", status: "in_progress", priority: "high" },
          ],
        },
        { sessionID, todos: [{ content: "replacement", status: "completed", priority: "medium" }] },
        { sessionID, todos: [] },
      ])
    }),
  )

  it.effect("merges changes by number, keeps the rows it doesn't touch, and counts both of two calls at once", () =>
    Effect.gen(function* () {
      yield* setup
      const { db } = yield* Database.Service
      const todos = yield* SessionTodo.Service
      yield* todos.merge({ sessionID, changes: [{ content: "one" }, { content: "two" }, { content: "three" }] })
      const stored = () => db.select().from(TodoTable).orderBy(asc(TodoTable.position)).all().pipe(Effect.orDie)
      const before = yield* stored()

      yield* Effect.all(
        [
          todos.merge({ sessionID, changes: [{ id: 2, status: "completed" }] }),
          todos.merge({ sessionID, changes: [{ content: "four" }] }),
          todos.merge({ sessionID, changes: [{ content: "five" }] }),
        ],
        { concurrency: "unbounded" },
      )

      const after = yield* stored()
      expect(after.map((row) => [row.position, row.status])).toEqual([
        [1, "pending"],
        [2, "completed"],
        [3, "pending"],
        [4, "pending"],
        [5, "pending"],
      ])
      expect(after.map((row) => row.content).toSorted()).toEqual(["five", "four", "one", "three", "two"])
      expect([after[0], after[2]]).toEqual([before[0], before[2]])
      expect(after[1].time_created).toBe(before[1].time_created)
    }),
  )

  it.effect("takes over a list an older version numbered from 0", () =>
    Effect.gen(function* () {
      yield* setup
      const { db } = yield* Database.Service
      const todos = yield* SessionTodo.Service
      yield* db
        .insert(TodoTable)
        .values(
          ["one", "two"].map((content, position) => ({
            session_id: sessionID,
            content,
            status: "pending",
            priority: "low",
            position,
            time_updated: 7,
          })),
        )
        .run()
        .pipe(Effect.orDie)
      expect((yield* todos.get(sessionID)).map((todo) => todo.id)).toEqual([1, 2])

      // A call that only looks: the numbers it is shown hold for the next one, and no item counts as changed.
      expect((yield* todos.merge({ sessionID, changes: [] })).list.map((todo) => todo.id)).toEqual([1, 2])
      const rows = yield* db.select().from(TodoTable).orderBy(asc(TodoTable.position)).all().pipe(Effect.orDie)
      expect(rows.map((row) => [row.position, row.time_updated])).toEqual([
        [1, 7],
        [2, 7],
      ])

      yield* todos.merge({ sessionID, changes: [{ id: 2, status: "completed" }] })
      expect(yield* todos.get(sessionID)).toEqual([
        { id: 1, content: "one", status: "pending", priority: "low" },
        { id: 2, content: "two", status: "completed", priority: "low" },
      ])
    }),
  )

  it.effect("closes no other item when an older version has numbered the list anew", () =>
    Effect.gen(function* () {
      yield* setup
      const { db } = yield* Database.Service
      const todos = yield* SessionTodo.Service
      const call = (n: number, list: unknown) =>
        Effect.gen(function* () {
          const id = MessageID.make(`msg_todo_${n}`)
          const time = { time_created: n, time_updated: n }
          yield* db
            .insert(MessageTable)
            .values({ id, session_id: sessionID, ...time, data: { role: "assistant" } as never })
            .run()
          yield* db
            .insert(PartTable)
            .values({
              id: PartID.make(`prt_todo_${n}`),
              message_id: id,
              session_id: sessionID,
              ...time,
              data: {
                type: "tool",
                tool: "todowrite",
                callID: `${n}`,
                state: { status: "completed", metadata: { todos: list } },
              } as never,
            })
            .run()
        }).pipe(Effect.orDie)
      const first = yield* todos.merge({
        sessionID,
        changes: [{ content: "one" }, { content: "two" }, { content: "three" }],
      })
      yield* call(1, first.list)

      // An older version: the whole list again, in another order, from 0.
      const rewritten = ["three", "one"].map((content) => ({ content, status: "pending", priority: "low" }))
      yield* db.delete(TodoTable).run().pipe(Effect.orDie)
      yield* db
        .insert(TodoTable)
        .values(rewritten.map((todo, position) => ({ ...todo, session_id: sessionID, position })))
        .run()
        .pipe(Effect.orDie)
      yield* call(2, rewritten)

      const published = new Array<EventV2.Payload>()
      const events = yield* EventV2.Service
      const unsubscribe = yield* events.listen((event) => Effect.sync(() => void published.push(event)))
      yield* Effect.addFinalizer(() => unsubscribe)
      const stale = yield* todos.merge({ sessionID, changes: [{ id: 1, status: "completed" }] })
      expect(stale).toMatchObject({
        renumbered: true,
        changed: [],
        refused: [expect.stringContaining("1 is not on the list")],
      })
      expect(yield* todos.get(sessionID)).toEqual([
        { id: 4, content: "three", status: "pending", priority: "low" },
        { id: 5, content: "one", status: "pending", priority: "low" },
      ])
      // The sidebar hears of the new numbers, although nothing else changed.
      expect(published.map((event) => event.type)).toEqual([SessionTodo.Event.Updated.type])
      const fresh = yield* todos.merge({ sessionID, changes: [{ id: 5, status: "completed" }] })
      expect(fresh.renumbered).toBeUndefined()
      expect(fresh.changed.map((change) => change.after.content)).toEqual(["one"])

      // An older version cleared it.
      yield* call(3, fresh.list)
      yield* db.delete(TodoTable).run().pipe(Effect.orDie)
      expect((yield* todos.merge({ sessionID, changes: [{ content: "four" }] })).added.map((todo) => todo.id)).toEqual([
        6,
      ])
    }),
  )
})
