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
  execute(args: z.infer<z.ZodObject<Args>>, context: ToolContext): Promise<ToolResult>
}) {
  return input
}
tool.schema = z

export type ToolDefinition = ReturnType<typeof tool>
