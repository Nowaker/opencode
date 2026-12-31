export * as SessionTodo from "./session-todo"

import { Schema } from "effect"
import { define, inventory } from "./event"
import { PositiveInt } from "./schema"
import { SessionID } from "./session-id"

export const Info = Schema.Struct({
  id: Schema.optional(PositiveInt).annotate({ description: "The item's number on the list, which stays its own" }),
  content: Schema.String.annotate({ description: "Brief description of the task" }),
  status: Schema.String.annotate({
    description: "Current status of the task: pending, in_progress, completed, cancelled",
  }),
  priority: Schema.String.annotate({
    description: "Priority level of the task: high, medium, low",
  }),
}).annotate({ identifier: "Todo" })
export interface Info extends Schema.Schema.Type<typeof Info> {}

/** What a call says about one item: a known number changes the fields given here, no number adds an item. */
export const Change = Schema.Struct({
  id: Schema.optional(Schema.Int).annotate({
    description: "The item's number. Leave it out to add an item: the answer gives its number",
  }),
  content: Schema.optional(Schema.String).annotate({
    description: "The item's text. Only for a new item or a new text",
  }),
  status: Schema.optional(Schema.String).annotate({
    description: "pending (default for a new item), in_progress, completed or cancelled",
  }),
  priority: Schema.optional(Schema.String).annotate({ description: "high, medium (default for a new item) or low" }),
})
export interface Change extends Schema.Schema.Type<typeof Change> {}

const Updated = define({
  type: "todo.updated",
  schema: {
    sessionID: SessionID,
    todos: Schema.Array(Info),
  },
})
export const Event = { Updated, Definitions: inventory(Updated) }
