export * as TuiConfig from "."

import { createBindingLookup } from "@opentui/keymap/extras"
import { Schema } from "effect"
import { createContext, type JSX, useContext } from "solid-js"
import { TuiKeybind } from "./keybind"
import { LeaderTimeoutDefault } from "./keybind-definitions"

export const AttentionSoundName = Schema.Literals([
  "default",
  "question",
  "permission",
  "error",
  "done",
  "subagent_done",
])
export type AttentionSoundName = Schema.Schema.Type<typeof AttentionSoundName>

export const PluginOptions = Schema.Record(Schema.String, Schema.Unknown)
export const PluginSpec = Schema.Union([Schema.String, Schema.mutable(Schema.Tuple([Schema.String, PluginOptions]))])

export { LeaderTimeoutDefault }
export const LeaderTimeout = Schema.Int.check(Schema.isGreaterThan(0)).annotate({
  description: "Leader key timeout in milliseconds",
})

export const ScrollSpeed = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0.001))
export const ScrollAcceleration = Schema.Struct({
  enabled: Schema.Boolean.annotate({ description: "Enable scroll acceleration" }),
}).annotate({ description: "Scroll acceleration settings" })
export const DiffStyle = Schema.Literals(["auto", "stacked"]).annotate({
  description: "Control diff rendering style: 'auto' adapts to terminal width, 'stacked' always shows single column",
})
export const VibetermColor = Schema.Union([
  Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/)),
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 })),
]).annotate({
  description: [
    "Left bar of the Vibeterm section a delivered message starts with: '#rrggbb', or an ANSI color number 0-255,",
    "which the terminal's own palette draws (default: 13, bright magenta, Vibeterm's brand color)",
  ].join(" "),
})

export const BusyIndicator = Schema.Literals(["scanner", "spinner"]).annotate({
  description: [
    "What the prompt footer and opencode run show while a turn runs: 'scanner' (default) slides a bar left and",
    "right, 'spinner' turns one cell like the other busy notices. Every spinner frame changes, so it still shows",
    "the turn is alive on a host too lagged to draw the scanner's frames",
  ].join(" "),
})
export const CopyMode = Schema.Literals(["shown", "expanded"]).annotate({
  description: [
    "What copying selected text takes from collapsed parts: 'shown' (default) copies exactly what the screen shows,",
    "hints such as 'Click to expand' included, 'expanded' copies as if everything were expanded, without the hints.",
    "A selection that starts or ends inside a collapsed part copies that part as shown. 'Switch copy mode' in the",
    "command palette changes it until the TUI exits",
  ].join(" "),
})
export type CopyMode = Schema.Schema.Type<typeof CopyMode>
export const ModelLabel = Schema.Literals(["name", "id"]).annotate({
  description:
    "How message footers, the prompt and the model lists label a model: 'name' (default) shows its display name, 'id' shows providerID/modelID, e.g. anthropic/claude-sonnet-4-5",
})
export const Syntax = Schema.Struct({
  bash: Schema.optional(Schema.Boolean).annotate({
    description: "Color the bash tool's command as shell code (default: true)",
  }),
  heredoc: Schema.optional(Schema.Boolean).annotate({
    description:
      "Color a heredoc in a bash command in the language of the command that reads it, such as python or psql (default: true)",
  }),
  files: Schema.optional(Schema.Boolean).annotate({
    description:
      "Detect the language of written, edited and patched files beyond their extension: SQL, Dockerfiles, ini-style config and systemd units, dotenv, ERB, HAML, and a #! line on files with none (default: true)",
  }),
  tool_input: Schema.optional(Schema.Boolean).annotate({
    description:
      "Show a plugin or MCP tool's input as a block with one key per line, nested objects and arrays included, when it is too long or nested for one line (default: false)",
  }),
  tool_output: Schema.optional(Schema.Record(Schema.String, Schema.String)).annotate({
    description:
      "Color plugin and MCP tool output by tool name or glob ('browser', 'github_*', '*'): a language id such as 'json', 'auto' to color output recognized as JSON, 'json-as-yaml' to draw output recognized as JSON as YAML rows like a tool's input block (one row per value while collapsed, see tool_output.collapse_yaml), or 'none'. An exact name wins over globs, the most specific glob over the rest. Unset leaves output plain (default)",
  }),
  file_output: Schema.optional(Schema.Boolean).annotate({
    description:
      "Color tool output that shows the contents of files in each file's language: bash reads and searches (cat, sed -n, head, tail, grep, rg, git show <ref>:<path>), JSON and diffs, the read and grep tools, GitHub code search snippets and docs with fenced code. A path or line number a line starts with is muted. Read and grep calls can be clicked to show what they found. Output whose language is unclear stays plain, and a tool set to 'none' in tool_output stays plain (default: false)",
  }),
  user_messages: Schema.optional(Schema.Boolean).annotate({
    description:
      "Color the markdown in your submitted messages: headings, numbered and bulleted lists, `inline code`, fenced code blocks in their language, emphasis, links, quotes and tables. The text is shown exactly as typed and wraps as it does plain (default: false)",
  }),
  yaml_text: Schema.optional(Schema.Boolean).annotate({
    description:
      "Color YAML in the text of prompts and answers like a tool input block: two or more lines of 'key: value' in a row, with the nested lines among them. Code blocks, lists, inline code and bold text keep their own colors, and copying gives the same as before. A text block with more than 200 such lines stays plain (default: false)",
  }),
  answer_colors: Schema.optional(Schema.Boolean).annotate({
    description:
      "Draw colors in answers, written as a link whose address is a color, such as '[failed](color:red)': red, green, yellow, blue, purple and gray in the theme's own shades, or '#rrggbb'. When off, or for a '#rrggbb' that could not be read on the theme's background, the word shows plain (default: false)",
  }),
  blocks: Schema.optional(
    Schema.Array(
      Schema.Struct({
        open: Schema.String.annotate({
          description:
            "The block's opening line, matched whole. '*' matches a run of non-space characters, e.g. '[vibeterm_*]'",
        }),
        close: Schema.String.annotate({
          description:
            "The block's closing line, matched whole. Each '*' stands for what the opening line's '*' matched, e.g. '[/vibeterm_*]'",
        }),
        format: Schema.String.annotate({
          description:
            "How the lines between are colored: 'yaml' colors 'key: value' lines like a tool input block, any other language id (json, sql, ...) by its grammar",
        }),
      }),
    ),
  ).annotate({
    description:
      "Blocks in your submitted messages drawn by a formatter instead of as markdown: a list of opening line, closing line and format. Plugins add more through api.blocks.register. Text is shown exactly as written",
  }),
}).annotate({ description: "Syntax highlighting in tool calls and user messages" })
export const Cursor = Schema.Struct({
  style: Schema.optional(Schema.Literals(["block", "underline", "line", "default"])).annotate({
    description: "Cursor shape. Use 'default' to preserve the terminal setting",
  }),
  blinking: Schema.optional(Schema.Boolean).annotate({
    description: "Whether the cursor blinks. Has no effect when style is 'default'",
  }),
}).annotate({ description: "Terminal cursor settings" })
export const TurnTiming = Schema.Struct({
  time: Schema.optional(Schema.Boolean).annotate({
    description:
      "Show when each assistant turn finished: the time of day if today, the date and time otherwise (default: false)",
  }),
  duration: Schema.optional(Schema.Boolean).annotate({
    description:
      "Show how long each assistant turn took; the final turn also keeps the total since the prompt (default: false)",
  }),
}).annotate({
  description:
    "Legacy per-turn timing in assistant message footers, used while footer.time and footer.duration are unset. Set here, it decides on every start and /turn-times and /turn-durations last until the TUI exits; unset, those toggles are remembered",
})

export const SidebarContext = Schema.Literals(["expanded", "compact"]).annotate({
  description:
    "Sidebar context display: 'expanded' shows one value per line, 'compact' fits them on one line sized to the sidebar width. Set here, it decides on every start and its toggle lasts until the TUI exits; unset, the toggle is remembered",
})
export const SidebarMcpSummary = Schema.Literals(["default", "collapsed", "never", "always"]).annotate({
  description:
    "MCP header summary: 'default' shows the active and error counts while collapsed, 'collapsed' shows a colored dot and count per status while collapsed, 'always' shows them in both states, 'never' shows nothing",
})
export const SidebarMcpList = Schema.Literals(["descriptive", "compact"]).annotate({
  description:
    "Sidebar MCP server rows: 'descriptive' shows the status dot, name and status text, 'compact' shows the status dot and name only",
})
export const SidebarTodoSummary = Schema.Literals(["never", "collapsed", "always"]).annotate({
  description:
    "When to show todo counts after the sidebar Todo heading: 'never' (default), 'collapsed' only while the list is collapsed, or 'always'",
})
export const SidebarTodoSummaryStyle = Schema.Literals(["progress", "icons"]).annotate({
  description: "Todo summary format: 'progress' is done+in_progress/total (10+1/12), 'icons' is ✓10 •1 ○1",
})
export const SidebarTodoCompleted = Schema.Literals(["hide", "collapsed", "show"]).annotate({
  description:
    "Sidebar Todo section once every item is completed: 'hide' (default) removes it, 'collapsed' keeps the heading with the list collapsed, 'show' keeps the list open",
})
export const Sidebar = Schema.Struct({
  context: Schema.optional(SidebarContext),
  pin_title: Schema.optional(Schema.Boolean).annotate({
    description:
      "Keep the session title at the top of the sidebar instead of scrolling it with the sidebar content. Set here, it decides on every start and /pin-title lasts until the TUI exits; unset, /pin-title is remembered",
  }),
  session_id: Schema.optional(Schema.Boolean).annotate({
    description:
      "Show the session ID below the session title in the sidebar (default: shown only in development builds). Set here, it decides on every start and /session-id lasts until the TUI exits; unset, /session-id is remembered",
  }),
  order: Schema.optional(Schema.Array(Schema.String)).annotate({
    description:
      "Sidebar sections in display order, by name (context, mcp, lsp, todo, files) or plugin id. Sections not listed follow in their default order. Set here, it decides on every start and a dragged order lasts until the TUI exits; unset, a dragged order is remembered",
  }),
  hidden: Schema.optional(Schema.Array(Schema.String)).annotate({
    description: "Sidebar sections to hide, by name (context, mcp, lsp, todo, files) or plugin id",
  }),
  float: Schema.optional(Schema.Boolean).annotate({
    description:
      "Beside a wide enough transcript, let a session sidebar whose content ends above the prompt lie over the transcript's top right corner instead of taking a column, so the transcript and the prompt have the whole width (default: false). A longer sidebar takes its column again",
  }),
  mcp_summary: Schema.optional(SidebarMcpSummary),
  mcp_list: Schema.optional(SidebarMcpList),
  mcp_access: Schema.optional(Schema.Boolean).annotate({
    description:
      "Grey the dot of an MCP server whose tools the session's agent and permissions deny, such as in a subagent started without MCP access, and read 'No access' in place of 'Connected' (default: false)",
  }),
  todo_summary: Schema.optional(SidebarTodoSummary),
  todo_summary_style: Schema.optional(SidebarTodoSummaryStyle),
  todo_completed: Schema.optional(SidebarTodoCompleted),
  todo_filter: Schema.optional(Schema.Boolean).annotate({
    description:
      "Show the buttons [ ] [•] [✓] at the right of the sidebar Todo heading, which show (green) or hide (red) the open, current and completed todos (default: false). What they hide is remembered",
  }),
  plugin_versions: Schema.optional(Schema.Array(Schema.String)).annotate({
    description:
      "Plugins whose checkout's version shows below OpenCode's at the bottom of the sidebar, written as they should read, such as 'OhMyOpenAgent' for a plugin configured from the directory oh-my-openagent (default: none). A plugin from npm, or one that is not configured, shows nothing",
  }),
}).annotate({ description: "Session sidebar settings" })
export type Sidebar = Schema.Schema.Type<typeof Sidebar>

export const UsageContextColor = Schema.Literals(["plain", "colored"]).annotate({
  description:
    "Context usage color: 'plain' keeps the muted text color, 'colored' colors tokens and percent used by context_thresholds",
})
export const UsageContextThresholdsDefault = [60, 70, 80, 90]
const Thresholds = Schema.Array(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)))
export const Usage = Schema.Struct({
  context_color: Schema.optional(UsageContextColor),
  context_thresholds: Schema.optional(Thresholds).annotate({
    description:
      "Percent-used thresholds for 'colored': above the first is the warning color, above the last the error color, blended between (default: [60, 70, 80, 90])",
  }),
  cost_thresholds: Schema.optional(Thresholds).annotate({
    description:
      "Dollar thresholds for the session cost: above the first is the warning color, above the last the error color, blended between (default: none)",
  }),
}).annotate({ description: "Context usage and cost coloring in the sidebar Context block and the prompt footer" })
export type Usage = Schema.Schema.Type<typeof Usage>

export const TimestampType = Schema.Literals(["user", "assistant", "text", "reasoning", "tool", "error", "compaction"])
export type TimestampType = Schema.Schema.Type<typeof TimestampType>
const timestampTypeNames = TimestampType.literals.join("|")
export const Timestamps = Schema.Union([
  Schema.String.check(
    Schema.isPattern(new RegExp(`^\\s*(all|none|(${timestampTypeNames})(\\s*,\\s*(${timestampTypeNames}))*)\\s*$`)),
  ),
  Schema.Array(TimestampType),
]).annotate({
  description: [
    "Which session transcript entries show a timestamp: 'all', 'none', a comma-separated list such as 'user,tool',",
    'or an array such as ["user", "tool"].',
    "Types: 'user' - when a prompt was sent;",
    "'assistant' - when an assistant turn finished, in its footer;",
    "'text' - when an assistant text block finished, below it;",
    "'reasoning' - when a thinking block finished, before its duration;",
    "'tool' - when a tool call finished and how long it ran;",
    "'error' - when an assistant turn failed, in its error box;",
    "'compaction' - when compaction started, in its divider.",
    "Times from today show the time of day; older ones show the date, then the time.",
    "Unset (the default): only 'user' and 'assistant' can show times, through /timestamps, /turn-times and",
    "turn_timing.time; turn_timing.time set decides turns on each start, and otherwise those toggles persist.",
    "Set: this list decides every type on each start, overriding turn_timing.time,",
    "and /timestamps and /turn-times last until the TUI exits.",
    "Legacy: footer.time takes the same list and wins when set; 'tool' here also shows tool call durations.",
  ].join(" "),
})

// Undefined when tui.json does not set `timestamps`, so callers can keep their unset behavior.
export function timestampTypes(value: Info["timestamps"]): ReadonlySet<TimestampType> | undefined {
  if (value === undefined) return
  if (typeof value !== "string") return new Set(value)
  const names = value.split(",").map((name) => name.trim())
  if (names.includes("all")) return new Set(TimestampType.literals)
  return new Set(TimestampType.literals.filter((type) => names.includes(type)))
}

// One value shape for every footer element. The type names are the `timestamps` vocabulary;
// 'important' adds the landmarks that ctrl+shift+up/down stops on.
const footerSelectorNames = [...TimestampType.literals, "important"].join("|")
export const FooterSelector = Schema.Literals([...TimestampType.literals, "important"])
export const FooterValue = Schema.Union([
  Schema.Boolean,
  Schema.String.check(
    Schema.isPattern(new RegExp(`^\\s*(all|none|(${footerSelectorNames})(\\s*,\\s*(${footerSelectorNames}))*)\\s*$`)),
  ),
  Schema.Array(FooterSelector),
])
export type FooterValue = Schema.Schema.Type<typeof FooterValue>

const footerValueHelp = [
  "true or 'all' - everywhere it applies; false or 'none' - nowhere;",
  "'important' - only on landmarks, the entries ctrl+shift+up/down stops on: prompts, each turn's final response,",
  "and question, todo and subagent tool calls;",
  "or a list of entry types, as a comma-separated string ('user,assistant') or an array, which may include 'important'.",
].join(" ")
const footerElement = (description: string) =>
  Schema.optional(FooterValue).annotate({ description: `${description} Value: ${footerValueHelp}` })

export const Footer = Schema.Struct({
  agent: footerElement(
    "The agent a message ran on, or was sent with until a turn reads it, named per agent_display.footer. Applies to: user, assistant, error (a prompt that was not sent), compaction. Default: assistant.",
  ),
  model: footerElement(
    "The model a message ran on, or was sent with until a turn reads it; model_label picks its name or id. A notice, which no model reads, shows none. Applies to: user, assistant, error (a failed turn, and a prompt that was not sent when set here), compaction. Default: assistant, error.",
  ),
  variant: footerElement(
    "The variant a message ran with, such as its reasoning effort ('high'), after the model; one without a variant shows nothing. Applies to: user, assistant, error (a prompt that was not sent), compaction. Default: none, or assistant with the legacy footer_variant: true.",
  ),
  machine: footerElement(
    "The Vibeterm machine that wrote the message, as it was named when it was written, drawn dim as '@mini' after the variant; a message that names no machine shows nothing. Shown to you only, never sent to the model. Applies to: user, assistant, compaction. Default: assistant.",
  ),
  time: footerElement(
    [
      "When an entry happened: the time of day if today, the date and time otherwise. A running tool call shows when it started.",
      "Applies to: user (prompt sent), assistant (turn finished, in its footer), text (text block finished, below it),",
      "reasoning (thinking block finished), tool (every tool call, plugin and MCP tools included, when it finished),",
      "error (turn failed, or prompt that was not sent, in its error box),",
      "compaction (compaction started, in its divider).",
      "Default: the legacy timestamps list when set; otherwise prompts and turns follow /timestamps and /turn-times",
      "(turn_timing.time for turns), a failed turn shows its time, and the other types are hidden.",
    ].join(" "),
  ),
  duration: footerElement(
    [
      "How long an entry took. Applies to: user (how long a prompt waited until a turn or step took it, from 10 seconds up),",
      "assistant (the turn's own message), reasoning (the thinking block),",
      "tool (every tool call: while it runs, a stopwatch in whole seconds; once finished, tenths of a second up to 11 minutes).",
      "Default: reasoning; turns follow /turn-durations (turn_timing.duration); tool calls when the legacy",
      "timestamps list includes 'tool'.",
    ].join(" "),
  ),
  total: footerElement(
    "Time from the prompt to the end of the turn. Applies to: assistant, and only on a turn's final message, so 'important' and 'assistant' select the same footers as 'all'. Default: all.",
  ),
  message_id: footerElement(
    "The message ID (msg_...), selectable for drag-to-copy, at the end of the footer. Applies to: user, assistant, tool, error (a prompt that was not sent), compaction. A tool call shows the ID of the message it belongs to only when that message's own footer does not show it, so each ID appears once. Default: none.",
  ),
}).annotate({
  description: [
    "Which details message footers show. Every element takes the same value.",
    "Prompts, answers, prompts on their way or not sent, resubmissions and compactions all take them.",
    "Assistant footers always show on a turn's last message; time, duration and message_id also show them on",
    "the turn's earlier messages they select.",
    "An element set here decides on every start, and its runtime toggle (/timestamps, /turn-times,",
    "/turn-durations) lasts until the TUI exits; unset, those toggles persist.",
    "Selecting a type an element does not apply to has no effect.",
  ].join(" "),
})
export type Footer = Schema.Schema.Type<typeof Footer>

export type FooterElement = keyof Footer
export type FooterSelection = { important: boolean; types: ReadonlySet<TimestampType> }

const noFooterTypes: ReadonlySet<TimestampType> = new Set()
const allFooterTypes: ReadonlySet<TimestampType> = new Set(TimestampType.literals)

export function footerSelection(value: FooterValue): FooterSelection {
  if (value === true) return { important: false, types: allFooterTypes }
  if (value === false) return { important: false, types: noFooterTypes }
  const names: readonly string[] = typeof value === "string" ? value.split(",").map((name) => name.trim()) : value
  if (names.includes("all")) return { important: false, types: allFooterTypes }
  return {
    important: names.includes("important"),
    types: new Set(TimestampType.literals.filter((type) => names.includes(type))),
  }
}

// Whether a selection shows on any entry of `type`, which is what a runtime toggle reports.
export function footerSelects(selection: FooterSelection, type: TimestampType) {
  return selection.important || selection.types.has(type)
}

// Whether a selection shows on one entry; `landmark` is only asked when 'important' decides.
export function footerShows(selection: FooterSelection, type: TimestampType, landmark: () => boolean) {
  if (selection.types.has(type)) return true
  return selection.important && landmark()
}

// A tool call belongs to its assistant message, so its footer repeats the message ID only when the
// message's own footer does not show it: each ID appears once.
export function toolFooterShowsMessageID(shows: (type: "tool" | "assistant") => boolean) {
  return shows("tool") && !shows("assistant")
}

// Whether the runtime toggle for an element on one entry type lasts only until exit because tui.json
// decides it: `footer`, the legacy `timestamps` list for time, or legacy `turn_timing` for turns.
export function footerConfigured(
  config: Pick<Info, "footer" | "timestamps" | "turn_timing">,
  element: FooterElement,
  type: TimestampType,
) {
  if (config.footer?.[element] !== undefined) return true
  if (element === "time" && config.timestamps !== undefined) return true
  if (type !== "assistant") return false
  if (element === "time") return config.turn_timing?.time !== undefined
  return element === "duration" && config.turn_timing?.duration !== undefined
}

// What each footer element selects before runtime overrides. `footer` wins; unset elements keep
// the behavior of the legacy keys (timestamps, turn_timing, footer_variant), which in turn win over
// the persisted /timestamps, /turn-times and /turn-durations toggles passed in `saved`.
export function footerSelections(
  config: Pick<Info, "footer" | "timestamps" | "turn_timing" | "footer_variant">,
  saved: { timestamps?: boolean; turnTime?: boolean; turnDuration?: boolean },
): Record<FooterElement, FooterSelection> {
  const legacy = timestampTypes(config.timestamps)
  const pick = (types: (TimestampType | false)[]) => ({
    important: false,
    types: new Set(TimestampType.literals.filter((type) => types.includes(type))),
  })
  const element = (key: FooterElement, fallback: FooterSelection) => {
    const value = config.footer?.[key]
    return value === undefined ? fallback : footerSelection(value)
  }
  return {
    agent: element("agent", pick(["assistant"])),
    model: element("model", pick(["assistant", "error"])),
    variant: element("variant", pick([config.footer_variant === true && "assistant"])),
    machine: element("machine", pick(["assistant"])),
    time: element(
      "time",
      legacy
        ? { important: false, types: legacy }
        : pick([
            saved.timestamps === true && "user",
            (config.turn_timing?.time ?? saved.turnTime) === true && "assistant",
            "error",
          ]),
    ),
    duration: element(
      "duration",
      pick([
        "reasoning",
        (config.turn_timing?.duration ?? saved.turnDuration) === true && "assistant",
        legacy?.has("tool") === true && "tool",
      ]),
    ),
    total: element("total", footerSelection(true)),
    message_id: element("message_id", footerSelection(false)),
  }
}

// Literal text is anything that is not a letter, or text in [brackets]. Letters outside the
// part's own tokens are rejected, so "HH:MM:SS" (month, not minute) fails instead of misprinting.
const formatLiteral = "\\[[^\\]]*\\]|[^A-Za-z\\[\\]]"
const formatPattern = (tokens: string) => new RegExp(`^(?:${tokens}|${formatLiteral})+$`)
export const DateTimeFormat = Schema.Struct({
  date: Schema.optional(Schema.String.check(Schema.isPattern(formatPattern("YYYY|YY|MM|M|DD|D")))).annotate({
    description:
      "Date pattern, shown before the time on entries from another day: YYYY year, YY two-digit year, MM month (01-12), M month (1-12), DD day (01-31), D day (1-31); other letters must be in [brackets]. Example: 'YYYY-MM-DD'. Unset: the locale's date, e.g. 10/7/2026",
  }),
  time: Schema.optional(Schema.String.check(Schema.isPattern(formatPattern("HH|H|hh|h|mm|m|ss|s|A|a")))).annotate({
    description:
      "Time pattern: HH hour 00-23, H 0-23, hh hour 01-12, h 1-12, mm minute (lowercase; MM is the month and is rejected here), m minute, ss second, s second, A AM/PM, a am/pm; other letters must be in [brackets]. Example: 'HH:mm:ss'. Unset: the locale's short time, e.g. 2:20 PM",
  }),
}).annotate({
  description:
    "How times and dates are written in message footers, entry timestamps, the compaction divider and the timeline and stash dialogs. Entries from today show only the time, and switch to the date and time at midnight",
})

export const ToolOutputGroup = Schema.Literals(["bash", "generic", "write", "edit", "apply_patch"])
export type ToolOutputGroup = Schema.Schema.Type<typeof ToolOutputGroup>
export const ToolOutputCollapseDefaults: Record<ToolOutputGroup, number | "never"> = {
  bash: 10,
  generic: 3,
  write: "never",
  edit: "never",
  apply_patch: "never",
}
const CollapseLimit = Schema.Union([Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), Schema.Literal("never")])
const HeadLines = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
export const ToolOutput = Schema.Struct({
  collapse: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({
        bash: Schema.optional(CollapseLimit).annotate({
          description:
            "Lines of a bash command's output shown before 'Click to expand': a number of lines, 0 to hide it until clicked, or 'never' to always show all of it (default: 10)",
        }),
        generic: Schema.optional(CollapseLimit).annotate({
          description:
            "Lines of output of plugin, MCP and other tools without their own view shown before 'Click to expand': a number of lines, 0 to hide it until clicked, or 'never' to always show all of it. Set, it also shows that output on every start; 'Show/Hide generic tool output' then lasts until the TUI exits (default: 3)",
        }),
        write: Schema.optional(CollapseLimit).annotate({
          description:
            "Rendered rows of a written file shown before 'Click to expand': a number of rows, 0 to hide it until clicked, or 'never' to always show all of it (default: never)",
        }),
        edit: Schema.optional(CollapseLimit).annotate({
          description:
            "Rendered rows of an edited file's diff shown before 'Click to expand': a number of rows, 0 to hide it until clicked, or 'never' to always show all of it (default: never)",
        }),
        apply_patch: Schema.optional(CollapseLimit).annotate({
          description:
            "Rendered rows of each patched file's diff shown before 'Click to expand': a number of rows, 0 to hide it until clicked, or 'never' to always show all of it (default: never)",
        }),
      }),
      [Schema.Record(Schema.String, CollapseLimit)],
    ),
  ).annotate({
    description: [
      "How many lines of a tool block's output show before 'Click to expand', per group or tool name.",
      "Groups: 'bash' (default 10), 'generic' - plugin, MCP and other tools without their own view (default 3),",
      "'write', 'edit', 'apply_patch' (default 'never').",
      "A tool name, such as 'vibeterm_prompt_session', overrides its group.",
      "A number of lines; 0 hides the output entirely until clicked, whatever tail and head say; 'never' always shows all of it.",
      "Setting 'generic' or a plugin or MCP tool's name also shows that output on every start, collapsed to",
      "its limit. The 'Show/Hide generic tool output' command always lasts until the TUI exits.",
      "Long lines count too: the preview is capped at that many lines' worth of characters.",
    ].join(" "),
  }),
  tail: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({
        bash: Schema.optional(Schema.Boolean).annotate({
          description:
            "Collapsed bash output shows its last lines under '(N earlier lines)' instead of its first (default: false)",
        }),
        generic: Schema.optional(Schema.Boolean).annotate({
          description:
            "Collapsed output of plugin, MCP and other tools without their own view shows its last lines under '(N earlier lines)' instead of its first (default: false)",
        }),
      }),
      [Schema.Record(Schema.String, Schema.Boolean)],
    ),
  ).annotate({
    description:
      "Which collapsed tool output shows its last lines, under '(N earlier lines)', instead of its first, per group ('bash', 'generic') or tool name; a tool name overrides its group (default: false)",
  }),
  head: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({
        bash: Schema.optional(HeadLines).annotate({
          description:
            "With tail on, the first lines of collapsed bash output kept above '(N more lines)'; the last lines fill the rest of the collapse limit (default: 0)",
        }),
        generic: Schema.optional(HeadLines).annotate({
          description:
            "With tail on, the first lines of collapsed output of plugin, MCP and other tools without their own view kept above '(N more lines)' (default: 0)",
        }),
      }),
      [Schema.Record(Schema.String, HeadLines)],
    ),
  ).annotate({
    description: [
      "With tail on, how many first lines of collapsed tool output stay above a '(N more lines)' marker, per group",
      "('bash', 'generic') or tool name; a tool name overrides its group. The last lines fill the rest of the",
      "collapse limit, so collapse 5 with head 2 shows 2 first lines, the marker and 2 last lines. At most the",
      "collapse limit minus 2, so a last line always shows. No effect with tail off (default: 0)",
    ].join(" "),
  }),
  collapse_yaml: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({
        generic: Schema.optional(CollapseLimit).annotate({
          description:
            "Rows of plugin, MCP and other tool output drawn as YAML (syntax.tool_output 'json-as-yaml') shown before 'Click to expand', one row per value cut with '…': a number of rows, 0 to hide it until clicked, or 'never' to always show all of it (default: the tool's tool_output.collapse)",
        }),
      }),
      [Schema.Record(Schema.String, CollapseLimit)],
    ),
  ).annotate({
    description: [
      "How many rows of tool output drawn as YAML (syntax.tool_output 'json-as-yaml') show before 'Click to expand',",
      "per group ('generic') or tool name; a tool name overrides its group. While collapsed every value takes one row,",
      "cut with '…' at its end; expanded, the whole output shows, a multi-line string on its own lines.",
      "Unset follows the tool's tool_output.collapse.",
    ].join(" "),
  }),
}).annotate({ description: "Tool output in the session transcript" })
export type ToolOutput = Schema.Schema.Type<typeof ToolOutput>

// Whether a tool's collapsed output shows its last lines rather than its first.
export function toolOutputTail(config: ToolOutput | undefined, tool: string, group: "bash" | "generic") {
  return config?.tail?.[tool] ?? config?.tail?.[group] ?? false
}

// First lines a tail preview keeps above its `(N more lines)` marker.
export function toolOutputHead(config: ToolOutput | undefined, tool: string, group: "bash" | "generic") {
  return config?.head?.[tool] ?? config?.head?.[group] ?? 0
}

export const ToolInput = Schema.Struct({
  collapse: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({
        bash: Schema.optional(CollapseLimit).annotate({
          description:
            "Rendered rows of a bash command shown before 'Click to expand': a number of rows, 0 to hide the command until clicked, or 'never' to always show all of it (default: never)",
        }),
        generic: Schema.optional(CollapseLimit).annotate({
          description:
            "Rows of a plugin or MCP tool's input block shown before 'Click to expand', one row per value cut with '…': a number of rows, 0 to hide the input until clicked, or 'never' to always show all of it. Set, the input always shows as a block (default: one row per value, whole when the output never collapses)",
        }),
      }),
      [Schema.Record(Schema.String, CollapseLimit)],
    ),
  ).annotate({
    description: [
      "How many rendered rows of a tool call's input show before 'Click to expand', per group or tool name.",
      "Groups: 'bash', the shell command (default 'never'); 'generic', a plugin or MCP tool's input block, one row",
      "per value cut with '…'. A tool name overrides its group. A bash command keeps its wrapping and colors and",
      "is cut after that many rows. One click expands the input and its output together, while tool_output.collapse",
      "still decides the output's lines.",
    ].join(" "),
  }),
}).annotate({ description: "Tool input in the session transcript" })
export type ToolInput = Schema.Schema.Type<typeof ToolInput>

// What `tool_input.collapse` says for a tool: its own name, else its group; undefined when unset.
export function toolInputSetting(config: ToolInput | undefined, tool: string, group: "bash" | "generic") {
  return config?.collapse?.[tool] ?? config?.collapse?.[group]
}

// Rendered rows of a tool's input shown while collapsed; undefined when it never collapses.
export function toolInputLimit(config: ToolInput | undefined, tool: string, group: "bash") {
  const value = toolInputSetting(config, tool, group) ?? "never"
  return value === "never" ? undefined : value
}

// Rows of a tool's output drawn as YAML shown while collapsed; undefined when it never collapses.
export function toolOutputYamlLimit(config: ToolOutput | undefined, tool: string) {
  const value = config?.collapse_yaml?.[tool] ?? config?.collapse_yaml?.generic
  if (value === undefined) return toolOutputLimit(config, tool, "generic")
  return value === "never" ? undefined : value
}

// Whether a plugin or MCP tool's output shows. `tool_output.collapse` naming the tool or 'generic'
// (or `tool_output.collapse_yaml` naming the tool)
// decides on every start, showing it collapsed to its limit, and the "Show/Hide generic tool output"
// command (`toggled`) then lasts until exit; otherwise a choice an older version remembered (`saved`).
export function genericToolOutputShown(input: {
  config: ToolOutput | undefined
  tool?: string
  saved: boolean
  toggled?: boolean
}) {
  if (input.toggled !== undefined) return input.toggled
  const collapse = input.config?.collapse
  if (collapse?.generic !== undefined) return true
  if (input.tool !== undefined && collapse?.[input.tool] !== undefined) return true
  if (input.tool !== undefined && input.config?.collapse_yaml?.[input.tool] !== undefined) return true
  return input.saved
}

// Lines of output a tool block shows while collapsed; undefined when it never collapses.
export function toolOutputLimit(config: ToolOutput | undefined, tool: string, group: ToolOutputGroup) {
  const value = config?.collapse?.[tool] ?? config?.collapse?.[group] ?? ToolOutputCollapseDefaults[group]
  return value === "never" ? undefined : value
}

const showKind = (description: string) =>
  Schema.optional(Schema.Boolean).annotate({ description: `${description} (default: true)` })
export const TranscriptShow = Schema.Struct({
  prompts: showKind("Legacy baseline for prompts before opening Chat visibility"),
  answers: showKind("Each turn's final response"),
  questions: showKind("Questions the agent asked"),
  errors: showKind("A failed turn's error box, and failed tool calls whatever their own kind says"),
  notices: showKind("Messages left for you that the model never sees, such as Vibeterm's user_message"),
  todos: showKind("Todo list updates"),
  subagents: showKind("Subagent tasks, and the hint to view them"),
  notes: showKind("Text the agent writes between tool calls before its final response"),
  file_actions: Schema.optional(
    Schema.Union([Schema.Boolean, Schema.Array(Schema.Literals(["edits", "reads", "searches"]))]),
  ).annotate({
    description: [
      "File reads, edits and searches: the read, edit, write, apply_patch, grep, glob and list tools, and bash",
      "commands that only read or search files (cat, head, tail, sed -n, grep, rg, git show <ref>:<path>).",
      "true shows them all, false compacts them, or a list of 'edits', 'reads' and 'searches' shows only those in full (default: true)",
    ].join(" "),
  }),
  tools: Schema.optional(Schema.Union([Schema.Boolean, Schema.Array(Schema.String)])).annotate({
    description: [
      "Every other tool call, plugin and MCP tools included: true shows them all, false compacts them, or a list of",
      "tool names such as ['bash', 'webfetch'] shows only those in full (default: true)",
    ].join(" "),
  }),
  thinking: showKind("Thinking blocks; false starts in Compact mode"),
  compaction: showKind("The divider where the session was compacted"),
  footers: showKind("The footer under each turn: agent, model and whatever `footer` selects"),
}).annotate({
  description: [
    "Legacy defaults for Chat visibility (ctrl+x f). A compact finished entry remains expandable.",
    "Live tool calls and thinking stay visible. Changes in the dialog last until the TUI exits unless",
    "explicitly saved through a supported Vibeterm settings bridge",
  ].join(" "),
})

export const TranscriptMaxMessagesDefault = 100
export const Transcript = Schema.Struct({
  show: Schema.optional(TranscriptShow),
  bound_offscreen_history: Schema.optional(Schema.Boolean).annotate({
    description: "Bound resident offscreen transcript history (default: false outside Vibeterm)",
  }),
  max_messages: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
    description:
      "Most recent messages kept loaded per session; older ones are hidden behind a divider that loads them back (default: 100)",
  }),
  keep_first_prompt: Schema.optional(Schema.Boolean).annotate({
    description: "Keep the session's first prompt at the top when older messages are hidden (default: true)",
  }),
  collapse_saved_context: Schema.optional(Schema.Boolean).annotate({
    description: [
      "Show the saved context Vibeterm adds to a compaction summary as one line that a click opens; false shows it open.",
      "Display only: the model reads it either way (default: true)",
    ].join(" "),
  }),
}).annotate({ description: "Session transcript loading" })

export const RevertFilesDefault = false
export const Revert = Schema.Struct({
  files: Schema.optional(Schema.Boolean).annotate({
    description:
      "Whether /undo, its keybind and the first Revert action in the message dialog also revert the file changes the reverted messages made (default: false). The other choice is always the second Revert action, /undo-messages or /undo-files",
  }),
}).annotate({ description: "Message revert settings" })

export const MessageActions = Schema.Struct({
  prompt_button: Schema.optional(Schema.Boolean).annotate({
    description:
      "Open a prompt's Message Actions from an [ actions ] button in its footer, as on tool calls and answers, instead of by clicking anywhere on the prompt (default: true)",
  }),
}).annotate({ description: "Message Actions menu settings" })

export function promptActionsButton(value: Info["message_actions"]) {
  return value?.prompt_button ?? true
}

export function revertFiles(value: Info["revert"]) {
  return value?.files ?? RevertFilesDefault
}

export const AttentionSounds = Schema.Record(AttentionSoundName, Schema.optionalKey(Schema.String))
export type AttentionSoundPaths = Schema.Schema.Type<typeof AttentionSounds>
export const Attention = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  notifications: Schema.optional(Schema.Boolean),
  sound: Schema.optional(Schema.Boolean),
  volume: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1))),
  sound_pack: Schema.optional(Schema.String),
  sounds: Schema.optional(AttentionSounds),
}).annotate({ description: "Attention notification and sound settings" })

export const PasteSummaryDefaults = {
  lines: 3,
  characters: 150,
  format: "[Pasted ~{lines} lines]",
  excerpt: 30,
}
export const PasteSummary = Schema.Struct({
  lines: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
    description: "A paste of at least this many lines is summarized (default: 3)",
  }),
  characters: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
    description: "A paste longer than this many characters is summarized (default: 150)",
  }),
  format: Schema.optional(Schema.String.check(Schema.isMinLength(1))).annotate({
    description: [
      "The placeholder a summarized paste shows (default: '[Pasted ~{lines} lines]').",
      "{lines} is its line count, {characters} its length, {bytes} its size in UTF-8 bytes,",
      "{excerpt} its start with line breaks and repeated spaces collapsed",
    ].join(" "),
  }),
  excerpt: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
    description: "Characters {excerpt} shows before it is cut with '…' (default: 30)",
  }),
}).annotate({ description: "When a paste is replaced by a placeholder, and what the placeholder says" })
export type PasteSummary = Schema.Schema.Type<typeof PasteSummary>

// A count of rows or columns, or a percentage from "1%" to "100%" of the room the prompt has.
const PromptSize = Schema.Union([
  Schema.Int.check(Schema.isGreaterThan(0)),
  Schema.String.check(Schema.isPattern(/^(100|[1-9][0-9]?)%$/)),
])
export const Prompt = Schema.Struct({
  min_height: Schema.optional(PromptSize).annotate({
    description: [
      "Rows the prompt's text area starts at, before it grows with its text (default: 1).",
      "A percentage such as '30%' is of the rows the prompt can have on screen after everything else's",
    ].join(" "),
  }),
  max_height: Schema.optional(PromptSize).annotate({
    description: [
      "Rows the prompt's text area grows to before it scrolls (default: a third of the terminal height, at least 6).",
      "A percentage such as '80%' is of the rows the prompt can have on screen after everything else's.",
      "The prompt never grows past the screen. A session keeps four rows of the chat where there is room, and always one row to type in",
    ].join(" "),
  }),
  max_width: Schema.optional(Schema.Union([PromptSize, Schema.Literal("auto")])).annotate({
    description: [
      "Home prompt max width: columns for a fixed cap (default: 75), a percentage such as '80%' of the",
      "home screen's width, or 'auto' to scale with terminal width",
    ].join(" "),
  }),
  paste_summary: Schema.optional(PasteSummary),
  paste_mode: Schema.optional(Schema.Literals(["direct", "dialog"])).annotate({
    description: [
      "What pasting text into the prompt does: 'direct' (default) puts it in, as a placeholder once it is",
      "long (paste_summary); 'dialog' opens the paste dialog first, to clean it up, wrap or quote it and",
      "choose between its text and a placeholder, with the choices remembered for the next paste",
    ].join(" "),
  }),
  history_scope: Schema.optional(Schema.Literals(["global", "session"])).annotate({
    description: [
      "Which prompts up and down recall in a session: 'global' (default) walks the prompts submitted anywhere,",
      "'session' only the ones submitted in that session. The home screen always walks every session's",
    ].join(" "),
  }),
  undo_depth: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
    description:
      "How many steps of prompt edits input_undo can take back (default: 500). Typing is grouped by word, and a paste, a line delete or a submit is one step",
  }),
  lists: Schema.optional(Schema.Boolean).annotate({
    description: [
      "Markdown list editing in the prompt (default: true): a newline continues a numbered or bulleted list,",
      "backspace right after a marker the prompt added removes the whole marker, tab nests an empty list item,",
      "shift+tab unindents an indented line, and tab or shift+tab indent or unindent the selected lines.",
      "Elsewhere tab and shift+tab keep cycling agents. false leaves them to agent cycling everywhere and a",
      "newline plain, except that a code fence still closes",
    ].join(" "),
  }),
  indent_width: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0)).check(Schema.isLessThanOrEqualTo(16))).annotate({
    description: "Spaces one tab or shift+tab indents or unindents by in the prompt (default: 2)",
  }),
  default_priority: Schema.optional(Schema.Literals(["P0", "P1", "P2", "P3"])).annotate({
    description: [
      "The priority a prompt starts with in the prompt's advanced options (default: 'P1').",
      "Vibeterm sets it from its prompts.defaultPriority setting",
    ].join(" "),
  }),
  options_summary: Schema.optional(Schema.Literals(["always", "changed", "never"])).annotate({
    description: [
      "When the prompt's agent and model line ends with Advanced and the options changed from their defaults, which",
      "a click or prompt_options (ctrl+o) opens: 'changed' (default) only while an option differs from its default,",
      "'always' also when none does, 'never' not at all; prompt_options opens the options either way.",
    ].join(" "),
  }),
  runtime: Schema.optional(Schema.Boolean).annotate({
    description: [
      "Show how long the session has worked, such as '1m 28s total', before its context and cost below the prompt",
      "(default: false). It counts every turn from its prompt to its last step, ticks while a turn runs,",
      "and leaves out the time the session sat idle between turns",
    ].join(" "),
  }),
  state_badge: Schema.optional(Schema.Boolean).annotate({
    description: [
      "Below the prompt of an idle session, show a FINISHED badge when its last turn completed or IDLE when it",
      "was interrupted, failed or never ran, in place of the project path, which the sidebar also shows (default: false)",
    ].join(" "),
  }),
}).annotate({ description: "Prompt settings" })

export const Subagent = Schema.Struct({
  prompt: Schema.optional(Schema.Boolean).annotate({
    description: [
      "Give a subagent's screen the session prompt, to send it prompts, switch its agent or model and interrupt it,",
      "in place of its header row: its context, cost and parent/previous/next shortcuts then show below the prompt,",
      "and 'Subagent 1 of 3' before its agent (default: false)",
    ].join(" "),
  }),
  sidebar: Schema.optional(Schema.Boolean).annotate({
    description: "Show the session sidebar on a subagent's screen as on its parent's (default: false)",
  }),
  order: Schema.optional(Schema.Literals(["created", "activity"])).annotate({
    description: [
      "The order the subagent previous/next keys walk a parent's subagents in: 'created' (default), oldest to newest;",
      "'activity' the running ones first, oldest to newest, then the finished ones by last activity, most recent",
      "first. Under 'activity' the first-subagent key opens the newest running one",
    ].join(" "),
  }),
}).annotate({ description: "Subagent screen settings" })

export const Input = Schema.Struct({
  line_discard: Schema.optional(Schema.Literals(["bash", "zsh"])).annotate({
    description: [
      "What input_delete_to_line_start (ctrl+u) deletes in the prompt and every other text field:",
      "'bash' (default) from the cursor back to the start of its line, 'zsh' that whole line wherever",
      "the cursor is. In a multi-line prompt only the cursor's line, not the whole prompt",
    ].join(" "),
  }),
}).annotate({ description: "Text field editing settings" })

export const Home = Schema.Struct({
  logo: Schema.optional(Schema.Boolean).annotate({
    description: "Show the OpenCode logo above the home screen prompt (default: true)",
  }),
  tips: Schema.optional(Schema.Boolean).annotate({
    description:
      "Show a tip on the home screen (default: true). Set here, it decides on every start and the 'Show tips' / 'Hide tips' command lasts until the TUI exits; unset, that command is remembered",
  }),
  prompt_position: Schema.optional(Schema.Literals(["middle", "top", "bottom"])).annotate({
    description: [
      "Where the home screen prompt sits: 'middle' (default) centers it, 'top' puts it at the top so it grows",
      "down, 'bottom' on the footer so it grows up, with the tip above the logo. The logo stays directly above the prompt",
    ].join(" "),
  }),
  prompt_min_height: Schema.optional(PromptSize).annotate({
    description:
      "Rows the home screen prompt starts at, or a percentage of the rows it can have (default: prompt.min_height)",
  }),
  prompt_max_height: Schema.optional(PromptSize).annotate({
    description:
      "Rows the home screen prompt grows to before it scrolls, or a percentage of the rows it can have (default: prompt.max_height)",
  }),
  session_title: Schema.optional(Schema.Boolean).annotate({
    description:
      "Show an optional title field for the new session above the home screen prompt (default: false). A session with a title there keeps it; left empty, the title is generated after the first prompt. The field also names the model that writes the title and can have it written before you send",
  }),
}).annotate({ description: "Home screen settings" })
export type Home = Schema.Schema.Type<typeof Home>

export const Startup = Schema.Struct({
  progress: Schema.optional(Schema.Boolean).annotate({
    description: "Show active startup work in the loading indicators (default: false)",
  }),
  instant_prompt: Schema.optional(Schema.Boolean).annotate({
    description:
      "Paint the home screen with an editable prompt the moment opencode starts, before the TUI has loaded (default: true)",
  }),
  early_input: Schema.optional(Schema.Boolean).annotate({
    description:
      "Capture keys typed while opencode starts and put them in the prompt once it appears; Enter is dropped (default: true)",
  }),
}).annotate({ description: "Startup settings" })

export const PathDisplay = Schema.Struct({
  roots: Schema.optional(Schema.Array(Schema.String)).annotate({
    description:
      "Directories that hold your projects, such as '~/projects'. The prompt, the sidebar and the home screen show a directory inside one by its path below it, such as 'group/app' for ~/projects/group/app; the deepest one wins. Any other directory shows in full, with your home directory as ~ (default: none)",
  }),
  open_branch: Schema.optional(Schema.Boolean).annotate({
    description:
      "A click on the branch after the directory in the sidebar and on the home screen opens it on GitLab, GitHub or wherever its remote is, instead of copying the directory (default: false)",
  }),
}).annotate({ description: "How directories show in the prompt, the sidebar and the home screen" })

const AgentDisplayName = (where: string, fallback: string) =>
  Schema.optional(Schema.Literals(["full", "shortened", "none"])).annotate({
    description: [
      `How ${where} names the agent: 'full' its whole name, 'shortened' the part before the first ' - '`,
      "('Sisyphus - ultraworker' shows as 'Sisyphus'; a name without ' - ' is unchanged; when another agent",
      `would shorten to the same text, both keep their full names), 'none' no name (default: ${fallback})`,
    ].join(" "),
  })
export const AgentDisplay = Schema.Struct({
  prompt: Schema.optional(
    Schema.Struct({
      name: AgentDisplayName("the prompt's agent, model and variant row", "'full'"),
      square: Schema.optional(Schema.Boolean).annotate({
        description: "Draw a square in the agent's colour before its name (default: false)",
      }),
    }),
  ).annotate({
    description: [
      "The agent in the prompt's row under the text, on the instant startup screen too. A click on its name or",
      "square opens the agent list; with neither shown, the agent_list key and tab/shift+tab still reach it",
    ].join(" "),
  }),
  footer: Schema.optional(
    Schema.Struct({
      name: AgentDisplayName("a message footer", "'full'"),
      square: Schema.optional(Schema.Boolean).annotate({
        description: "Start the footer with its '▣' in the agent's colour; outside assistant footers, where footer.agent selects the entry (default: true)",
      }),
    }),
  ).annotate({ description: "The agent in message footers; footer.agent still decides which footers name it" }),
  notices: Schema.optional(
    Schema.Struct({
      name: AgentDisplayName(
        "a notice or tool card ('Explore Task — ...', the subagent footer, the next-turn override, the auto-switch route, the after-compaction label)",
        "'full'",
      ),
    }),
  ).annotate({
    description:
      "The agent named inside notices and subagent task cards. With 'none' they say 'Subagent Task', 'Subagent' or 'Agent changed' instead",
  }),
}).annotate({
  description: [
    "How agent names show where the TUI draws them. Presentation only: the agent pickers, @agent mentions,",
    "profiles and the agent a prompt runs on keep exact names. Unset parts keep the default look",
  ].join(" "),
})

export const BackgroundActivity = Schema.Struct({
  show: Schema.optional(Schema.Boolean).annotate({
    description:
      "List what runs in the session's background between the chat and the prompt: background commands, subagents and monitors, one line each. Takes no space while nothing runs (default: true)",
  }),
  max_rows: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
    description: "Lines shown before the rest is counted as '+N more' (default: 4)",
  }),
}).annotate({ description: "What runs in the background of a session, listed above the prompt" })

export const Info = Schema.Struct({
  $schema: Schema.optional(Schema.String),
  theme: Schema.optional(Schema.String),
  keybinds: Schema.optional(TuiKeybind.KeybindOverrides),
  plugin: Schema.optional(Schema.Array(PluginSpec)),
  plugin_enabled: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  leader_timeout: Schema.optional(LeaderTimeout),
  attention: Schema.optional(Attention),
  prompt: Schema.optional(Prompt),
  subagent: Schema.optional(Subagent),
  input: Schema.optional(Input),
  home: Schema.optional(Home),
  startup: Schema.optional(Startup),
  scroll_speed: Schema.optional(ScrollSpeed).annotate({ description: "TUI scroll speed" }),
  scroll_acceleration: Schema.optional(ScrollAcceleration),
  diff_style: Schema.optional(DiffStyle),
  busy_indicator: Schema.optional(BusyIndicator),
  vibeterm_color: Schema.optional(VibetermColor),
  copy_mode: Schema.optional(CopyMode),
  keep_scroll_on_submit: Schema.optional(Schema.Boolean).annotate({
    description:
      "Keep the session scroll position when a prompt is submitted instead of jumping to the bottom (default: false). Set here, it decides on every start and /keep-scroll lasts until the TUI exits; unset, /keep-scroll is remembered",
  }),
  turn_timing: Schema.optional(TurnTiming),
  model_label: Schema.optional(ModelLabel),
  timestamps: Schema.optional(Timestamps),
  footer_variant: Schema.optional(Schema.Boolean).annotate({
    description:
      "Legacy alias of footer.variant: true shows the variant a turn ran with, such as its reasoning effort ('high'), after the model in assistant message footers (default: false). footer.variant wins when set",
  }),
  footer: Schema.optional(Footer),
  agent_display: Schema.optional(AgentDisplay),
  path_display: Schema.optional(PathDisplay),
  datetime_format: Schema.optional(DateTimeFormat),
  tool_output: Schema.optional(ToolOutput),
  tool_input: Schema.optional(ToolInput),
  syntax: Schema.optional(Syntax),
  cursor: Schema.optional(Cursor),
  sidebar: Schema.optional(Sidebar),
  usage: Schema.optional(Usage),
  transcript: Schema.optional(Transcript),
  background_activity: Schema.optional(BackgroundActivity),
  revert: Schema.optional(Revert),
  message_actions: Schema.optional(MessageActions),
  mouse: Schema.optional(Schema.Boolean).annotate({ description: "Enable or disable mouse capture (default: true)" }),
})
export type Info = Schema.Schema.Type<typeof Info>

export type Resolved = Omit<Info, "attention" | "keybinds" | "leader_timeout" | "mouse" | "cursor" | "transcript"> & {
  transcript: Schema.Schema.Type<typeof Transcript> & { bound_offscreen_history: boolean }
  attention: {
    enabled: boolean
    notifications: boolean
    sound: boolean
    volume: number
    sound_pack: string
    sounds: AttentionSoundPaths
  }
  keybinds: TuiKeybind.BindingLookupView
  leader_timeout: number
  mouse: boolean
  cursor?: {
    style: "block" | "underline" | "line" | "default"
    blinking: boolean
  }
}

export const ResolveOptions = Schema.Struct({
  terminalSuspend: Schema.Boolean,
})
export type ResolveOptions = Schema.Schema.Type<typeof ResolveOptions>

export function resolve(input: Info, options: ResolveOptions): Resolved {
  const keybinds: TuiKeybind.KeybindOverrides = { ...input.keybinds }
  if (!options.terminalSuspend) {
    keybinds.terminal_suspend = "none"
    if (keybinds.input_undo === undefined) {
      const inputUndo = TuiKeybind.defaultValue("input_undo")
      keybinds.input_undo = ["ctrl+z", ...(typeof inputUndo === "string" ? inputUndo.split(",") : [])]
        .filter((value, index, values) => values.indexOf(value) === index)
        .join(",")
    }
  }

  return {
    ...input,
    transcript: {
      ...input.transcript,
      bound_offscreen_history:
        input.transcript?.bound_offscreen_history ?? (process.env.VIBETERM_BOUND_OFFSCREEN_HISTORY === "1"),
    },
    attention: {
      enabled: input.attention?.enabled ?? false,
      notifications: input.attention?.notifications ?? true,
      sound: input.attention?.sound ?? true,
      volume: input.attention?.volume ?? 0.4,
      sound_pack: input.attention?.sound_pack ?? "opencode.default",
      sounds: input.attention?.sounds ?? {},
    },
    keybinds: createBindingLookup(TuiKeybind.toBindingConfig(TuiKeybind.parse(keybinds)), {
      commandMap: TuiKeybind.CommandMap,
      bindingDefaults: TuiKeybind.bindingDefaults(),
    }),
    leader_timeout: input.leader_timeout ?? LeaderTimeoutDefault,
    mouse: input.mouse ?? true,
    cursor: input.cursor
      ? {
          style: input.cursor.style ?? "block",
          blinking: input.cursor.blinking ?? true,
        }
      : undefined,
  }
}

const ConfigContext = createContext<Resolved>()

export function TuiConfigProvider(props: { config: Resolved; children: JSX.Element }) {
  return <ConfigContext.Provider value={props.config}>{props.children}</ConfigContext.Provider>
}

export function useTuiConfig() {
  const value = useContext(ConfigContext)
  if (!value) throw new Error("TuiConfigProvider is missing")
  return value
}
