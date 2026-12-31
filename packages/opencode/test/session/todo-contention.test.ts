import { expect } from "bun:test"
import { join } from "node:path"
import { Effect } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { EventV2 } from "@opencode-ai/core/event"
import { Project } from "@opencode-ai/core/project"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { SessionID } from "@/session/schema"
import { Todo } from "@/session/todo"
import { holdSqliteWriter } from "../../../core/test/fixture/sqlite-lock"
import { tmpdir } from "../fixture/fixture"
import { it } from "../lib/effect"

const root = LayerNode.group([Database.node, EventV2.node, Todo.node])

it.live(
  "legacy Todo.update persists the replacement and publishes it once after a 20-second writer lock",
  () =>
    Effect.gen(function* () {
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir()),
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      )
      const filename = join(tmp.path, "todo.sqlite")
      const layer = () => LayerNode.compile(root, [[Database.node, Database.layerFromPath(filename)]])
      const sessionID = SessionID.make("ses_legacy_todo_contention")
      const replacement = [
        { content: "second", status: "in_progress", priority: "high" },
        { content: "first", status: "pending", priority: "low" },
      ]

      yield* Effect.gen(function* () {
        const db = (yield* Database.Service).db
        const todo = yield* Todo.Service
        const events = yield* EventV2.Service
        yield* db
          .insert(ProjectTable)
          .values({ id: Project.ID.global, worktree: AbsolutePath.make(tmp.path), sandboxes: [] })
          .run()
        yield* db
          .insert(SessionTable)
          .values({
            id: sessionID,
            project_id: Project.ID.global,
            slug: "todo-contention",
            directory: tmp.path,
            title: "Todo contention",
            version: "test",
          })
          .run()
        yield* todo.update({ sessionID, todos: [{ content: "old", status: "pending", priority: "medium" }] })
        const published = new Array<unknown>()
        const unsubscribe = yield* events.listen((event) =>
          Effect.sync(() => {
            if (event.type === Todo.Event.Updated.type) published.push(event.data)
          }),
        )
        yield* Effect.addFinalizer(() => unsubscribe)

        yield* holdSqliteWriter(filename, 20_000)
        yield* todo.update({ sessionID, todos: replacement })

        expect(published).toEqual([{ sessionID, todos: replacement }])
      }).pipe(Effect.scoped, Effect.provide(layer()))

      const stored = yield* Todo.Service.use((todo) => todo.get(sessionID)).pipe(Effect.provide(layer()))
      expect(stored).toEqual(replacement.map((todo, index) => ({ id: index + 1, ...todo })))
    }),
  60_000,
)
