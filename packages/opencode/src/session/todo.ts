import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionID } from "./schema"
import { Effect, Layer, Context } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { SessionTodo as CoreTodo } from "@opencode-ai/core/session/todo"
import type { TodoMerge } from "@opencode-ai/core/session/todo-merge"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionTodo } from "@opencode-ai/schema/session-todo"

export const Info = SessionTodo.Info
export type Info = SessionTodo.Info

export const Change = SessionTodo.Change
export type Change = SessionTodo.Change

export const Event = SessionTodo.Event

export interface Interface {
  readonly update: (input: { sessionID: SessionID; todos: ReadonlyArray<Info> }) => Effect.Effect<void>
  /** Changes and adds the given items, by their numbers, and leaves the others alone. */
  readonly merge: (input: { sessionID: SessionID; changes: ReadonlyArray<Change> }) => Effect.Effect<TodoMerge.Result>
  readonly get: (sessionID: SessionID) => Effect.Effect<TodoMerge.Item[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionTodo") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const { db } = yield* Database.Service

    const update = Effect.fn("Todo.update")(function* (input: { sessionID: SessionID; todos: ReadonlyArray<Info> }) {
      yield* DatabaseTransaction.immediate(db, () => CoreTodo.replaceRows(db, input.sessionID, input.todos)).pipe(
        Effect.orDie,
      )
      yield* events.publish(Event.Updated, input)
    })

    const merge = Effect.fn("Todo.merge")(function* (input: { sessionID: SessionID; changes: ReadonlyArray<Change> }) {
      const result = yield* DatabaseTransaction.immediate(db, () =>
        CoreTodo.mergeRows(db, input.sessionID, input.changes),
      ).pipe(Effect.orDie)
      if (result.changed.length + result.added.length > 0 || result.renumbered)
        yield* events.publish(Event.Updated, { sessionID: input.sessionID, todos: result.list })
      return result
    })

    const get = Effect.fn("Todo.get")((sessionID: SessionID) => CoreTodo.rows(db, sessionID).pipe(Effect.orDie))

    return Service.of({ update, merge, get })
  }),
)

export const node = LayerNode.make({ service: Service, layer: layer, deps: [EventV2Bridge.node, Database.node] })

export * as Todo from "./todo"
