import { createCliRenderer, type CliRendererConfig } from "@opentui/core"
import { askTmux, inTmux } from "./tmux"

// OpenTUI 0.4.5 counts a narrow symbol with an emoji selector, such as ⚠️ (U+26A0 U+FE0F), as one column in every tmux.
// tmux draws two while its option variation-selector-always-wide is on, the default, so the cell written next erases
// the symbol. OpenTUI has a switch that counts two; it has to be set before the renderer starts, because texts keep the
// width method they were made with. OpenTUI 0.8.3 picks the method by tmux version: remove this file with that upgrade.
const FORCE_WIDE = "OPENTUI_FORCE_UNICODE"
const TMUX_ANSWER_MS = 200

// As soon as one key is forwarded, OpenTUI's native part reads the forwarded ones alone. Over SSH these are the keys
// patches/@opentui%2Fcore forwards there; elsewhere all that it would read from the environment.
const SSH_KEYS = ["TMUX", "ZELLIJ", "ZELLIJ_SESSION_NAME", "ZELLIJ_PANE_ID", "STY", "TERM"]
const LOCAL_KEYS = [
  ...SSH_KEYS,
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
  "TERM_FEATURES",
  "COLORTERM",
  "ALACRITTY_SOCKET",
  "ALACRITTY_LOG",
  "TERMUX_VERSION",
  "VHS_RECORD",
  "WT_SESSION",
  "WSL_DISTRO_NAME",
  "WSL_INTEROP",
  "OPENTUI_GRAPHICS",
  "OPENTUI_FORCE_EXPLICIT_WIDTH",
  "OPENTUI_NOTIFICATION_PROTOCOL",
  "OPENTUI_NOTIFICATIONS",
]

/** The environment keys to forward with the switch, or undefined when OpenTUI's own choice stands. */
export async function tmuxWidthKeys(env: NodeJS.ProcessEnv = process.env, answerMs = TMUX_ANSWER_MS) {
  if (!inTmux(env)) return
  if ([FORCE_WIDE, "OPENTUI_FORCE_WCWIDTH", "OPENTUI_FORCE_NOZWJ"].some((key) => env[key] !== undefined)) return
  if ((await askTmux(env, ["show-options", "-sv", "variation-selector-always-wide"], answerMs)) !== "on") return
  const ssh = ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "MOSH_CONNECTION"].some((key) => env[key] !== undefined)
  return [...(ssh ? SSH_KEYS : LOCAL_KEYS), FORCE_WIDE]
}

export async function createTuiRenderer(keys: string[] | undefined, config: CliRendererConfig) {
  if (!keys) return createCliRenderer(config)
  process.env[FORCE_WIDE] = "1"
  try {
    // Not awaited: the renderer reads the keys before this call returns, and no child process may inherit the switch.
    return createCliRenderer({ ...config, forwardEnvKeys: keys })
  } finally {
    delete process.env[FORCE_WIDE]
  }
}
