export * as TodoWriteTool from "./todowrite"

import { ToolFailure } from "@opencode-ai/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { PermissionV2 } from "../permission"
import { SessionTodo } from "../session/todo"
import { TodoMerge } from "../session/todo-merge"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "todowrite"

export const Input = Schema.Struct({
  todos: Schema.optional(Schema.Array(SessionTodo.Change)).annotate({
    description: "Only the items that change or are new. All others stay as they are",
  }),
  show: Schema.optional(Schema.String).annotate({
    description: 'Also return items: "open", "all", or numbers such as "12, 40-44" for their full text',
  }),
})

export const Output = Schema.Struct({
  todos: Schema.Array(SessionTodo.Info).annotate({ description: "The whole list after the call" }),
  changed: Schema.Array(SessionTodo.Info).annotate({ description: "The items this call changed or added" }),
  answer: Schema.String,
})
export type Output = typeof Output.Type

const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const todos = yield* SessionTodo.Service
    const permission = yield* PermissionV2.Service

    yield* tools
      .register({
        [name]: Tool.make({
          description:
            "Create and maintain a structured task list for the current coding session. Use it to track progress during multi-step work and keep todo statuses current. Every item has a number that stays its own: send only the items that change, with their number, and new items without one. Items you don't send stay as they are.",
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [{ type: "text", text: output.answer }],
          execute: (input, context) =>
            Effect.gen(function* () {
              yield* permission.assert({
                action: name,
                resources: ["*"],
                save: ["*"],
                sessionID: context.sessionID,
                agent: context.agent,
                source: { type: "tool", messageID: context.assistantMessageID, callID: context.toolCallID },
              })
              const result = yield* todos.merge({ sessionID: context.sessionID, changes: input.todos ?? [] })
              return {
                todos: result.list,
                changed: [...result.changed.map((change) => change.after), ...result.added],
                answer: TodoMerge.answer(result, input.todos?.length ? input.show : (input.show ?? "open")),
              }
            }).pipe(Effect.mapError(() => new ToolFailure({ message: "Unable to update todos" }))),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/todowrite",
  layer,
  deps: [ToolRegistry.node, PermissionV2.node, SessionTodo.node],
})
