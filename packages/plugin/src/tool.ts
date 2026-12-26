import { z } from "zod"
import type { AutoSwitchContext } from "./index.js"

export type ToolContext = {
  sessionID: string
  messageID: string
  agent: string
  readonly autoSwitch?: AutoSwitchContext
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
      /**
       * End the turn with this result, as if the model had given its final
       * answer: it is stored, the model isn't called again and the turn counts
       * as completed, not aborted. Only honored when this is the only tool call
       * the model made in its step; otherwise the turn goes on as usual. Also
       * ignored in a turn that has to return structured output.
       */
      endTurn?: boolean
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
  execute(args: z.infer<z.ZodObject<Args>>, context: ToolContext): Promise<ToolResult>
}) {
  return input
}
tool.schema = z

export type ToolDefinition = ReturnType<typeof tool>
