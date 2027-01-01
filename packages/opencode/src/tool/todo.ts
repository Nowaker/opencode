import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import DESCRIPTION_WRITE from "./todowrite.txt"
import { TodoMerge } from "@opencode-ai/core/session/todo-merge"
import { Todo } from "../session/todo"

export const Parameters = Schema.Struct({
  todos: Schema.optional(Schema.mutable(Schema.Array(Todo.Change))).annotate({
    description: "Only the items that change or are new. All others stay as they are",
  }),
  show: Schema.optional(Schema.String).annotate({
    description: 'Also return items: "open", "all", or numbers such as "12, 40-44" for their full text',
  }),
})

type Metadata = {
  /** The whole list after the call. */
  todos: readonly TodoMerge.Item[]
  /** The items this call changed or added. */
  changed: readonly TodoMerge.Item[]
}

export const TodoWriteTool = Tool.define<typeof Parameters, Metadata, Todo.Service>(
  "todowrite",
  Effect.gen(function* () {
    const todo = yield* Todo.Service

    return {
      description: DESCRIPTION_WRITE,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context<Metadata>) =>
        Effect.gen(function* () {
          yield* ctx.ask({
            permission: "todowrite",
            patterns: ["*"],
            always: ["*"],
            metadata: {},
          })

          const result = yield* todo.merge({ sessionID: ctx.sessionID, changes: params.todos ?? [] })

          return {
            title: `${result.list.filter(TodoMerge.open).length} todos`,
            output: TodoMerge.answer(result, params.todos?.length ? params.show : (params.show ?? "open")),
            metadata: {
              todos: result.list,
              changed: [...result.changed.map((change) => change.after), ...result.added],
            },
          }
        }),
    } satisfies Tool.DefWithoutID<typeof Parameters, Metadata>
  }),
)
