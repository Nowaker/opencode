import type {
  Event,
  createOpencodeClient,
  Project,
  Model,
  Provider,
  Permission,
  UserMessage,
  Message,
  Part,
  Config as SDKConfig,
} from "@opencode-ai/sdk"
import type {
  Provider as ProviderV2,
  Model as ModelV2,
  Auth,
  OwnerQuiescenceStatus,
  OwnerQuiescenceCapability,
} from "@opencode-ai/sdk/v2"

import type { BunShell } from "./shell.js"
import type { TaskModelPick, TaskModelRows, TaskModelTarget, ToolDefinition } from "./tool.js"
import type { LiveEvents } from "./live-events.js"
import type { MessageHistory } from "./message-history.js"
import type { ApprovedAction } from "./approved-action.js"
export type {
  ApprovedAction,
  ApprovedActionActivity,
  ApprovedActionBinding,
  ApprovedActionFailure,
  ApprovedActionOwner,
  ApprovedActionReceipt,
  ApprovedActionRefused,
  ApprovedActionStored,
} from "./approved-action.js"
export type { LiveEvents, LiveFrame } from "./live-events.js"
export type * from "./message-history.js"

export * from "./tool.js"

export type ProviderContext = {
  source: "env" | "config" | "custom" | "api"
  info: Provider
  options: Record<string, any>
}

export type WorkspaceInfo = {
  id: string
  type: string
  name: string
  branch: string | null
  directory: string | null
  extra: unknown | null
  projectID: string
}

export type WorkspaceTarget =
  | {
      type: "local"
      directory: string
    }
  | {
      type: "remote"
      url: string | URL
      headers?: HeadersInit
    }

export type WorkspaceAdapter = {
  name: string
  description: string
  configure(config: WorkspaceInfo): WorkspaceInfo | Promise<WorkspaceInfo>
  create(config: WorkspaceInfo, env: Record<string, string | undefined>, from?: WorkspaceInfo): Promise<void>
  remove(config: WorkspaceInfo): Promise<void>
  target(config: WorkspaceInfo): WorkspaceTarget | Promise<WorkspaceTarget>
}

export type OmoIdleCounts = {
  readonly queuedTasks: number
  readonly runningTasks: number
  readonly pendingParentWakes: number
  readonly monitors: number
}

export type OmoIdleParticipant = {
  readonly register: (readCounts: () => OmoIdleCounts | undefined) => Disposable
  readonly reserve: () => { readonly kind: "admitted"; readonly hold: Disposable } | { readonly kind: "held" | "closed" }
}

export type OmoIdleProof = {
  readonly version: 1
  readonly ownerID: string
  readonly generation: number
  readonly counts: OmoIdleCounts & { readonly shellJobs: number }
  readonly reservations: number
}

type OwnerQuiescenceAcquire =
  | { readonly status: "acquired"; readonly lease: Readonly<OwnerQuiescenceCapability> & Disposable }
  | { readonly status: "busy"; readonly active: number }
  | { readonly status: "sealed"; readonly generation: number }

export type PluginInput = {
  readonly promptOrigin?: 1
  /** This opencode can let a background bash command outlive it (`bash_background.keep_on_restart`), and follow it again. */
  readonly shellJobs?: 1
  /** The v1 compacting hook can project stored prompts through the message transform chain. */
  readonly transformHistoricalPrompts?: 1
  /** Whether and for what this instance's `task` tool uses a session's saved model picks. */
  readonly taskModelDefaults?: {
    readonly version: 2
    readonly supported: (directory: string) => Promise<boolean>
    /** The `task` tool's own rows; undefined where `supported` is false. */
    readonly rows: (input: { readonly directory: string; readonly sessionID: string }) => Promise<TaskModelRows | undefined>
  }
  readonly liveEvents?: LiveEvents
  readonly messageHistory?: MessageHistory
  readonly approvedAction?: ApprovedAction
  readonly ownerQuiescence?: {
    readonly sessionTransferFence?: 4
    readonly linkedResubmissionRecovery?: 1
    readonly status: () => Readonly<OwnerQuiescenceStatus> & { readonly omoIdle?: OmoIdleProof }
    readonly acquire: () => OwnerQuiescenceAcquire
    /** `reason` says in words what the counts are, or what keeps them from being known. */
    readonly acquireOmoIdle?: () =>
      | OwnerQuiescenceAcquire
      | { readonly status: "busy"; readonly active: number; readonly reason: string }
      | { readonly status: "unknown"; readonly reason: string }
    readonly omoIdleV1?: OmoIdleParticipant
    readonly release: (capability: Readonly<OwnerQuiescenceCapability>) => boolean
    readonly commit: (capability: Readonly<OwnerQuiescenceCapability>) => boolean
  }
  client: ReturnType<typeof createOpencodeClient>
  project: Project
  directory: string
  worktree: string
  experimental_workspace: {
    register(type: string, adapter: WorkspaceAdapter): void
  }
  /**
   * URL of this process's HTTP listener. Undefined when this process has no HTTP listener
   * (for example a TUI started without `--port`); use `client`, which is in-process then.
   */
  serverUrl?: URL
  $: BunShell
}

export type PluginOptions = Record<string, unknown>

export type Config = Omit<SDKConfig, "plugin"> & {
  plugin?: Array<string | [string, PluginOptions]>
}

export type Plugin = (input: PluginInput, options?: PluginOptions) => Promise<Hooks>

export type PluginModule = {
  id?: string
  server: Plugin
  tui?: never
}

type Rule = {
  key: string
  op: "eq" | "neq"
  value: string
}

export type AuthHook = {
  provider: string
  loader?: (auth: () => Promise<Auth>, provider: Provider) => Promise<Record<string, any>>
  methods: (
    | {
        type: "oauth"
        label: string
        prompts?: Array<
          | {
              type: "text"
              key: string
              message: string
              placeholder?: string
              validate?: (value: string) => string | undefined
              /** @deprecated Use `when` instead */
              condition?: (inputs: Record<string, string>) => boolean
              when?: Rule
            }
          | {
              type: "select"
              key: string
              message: string
              options: Array<{
                label: string
                value: string
                hint?: string
              }>
              /** @deprecated Use `when` instead */
              condition?: (inputs: Record<string, string>) => boolean
              when?: Rule
            }
        >
        authorize(inputs?: Record<string, string>): Promise<AuthOAuthResult>
      }
    | {
        type: "api"
        label: string
        prompts?: Array<
          | {
              type: "text"
              key: string
              message: string
              placeholder?: string
              validate?: (value: string) => string | undefined
              /** @deprecated Use `when` instead */
              condition?: (inputs: Record<string, string>) => boolean
              when?: Rule
            }
          | {
              type: "select"
              key: string
              message: string
              options: Array<{
                label: string
                value: string
                hint?: string
              }>
              /** @deprecated Use `when` instead */
              condition?: (inputs: Record<string, string>) => boolean
              when?: Rule
            }
        >
        authorize?(inputs?: Record<string, string>): Promise<
          | {
              type: "success"
              key: string
              provider?: string
              metadata?: Record<string, string>
            }
          | {
              type: "failed"
            }
        >
      }
  )[]
}

export type AuthOAuthResult = { url: string; instructions: string } & (
  | {
      method: "auto"
      callback(): Promise<
        | ({
            type: "success"
            provider?: string
          } & (
            | {
                refresh: string
                access: string
                expires: number
                accountId?: string
                enterpriseUrl?: string
              }
            | { key: string; metadata?: Record<string, string> }
          ))
        | {
            type: "failed"
          }
      >
    }
  | {
      method: "code"
      callback(code: string): Promise<
        | ({
            type: "success"
            provider?: string
          } & (
            | {
                refresh: string
                access: string
                expires: number
                accountId?: string
                enterpriseUrl?: string
              }
            | { key: string; metadata?: Record<string, string> }
          ))
        | {
            type: "failed"
          }
      >
    }
)

export type ProviderHookContext = {
  auth?: Auth
}

export type ProviderHook = {
  id: string
  models?: (provider: ProviderV2, ctx: ProviderHookContext) => Promise<Record<string, ModelV2>>
}

/** @deprecated Use AuthOAuthResult instead. */
export type AuthOuathResult = AuthOAuthResult

export type CompactionModel = {
  providerID: string
  modelID: string
  limit: { context: number; input?: number; output: number }
}

export type AutoSwitchRoute = {
  readonly agent: string
  readonly providerID: string
  readonly modelID: string
  readonly variant: string | null
}

export type AutoSwitchContext = {
  readonly version: 1
  readonly preferred: AutoSwitchRoute
  readonly effective: AutoSwitchRoute
}

/** Something that runs for a session outside its turn, as `background.list` lists it. */
export type BackgroundItem = {
  id: string
  /** The tool that started it. */
  tool: string
  /** Its description or command. */
  title: string
  /** The session it runs in, for a subagent that has one. */
  childSessionID?: string
  startedAt: number
  endedAt?: number
  status: "running" | "paused" | "completed" | "failed" | "cancelled"
  /** Why it is in this status, such as the reason of a pause. */
  note?: string
  /** Whether its result starts a turn or is read with the next message. Absent when nobody delivers it. */
  wake?: "turn" | "queue"
  /** Its result was handed over with this `wake`, which no longer changes. */
  wakeFixed?: boolean
  /** The message that carries its result, once that is stored in the session. */
  resultMessageID?: string
  /** A queued item whose failure starts a turn all the same. */
  failureStartsTurn?: boolean
}

/** A step that failed and that opencode itself would not try again. */
export type StepFailure = {
  readonly version: 1
  readonly sessionID: string
  readonly parentSessionID?: string
  /** The user message the step answers. */
  readonly messageID: string
  /** The route the step ran on. */
  readonly route: AutoSwitchRoute
  /** Set while an automatic switch moved the step to `route`. Such a step can wait, but not go on with another model. */
  readonly autoSwitch?: AutoSwitchContext
  /** The error as the message would store it, in a copy. */
  readonly error: { readonly name: string; readonly data?: unknown }
  /**
   * Whether the step called a tool. It is then kept, and the turn goes on from its results. One that the provider runs
   * itself does not count.
   */
  readonly toolCalled: boolean
  /** When the newest step of the session that did not break off was over. */
  readonly lastStepAt?: number
}

export type StepFailureDecision =
  /** Pause the session and try the step again at `until` (epoch ms), or once somebody unpauses it. */
  | { readonly kind: "wait"; readonly until?: number; readonly reason: string }
  /** Go on at once with another model or effort, which the message and the session then name. */
  | {
      readonly kind: "reroute"
      readonly model: { readonly providerID: string; readonly modelID: string; readonly variant?: string }
      readonly reason: string
    }

/** A wait after a failed step whose time has come. */
export type StepRetry = {
  readonly version: 1
  readonly sessionID: string
  /** The user message whose step is tried again. */
  readonly messageID?: string
}

export interface Hooks {
  /** Supplies the model picked for a subtask, asked from inside a tool that opted in with `taskModelDefault`. */
  "experimental.task.modelPick.resolve"?: (
    input: {
      readonly version: 2
      readonly sessionID: string
      readonly messageID: string
      readonly callID: string
      readonly agent: string
      readonly target: TaskModelTarget
    },
    output: { pick?: TaskModelPick },
  ) => Promise<void>
  /**
   * Asked before a failed step ends its turn, and before its error is stored or announced. opencode has used up its own
   * retries by then. Without a decision the turn ends with the error. `reason` is shown in the conversation.
   */
  "experimental.session.step.failed"?: (
    input: StepFailure,
    output: { decision?: StepFailureDecision },
  ) => Promise<void>
  /**
   * Asked right before the time of a `wait` ends it. With `postpone`, a reason for the log, the session stays paused and
   * opencode asks again a minute later. An unpause does not ask, except for a subagent that waits in another opencode process.
   */
  "experimental.session.step.retry"?: (input: StepRetry, output: { postpone?: string }) => Promise<void>
  "experimental.chat.autoSwitch.prepare"?: (
    input: {
      readonly version: 1
      readonly sessionID: string
      readonly source: AutoSwitchRoute
      readonly target: AutoSwitchRoute
    },
    output: { decision?: "allow" | "deny" },
  ) => Promise<void>
  dispose?: () => Promise<void>
  event?: (input: { event: Event }) => Promise<void>
  config?: (input: Config) => Promise<void>
  tool?: {
    [key: string]: ToolDefinition
  }
  auth?: AuthHook
  provider?: ProviderHook
  /**
   * Called when a new message is received
   */
  "chat.message"?: (
    input: {
      sessionID: string
      agent?: string
      model?: { providerID: string; modelID: string }
      messageID?: string
      variant?: string
      /** Owner attempt correlation from prompt_async; not proof of authorship. */
      vibetermInboxPromptAttempt?: string
    },
    output: { message: UserMessage; parts: Part[]; vibetermPausePromptOrigin?: "machine" },
  ) => Promise<void>
  /**
   * Modify parameters sent to LLM
   */
  "chat.params"?: (
    input: {
      sessionID: string
      agent: string
      model: Model
      provider: ProviderContext
      message: UserMessage
      autoSwitch?: AutoSwitchContext
    },
    output: {
      temperature: number
      topP: number
      topK: number
      maxOutputTokens: number | undefined
      options: Record<string, any>
    },
  ) => Promise<void>
  "chat.headers"?: (
    input: {
      sessionID: string
      agent: string
      model: Model
      provider: ProviderContext
      message: UserMessage
      autoSwitch?: AutoSwitchContext
    },
    output: { headers: Record<string, string> },
  ) => Promise<void>
  "permission.ask"?: (input: Permission, output: { status: "ask" | "deny" | "allow" }) => Promise<void>
  "command.execute.before"?: (
    input: { command: string; sessionID: string; arguments: string },
    output: { parts: Part[] },
  ) => Promise<void>
  "tool.execute.before"?: (
    input: { tool: string; sessionID: string; callID: string; autoSwitch?: AutoSwitchContext },
    output: { args: any },
  ) => Promise<void>
  "shell.env"?: (
    input: {
      cwd: string
      sessionID?: string
      messageID?: string
      callID?: string
      /** What runs in this environment: the agent's shell tool, a user `!` command, or a user terminal. */
      source?: "tool" | "shell" | "pty"
    },
    output: { env: Record<string, string> },
  ) => Promise<void>
  "tool.execute.after"?: (
    input: { tool: string; sessionID: string; callID: string; args: any; autoSwitch?: AutoSwitchContext },
    output: {
      title: string
      output: string
      metadata: any
    },
  ) => Promise<void>
  /** Request-only text after a completed tool wave. The 40 ms acceptance window cannot preempt synchronous code or cancel its promise. */
  "experimental.chat.request.tail"?: (
    input: {
      sessionID: string
      parentSessionID?: string
      agent: string
      model: { providerID: string; modelID: string }
      turnID: string
      wave?: { messageID: string; toolCallCount: number; hasPublicText: boolean }
    },
    output: { text?: string },
  ) => Promise<void>
  "experimental.chat.messages.transform"?: (
    input: { autoSwitch?: AutoSwitchContext; compactionID?: string },
    output: {
      messages: {
        info: Message
        parts: Part[]
      }[]
    },
  ) => Promise<void>
  "experimental.chat.system.transform"?: (
    input: { sessionID?: string; model: Model; autoSwitch?: AutoSwitchContext },
    output: {
      system: string[]
    },
  ) => Promise<void>
  "experimental.provider.small_model"?: (input: { provider: ProviderV2 }, output: { model?: ModelV2 }) => Promise<void>
  /**
   * Called before session compaction starts. Allows plugins to customize
   * the compaction prompt.
   *
   * Input:
   * - `previousSummary`: Text of the newest prior summary, absent on a first compaction
   * - `model`: The model that writes the summary
   * - `conversationModel`: The model the conversation continues on, absent when it cannot be resolved
   * - `retainedMessages`: Messages kept verbatim after the summary if compaction succeeds, in continuation
   *   order: the retained tail, the overflow replay, then queued prompts. `id` is the original message ID,
   *   `text` uses the compaction conversation format, and `rawText` is a user message's own text parts
   *   joined by blank lines.
   *
   * Output:
   * - `context`: Additional context strings appended to the default prompt
   * - `prompt`: If set, replaces the default compaction prompt entirely
   * - `previousSummary`: The prior summary the default prompt anchors to, initialized from the input
   * - `stopSequences`: Literal output boundaries, initialized to []; matched text is suppressed locally
   */
  "experimental.session.compacting"?: (
    input: {
      sessionID: string
      previousSummary?: string
      model?: CompactionModel
      conversationModel?: CompactionModel
      retainedMessages?: { id: string; role: "user" | "assistant"; text: string; rawText?: string }[]
      /** Available during this hook. Missing rows are unavailable; empty parts are authoritative. */
      transformHistoricalPrompts?: (messageIDs: readonly string[]) => Promise<readonly {
        id: string
        parts: readonly { id: string; type: "text"; text: string; synthetic?: boolean; ignored?: boolean }[]
      }[]>
    },
    output: { context: string[]; prompt?: string; previousSummary?: string; stopSequences?: string[] },
  ) => Promise<void>
  /**
   * Called after compaction succeeds and before a synthetic user
   * auto-continue message is added.
   *
   * - `enabled`: Defaults to `true`. Set to `false` to skip the synthetic
   *   user "continue" turn.
   */
  "experimental.compaction.autocontinue"?: (
    input: {
      sessionID: string
      agent: string
      model: Model
      provider: ProviderContext
      message: UserMessage
      overflow: boolean
    },
    output: { enabled: boolean },
  ) => Promise<void>
  /**
   * Called when a compaction is over: once it succeeded, or once it failed and none of its tries is left. A failure of the
   * network, the provider or an account uses up no tries and is not announced here, nor is a compaction that was
   * canceled, paused or put off. Nothing waits for the hook, so the session may go on before it returns.
   *
   * - `model`: The model that writes the summary
   * - `attempts`: How many tries failed. Requests of different sizes within one try count once
   * - `error`: The last error, word for word as the provider sent it
   * - `firstFailedAt`, `failedAt`: When the first and the last try failed, in milliseconds
   */
  "experimental.compaction.settled"?: (
    input: { sessionID: string; model: { providerID: string; modelID: string } } & (
      | { outcome: "succeeded" }
      | { outcome: "failed"; attempts: number; error: string; firstFailedAt: number; failedAt: number }
    ),
    output: {},
  ) => Promise<void>
  "experimental.text.complete"?: (
    input: { sessionID: string; messageID: string; partID: string },
    output: { text: string },
  ) => Promise<void>
  /**
   * Modify tool definitions (description, parameters and JSON Schema) sent to LLM.
   * `jsonSchema` is the schema the model sees; for a built-in tool it is a copy
   * the plugin may extend.
   */
  "tool.definition"?: (
    input: { toolID: string },
    output: { description: string; parameters: any; jsonSchema?: { properties?: Record<string, unknown>; [key: string]: unknown } },
  ) => Promise<void>
  /**
   * Keep a tool's schema out of the request until the model looks it up with
   * the provider's tool search. Called once per tool of every request,
   * built-in, plugin and MCP alike; `deferred: true` sends it with
   * `defer_loading`. With `@ai-sdk/openai` opencode adds the Responses
   * `tool_search` tool itself. With `@ai-sdk/anthropic` the endpoint must
   * supply the search (a proxy such as Meridian does); the Anthropic API
   * itself rejects deferred tools without one.
   */
  "tool.deferral"?: (
    input: { toolID: string; providerID: string; modelID: string; npm: string },
    output: { deferred: boolean },
  ) => Promise<void>
  /**
   * List what runs for a session outside its turn. `items` starts with the
   * session's own background commands and other calls that moved there; add
   * what this plugin runs, and set `wake` on a call whose result this plugin
   * delivers. `leftByStop` has the IDs of calls that moved by themselves in a
   * turn a person then stopped: until the next turn begins, their results are
   * queued unless the person switched them. Keep listing an
   * ended item, with `resultMessageID` once its result is stored: opencode
   * leaves it out when the model has read that message. Call the
   * `experimental.background.changed` route when the list changes.
   */
  "background.list"?: (input: { sessionID: string; leftByStop: string[] }, output: { items: BackgroundItem[] }) => Promise<void>
  /**
   * The person switched what an item's result does. The plugin that delivers
   * it changes that and sets `wake` to what will really happen, with
   * `late: true` when the result had already reached the session. Leave
   * `output` alone for an item of someone else. Not called for a stored
   * result: opencode starts the turn that reads it.
   *
   * With `stop` the person is about to stop the item by name, so its end is no
   * news to them and starts no turn (`wake` is "queue"). That is no choice of
   * theirs: an item they had switched before keeps what they chose.
   */
  "background.wake"?: (
    input: { sessionID: string; id: string; wake: "turn" | "queue"; stop?: boolean },
    output: { wake?: "turn" | "queue"; late?: boolean },
  ) => Promise<void>
  /**
   * The person stops an item that opencode cannot stop itself. The plugin that
   * runs it stops it and sets `ended`: true once nothing of it runs, false when
   * it was only told to stop. For a subagent, true means that it was told to
   * stop and counts as cancelled; for a command, that its process is gone.
   * Leave `output` alone for an item of someone else, or one that has ended
   * already.
   */
  "background.stop"?: (input: { sessionID: string; id: string }, output: { ended?: boolean }) => Promise<void>
}
