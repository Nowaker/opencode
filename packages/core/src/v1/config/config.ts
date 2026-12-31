export * as ConfigV1 from "./config"

import { Schema } from "effect"
import { NonNegativeInt, PositiveInt, type DeepMutable } from "../../schema"
import { ConfigExperimental } from "../../config/experimental"
import { ConfigReference } from "../../config/reference"
import { ConfigAgentV1 } from "./agent"
import { ConfigAttachmentV1 } from "./attachment"
import { ConfigCommandV1 } from "./command"
import { ConfigFormatterV1 } from "./formatter"
import { ConfigLayoutV1 } from "./layout"
import { ConfigLSPV1 } from "./lsp"
import { ConfigMCPV1 } from "./mcp"
import { ConfigPermissionV1 } from "./permission"
import { ConfigPluginV1 } from "./plugin"
import { ConfigProviderV1 } from "./provider"
import { ConfigServerV1 } from "./server"
import { ConfigSkillsV1 } from "./skills"

export type Layout = ConfigLayoutV1.Layout

export const WellKnown = Schema.Struct({
  config: Schema.optional(Schema.Json),
  remote_config: Schema.optional(Schema.Json),
})

const LogLevelRef = Schema.Literals(["DEBUG", "INFO", "WARN", "ERROR"]).annotate({
  identifier: "LogLevel",
  description: "Log level",
})

export const Info = Schema.Struct({
  $schema: Schema.optional(Schema.String).annotate({
    description: "JSON schema reference for configuration validation",
  }),
  shell: Schema.optional(Schema.String).annotate({ description: "Default shell to use for terminal and bash tool" }),
  logLevel: Schema.optional(LogLevelRef).annotate({ description: "Log level" }),
  server: Schema.optional(ConfigServerV1.Server).annotate({
    description: "Server configuration for opencode serve and web commands",
  }),
  command: Schema.optional(Schema.Record(Schema.String, ConfigCommandV1.Info)).annotate({
    description: "Command configuration, see https://opencode.ai/docs/commands",
  }),
  skills: Schema.optional(ConfigSkillsV1.Info).annotate({ description: "Additional skill folder paths" }),
  references: Schema.optional(ConfigReference.Info).annotate({
    description: "Named git or local directory references",
  }),
  reference: Schema.optional(ConfigReference.Info).annotate({
    description: "@deprecated Use 'references' field instead. Named git or local directory references",
  }),
  watcher: Schema.optional(Schema.Struct({ ignore: Schema.optional(Schema.mutable(Schema.Array(Schema.String))) })),
  snapshot: Schema.optional(Schema.Boolean).annotate({
    description:
      "Enable or disable snapshot tracking. When false, filesystem snapshots are not recorded and undoing or reverting will not undo/redo file changes. Defaults to true.",
  }),
  snapshot_oversize_bytes: Schema.optional(Schema.Union([PositiveInt, Schema.Literal(false)])).annotate({
    description:
      "Log a 'snapshot oversized' warning naming the largest files when one snapshot adds more than this many bytes of file content. The files are still recorded. Set to false to disable. Defaults to 52428800 (50 MiB).",
  }),
  plugin: Schema.optional(Schema.mutable(Schema.Array(ConfigPluginV1.Spec))),
  share: Schema.optional(Schema.Literals(["manual", "auto", "disabled"])).annotate({
    description:
      "Control sharing behavior:'manual' allows manual sharing via commands, 'auto' enables automatic sharing, 'disabled' disables all sharing",
  }),
  autoshare: Schema.optional(Schema.Boolean).annotate({
    description: "@deprecated Use 'share' field instead. Share newly created sessions automatically",
  }),
  autoupdate: Schema.optional(Schema.Union([Schema.Boolean, Schema.Literal("notify")])).annotate({
    description:
      "Check for new versions and show an update notice. Updates are never installed automatically; run /update or `opencode upgrade`. Set to false to disable update checks. true and 'notify' behave the same",
  }),
  disabled_providers: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description: "Disable providers that are loaded automatically",
  }),
  enabled_providers: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description: "When set, ONLY these providers will be enabled. All other providers will be ignored",
  }),
  model: Schema.optional(Schema.String).annotate({
    description: "Model to use in the format of provider/model, eg anthropic/claude-2",
  }),
  small_model: Schema.optional(Schema.String).annotate({
    description: "Small model to use for tasks like title generation in the format of provider/model",
  }),
  default_agent: Schema.optional(Schema.String).annotate({
    description:
      "Default agent to use when none is specified. Must be a primary agent. Falls back to 'build' if not set or if the specified agent is invalid.",
  }),
  subagent_depth: Schema.optional(NonNegativeInt).annotate({
    description: "Maximum subagent nesting depth. Defaults to 1, which prevents subagents from launching subagents.",
  }),
  username: Schema.optional(Schema.String).annotate({
    description: "Custom username to display in conversations instead of system username",
  }),
  mode: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({ build: Schema.optional(ConfigAgentV1.Info), plan: Schema.optional(ConfigAgentV1.Info) }),
      [Schema.Record(Schema.String, ConfigAgentV1.Info)],
    ),
  ).annotate({ description: "@deprecated Use `agent` field instead." }),
  agent: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({
        plan: Schema.optional(ConfigAgentV1.Info),
        build: Schema.optional(ConfigAgentV1.Info),
        general: Schema.optional(ConfigAgentV1.Info),
        explore: Schema.optional(ConfigAgentV1.Info),
        title: Schema.optional(ConfigAgentV1.Info),
        summary: Schema.optional(ConfigAgentV1.Info),
        compaction: Schema.optional(ConfigAgentV1.Info),
      }),
      [Schema.Record(Schema.String, ConfigAgentV1.Info)],
    ),
  ).annotate({ description: "Agent configuration, see https://opencode.ai/docs/agents" }),
  provider: Schema.optional(Schema.Record(Schema.String, ConfigProviderV1.Info)).annotate({
    description: "Custom provider configurations and model overrides",
  }),
  mcp: Schema.optional(
    Schema.Record(Schema.String, Schema.Union([ConfigMCPV1.Info, Schema.Struct({ enabled: Schema.Boolean })])),
  ).annotate({ description: "MCP (Model Context Protocol) server configurations" }),
  formatter: Schema.optional(ConfigFormatterV1.Info).annotate({
    description:
      "Enable or configure formatters. Omit or set to false to disable, true to enable built-ins, or an object to enable built-ins with overrides.",
  }),
  lsp: Schema.optional(ConfigLSPV1.Info).annotate({
    description:
      "Enable or configure LSP servers. Omit or set to false to disable, true to enable built-ins, or an object to enable built-ins with overrides.",
  }),
  instructions: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description: "Additional instruction files or patterns to include",
  }),
  layout: Schema.optional(ConfigLayoutV1.Layout).annotate({ description: "@deprecated Always uses stretch layout." }),
  permission: Schema.optional(ConfigPermissionV1.Info),
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  attachment: Schema.optional(ConfigAttachmentV1.Info).annotate({
    description: "Attachment processing configuration, including image size limits and resizing behavior",
  }),
  enterprise: Schema.optional(
    Schema.Struct({ url: Schema.optional(Schema.String).annotate({ description: "Enterprise URL" }) }),
  ),
  tool_output: Schema.optional(
    Schema.Struct({
      max_lines: Schema.optional(PositiveInt).annotate({
        description: "Maximum lines of tool output before it is truncated and saved to disk (default: 2000)",
      }),
      max_bytes: Schema.optional(PositiveInt).annotate({
        description: "Maximum bytes of tool output before it is truncated and saved to disk (default: 51200)",
      }),
    }),
  ).annotate({
    description:
      "Thresholds for truncating tool output. When output exceeds either limit, the full text is written to the truncation directory and a preview is returned.",
  }),
  tool_timeout: Schema.optional(
    Schema.Record(Schema.String, Schema.Union([PositiveInt, Schema.Literal(false)])),
  ).annotate({
    description:
      "Time limits in milliseconds for tool calls, or false for no limit. A call still running past its limit is aborted and ends with an error the model sees. 'default' applies to every tool (default: 1800000, 30 minutes); any other key is a tool ID (built-in, plugin or MCP, e.g. 'bash' or 'myserver_search') and replaces every other limit for that tool. read, write, edit, grep and glob default to 600000 (10 minutes), or 'default' when that is lower. question and task have no limit unless set here.",
  }),
  queued_prompts: Schema.optional(Schema.Literals(["next_step", "turn_end"])).annotate({
    description:
      "When a running turn reads a prompt sent while it runs. 'next_step' (default): before its next model request, right after the current tool calls finish. 'turn_end': only after the turn ends. Applies to every prompt and note stored while the turn runs, from the TUI, the API or a plugin.",
  }),
  queued_prompts_match: Schema.optional(Schema.Literals(["model", "profile"])).annotate({
    description:
      "Which prompts a running turn reads with queued_prompts 'next_step'; any other waits for the turn to end. 'model' (default): those on the turn's model, whatever their agent or variant, which the turn then goes on with. Sending one also brings in prompts on another model waiting before it, and they run on the turn's model. 'profile': only those on the same agent, model and variant.",
  }),
  bash_background: Schema.optional(
    Schema.Struct({
      timeout: Schema.optional(Schema.Union([PositiveInt, Schema.Literal(false)])).annotate({
        description:
          "Longest a bash command running in the background may run, in milliseconds counted from its start, or false for no limit; it is then stopped and reported as timed out (default: 1800000, 30 minutes).",
      }),
      on_timeout: Schema.optional(Schema.Literals(["background", "kill"])).annotate({
        description:
          "What a foreground bash command still running at its timeout does. 'background' (default): it keeps running in the background and the model is told when it exits. 'kill': it is stopped. A bare sleep is always stopped.",
      }),
      keep_on_restart: Schema.optional(Schema.Boolean).annotate({
        description:
          "Whether a background command keeps running when opencode ends and is picked up again by the next opencode that opens its session (default: false). Needs a `shell` that can follow a command it no longer runs, and plugins that do not report the command as lost.",
      }),
    }),
  ).annotate({
    description:
      "Bash commands that run in the background, started with run_in_background, or moved there at their timeout or by tool_background.",
  }),
  tool_background: Schema.optional(
    Schema.Struct({
      after_message: Schema.optional(Schema.Union([NonNegativeInt, Schema.Literal(false)])).annotate({
        description:
          "How long a call must have run before a waiting message moves it, in milliseconds, or false for never (default: 10000). A message that arrives sooner moves the call when it reaches that age, unless it has ended.",
      }),
      after: Schema.optional(Schema.Union([NonNegativeInt, Schema.Literal(false)])).annotate({
        description:
          "How long a call may hold up the turn when no message waits, in milliseconds, or false for as long as it takes (default: 60000).",
      }),
      timeout: Schema.optional(PositiveInt).annotate({
        description:
          "Longest a moved call without a time limit of its own may run, in milliseconds counted from its start (default: 7200000, 2 hours). It is then told to stop and reported with an unknown outcome.",
      }),
      on_message: Schema.optional(
        Schema.Struct({
          prompt: Schema.optional(Schema.Boolean).annotate({
            description: "A prompt from a person: typed, sent over the API, or delivered for them by Vibeterm (default: true).",
          }),
          wake_now: Schema.optional(Schema.Boolean).annotate({
            description:
              "A message from another session, a schedule, a subagent's result or a notice that starts a turn on an idle session, such as a Vibeterm delivery with wake=now (default: true).",
          }),
          wake_later: Schema.optional(Schema.Boolean).annotate({
            description: "A Vibeterm delivery with wake=later (default: false).",
          }),
          wake_never: Schema.optional(Schema.Boolean).annotate({
            description:
              "A message that never starts a turn: a Vibeterm delivery with wake=never, or any other noReply note (default: false).",
          }),
        }),
      ).annotate({
        description:
          "Which messages move running calls. Each early read costs one more model request. Nothing moves for a message the running turn would not read next (queued_prompts 'turn_end', a prompt queued_prompts_match keeps waiting, or a paused session), or for a notice about background work.",
      }),
      tools: Schema.optional(
        Schema.Record(
          Schema.String,
          Schema.Union([
            Schema.Literal(false),
            Schema.Struct({
              after_message: Schema.optional(Schema.Union([NonNegativeInt, Schema.Literal(false)])),
              after: Schema.optional(Schema.Union([NonNegativeInt, Schema.Literal(false)])),
            }),
          ]),
        ),
      ).annotate({
        description:
          "Times for single tools, by tool ID (built-in, plugin or MCP, e.g. 'bash' or 'myserver_search'). A time left out is the general one; false means calls of that tool never move by themselves; stopping the turn still lets one finish.",
      }),
    }),
  ).annotate({
    description:
      "Moves tool calls that take long to the background: the model reads that the call still runs and goes on, and shell.background.exited reports how it ended. Off unless set, because something has to deliver that event to the session; {} turns it on with the defaults. Calls that wait for a person, file edits and tools that declare it never move by themselves, nor do a subagent's calls.",
  }),
  compaction: Schema.optional(
    Schema.Struct({
      auto: Schema.optional(Schema.Boolean).annotate({
        description: "Enable automatic compaction when context is full (default: true)",
      }),
      prune: Schema.optional(Schema.Boolean).annotate({
        description: "Enable pruning of old tool outputs (default: false)",
      }),
      tail_turns: Schema.optional(NonNegativeInt).annotate({
        description:
          "Maximum number of recent user turns, including their following assistant/tool responses, to keep verbatim during compaction. By default retention is limited only by the preserved token budget.",
      }),
      preserve_recent_tokens: Schema.optional(NonNegativeInt).annotate({
        description: "Maximum number of tokens from recent turns to preserve verbatim after compaction",
      }),
      reserved: Schema.optional(NonNegativeInt).annotate({
        description: "Token buffer for compaction. Leaves enough window to avoid overflow during compaction.",
      }),
    }),
  ),
  experimental: Schema.optional(
    Schema.Struct({
      disable_paste_summary: Schema.optional(Schema.Boolean),
      batch_tool: Schema.optional(Schema.Boolean).annotate({ description: "Enable the batch tool" }),
      openTelemetry: Schema.optional(Schema.Boolean).annotate({
        description: "Enable OpenTelemetry spans for AI SDK calls (using the 'experimental_telemetry' flag)",
      }),
      primary_tools: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
        description: "Tools that should only be available to primary agents.",
      }),
      continue_loop_on_deny: Schema.optional(Schema.Boolean).annotate({
        description: "Continue the agent loop when a tool call is denied",
      }),
      mcp_timeout: Schema.optional(PositiveInt).annotate({
        description: "Timeout in milliseconds for model context protocol (MCP) requests",
      }),
      policies: Schema.optional(Schema.mutable(Schema.Array(ConfigExperimental.Policy))).annotate({
        description: "Policy statements applied to supported resources, such as provider access",
      }),
    }),
  ),
}).annotate({ identifier: "Config" })

export type Info = DeepMutable<Schema.Schema.Type<typeof Info>>
