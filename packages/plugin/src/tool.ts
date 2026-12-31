import { z } from "zod"
import type { AutoSwitchContext } from "./index.js"

/** The subtasks a model is picked for: those of a category, or those of an agent called by name. */
export type TaskModelTarget = { kind: "category" | "agent"; name: string }
/** `model` is "provider/model". A null `variant` is the model's own default, not a variant the agent is pinned to. */
export type TaskModelPick = { model: string; variant: string | null }
/** One target and what it runs on without a pick. A null `model` is opencode's default model. */
export type TaskModelRow = TaskModelTarget & {
  model: string | null
  variant: string | null
  /** Why no task can start on this target right now. */
  unavailable?: string
}
export type TaskModelRows = {
  rows: readonly TaskModelRow[]
  /** Why picks do not count in this session at all. */
  notApplied?: string
}

export type ToolContext = {
  sessionID: string
  messageID: string
  agent: string
  readonly autoSwitch?: AutoSwitchContext
  /** Present for a tool that opted in with `taskModelDefault`. Rejects when the session's picks could not be read. */
  readonly taskModelDefault?: {
    version: 2
    resolve(target: TaskModelTarget): Promise<TaskModelPick | undefined>
  }
  /**
   * Current project directory for this session.
   * Prefer this over process.cwd() when resolving relative paths.
   */
  directory: string
  /**
   * Project worktree root for this session.
   * Useful for generating stable relative paths (e.g. path.relative(worktree, absPath)).
   */
  worktree: string
  abort: AbortSignal
  metadata(input: { title?: string; metadata?: { [key: string]: any } }): void
  ask(input: AskInput): Promise<void>
  /**
   * Runs `work`, which waits for a person: a question, a password, a
   * fingerprint. Meanwhile the call's time limit stands still and the call
   * does not move to the background (`tool_background`).
   */
  waitForPerson<T>(work: () => Promise<T>): Promise<T>
}

type AskInput = {
  permission: string
  patterns: string[]
  always: string[]
  metadata: { [key: string]: any }
}

export type ToolAttachment = {
  type: "file"
  mime: string
  url: string
  filename?: string
}

export type ToolResult =
  | string
  | {
      title?: string
      output: string
      metadata?: { [key: string]: any }
      attachments?: ToolAttachment[]
    }

export function tool<Args extends z.ZodRawShape>(input: {
  description: string
  args: Args
  /**
   * Default time limit for a call, in milliseconds, or `false` for none.
   * A call still running past it is aborted through `context.abort` and ends
   * with an error. When omitted, the global `tool_timeout.default` applies
   * (30 minutes unless configured); a user's `tool_timeout.<tool>` overrides
   * either.
   */
  timeout?: number | false
  /** A server plugin's tool that starts subtasks opts in to the session's saved picks for them. */
  taskModelDefault?: 2
  /** On the `task` tool: every target a task can start on, with its own setting. It ignores picks and changes nothing. */
  taskModelRows?(input: { sessionID: string }): Promise<TaskModelRows>
  /**
   * `false` keeps the tool's calls out of the background (`tool_background`),
   * however long they take: for one whose result the model must have before it
   * goes on, or that acts on the session itself. Only a person who stops the
   * turn lets such a call finish there.
   */
  background?: false
  /**
   * The tool only looks something up and changes nothing, in the project or
   * anywhere else. A call of it does not wait for the project's file snapshot,
   * and a person who stops the turn stops it too. Any other call that is
   * already executing then finishes in the background.
   */
  readOnly?: boolean
  execute(args: z.infer<z.ZodObject<Args>>, context: ToolContext): Promise<ToolResult>
}) {
  return input
}
tool.schema = z

export type ToolDefinition = ReturnType<typeof tool>
