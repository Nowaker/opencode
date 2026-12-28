export * as InstantConfig from "./config"

import fs from "fs"
import path from "path"
import { parse } from "jsonc-parser"
import { GlobalPath } from "@opencode-ai/core/global-path"
import type { TuiLayout } from "../layout"
import type { LineDiscard } from "../util/line-discard"

// The handful of tui.json settings the instant startup prompt needs, read with
// plain file I/O from the global config, OPENCODE_TUI_CONFIG and
// OPENCODE_CONFIG_DIR. Project-level tui.json files apply once the full TUI
// has loaded, so a project that changes prompt width shows the change then.

export type Settings = {
  instantPrompt: boolean
  earlyInput: boolean
  startupProgress?: boolean
  promptMaxWidth?: TuiLayout.Size | "auto"
  promptMaxHeight?: TuiLayout.Size
  promptMinHeight?: TuiLayout.Size
  homePromptMinHeight?: TuiLayout.Size
  homePromptMaxHeight?: TuiLayout.Size
  homeLogo?: boolean
  homeTips?: boolean
  homePromptPosition?: TuiLayout.PromptPosition
  sidebarSessionId?: boolean
  // path_display.roots: directories shown by their path below one of these.
  pathRoots?: string[]
  // sidebar.plugin_versions: the names of the plugins below OpenCode's version.
  sidebarPluginVersions?: string[]
  keybinds: Record<string, unknown>
  // prompt.options_summary: whether the prompt shows its advanced options summary; unset is "changed".
  optionsSummary?: "always" | "changed" | "never"
  lineDiscard?: LineDiscard
  mouse: boolean
  // agent_display.prompt: how the prompt row draws the agent; unset fields keep the full name and no square.
  agentPrompt?: { name: "full" | "shortened" | "none"; square: boolean }
  cursor?: { style: "block" | "underline" | "line" | "default"; blinking: boolean }
}

type Raw = Record<string, unknown>

const isRecord = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value)

const isPercent = (value: unknown): value is string => typeof value === "string" && /^(100|[1-9][0-9]?)%$/.test(value)

function load(file: string): Raw {
  const text = (() => {
    try {
      return fs.readFileSync(file, "utf8")
    } catch {
      return undefined
    }
  })()
  if (!text) return {}
  const data: unknown = parse(text, [], { allowTrailingComma: true })
  if (!isRecord(data)) return {}
  return isRecord(data.tui) ? { ...data, ...data.tui } : data
}

function merge(base: Raw, next: Raw): Raw {
  return Object.fromEntries(
    [...new Set([...Object.keys(base), ...Object.keys(next)])].map((key) => {
      const a = base[key]
      const b = next[key]
      if (isRecord(a) && isRecord(b)) return [key, { ...a, ...b }]
      return [key, b === undefined ? a : b]
    }),
  )
}

const inDirectory = (dir: string) => [path.join(dir, "tui.json"), path.join(dir, "tui.jsonc")]

export function files(env: NodeJS.ProcessEnv = process.env) {
  return [
    ...inDirectory(GlobalPath.paths.config),
    ...(env.OPENCODE_TUI_CONFIG ? [env.OPENCODE_TUI_CONFIG] : []),
    ...(env.OPENCODE_CONFIG_DIR ? inDirectory(env.OPENCODE_CONFIG_DIR) : []),
  ]
}

export function read(env: NodeJS.ProcessEnv = process.env): Settings {
  const raw = files(env).map(load).reduce(merge, {})
  const startup = isRecord(raw.startup) ? raw.startup : {}
  const progress = env.OPENCODE_STARTUP_PROGRESS
  const prompt = isRecord(raw.prompt) ? raw.prompt : {}
  const home = isRecord(raw.home) ? raw.home : {}
  const cursor = isRecord(raw.cursor) ? raw.cursor : undefined
  const agentPrompt = isRecord(raw.agent_display) && isRecord(raw.agent_display.prompt) ? raw.agent_display.prompt : {}
  const disableMouse = env.OPENCODE_DISABLE_MOUSE?.toLowerCase()
  const size = (value: unknown): TuiLayout.Size | undefined => {
    if (isPercent(value)) return value
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined
  }
  return {
    instantPrompt: startup.instant_prompt !== false,
    earlyInput: startup.early_input !== false,
    startupProgress: progress === "1" || (progress !== "0" && startup.progress === true),
    promptMaxWidth: prompt.max_width === "auto" ? "auto" : size(prompt.max_width),
    promptMaxHeight: size(prompt.max_height),
    promptMinHeight: size(prompt.min_height),
    homePromptMinHeight: size(home.prompt_min_height),
    homePromptMaxHeight: size(home.prompt_max_height),
    homeLogo: home.logo !== false,
    homeTips: typeof home.tips === "boolean" ? home.tips : undefined,
    homePromptPosition:
      home.prompt_position === "top" || home.prompt_position === "bottom" ? home.prompt_position : "middle",
    sidebarSessionId:
      isRecord(raw.sidebar) && typeof raw.sidebar.session_id === "boolean" ? raw.sidebar.session_id : undefined,
    pathRoots:
      isRecord(raw.path_display) && Array.isArray(raw.path_display.roots)
        ? raw.path_display.roots.filter((root): root is string => typeof root === "string")
        : undefined,
    sidebarPluginVersions:
      isRecord(raw.sidebar) && Array.isArray(raw.sidebar.plugin_versions)
        ? raw.sidebar.plugin_versions.filter((name): name is string => typeof name === "string")
        : undefined,
    keybinds: isRecord(raw.keybinds) ? raw.keybinds : {},
    optionsSummary:
      prompt.options_summary === "always" || prompt.options_summary === "never" ? prompt.options_summary : undefined,
    lineDiscard: isRecord(raw.input) && raw.input.line_discard === "zsh" ? "zsh" : undefined,
    mouse: raw.mouse !== false && disableMouse !== "1" && disableMouse !== "true",
    agentPrompt: {
      name: agentPrompt.name === "shortened" || agentPrompt.name === "none" ? agentPrompt.name : "full",
      square: agentPrompt.square === true,
    },
    cursor: cursor
      ? {
          style:
            cursor.style === "underline" || cursor.style === "line" || cursor.style === "default"
              ? cursor.style
              : "block",
          blinking: cursor.blinking !== false,
        }
      : undefined,
  }
}
