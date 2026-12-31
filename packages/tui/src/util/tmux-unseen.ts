import type { CliRenderer } from "@opentui/core"
import { askTmux, inTmux } from "./tmux"

const TMUX_ANSWER_MS = 5_000
const FOCUS_REPORTS = "1004"

/**
 * Whether no terminal shows this tab. tmux reports focus only when it changes, so a tab opened behind others hears
 * nothing until somebody opens it, and would draw as if it were in view.
 *
 * True only when tmux will also report that opening: `focus-events` is on and, in the same answer, tmux has read the
 * renderer's request for focus reports. Anything else, such as a tmux before 3.8, which does not list the modes,
 * counts as in view.
 */
export async function tmuxTabUnseen(env: NodeJS.ProcessEnv = process.env) {
  if (!inTmux(env) || !env.TMUX_PANE) return false
  const answer = await askTmux(
    env,
    ["display-message", "-p", "-t", env.TMUX_PANE, "#{focus-events} #{window_active_clients} #{pane_private_modes}"],
    TMUX_ANSWER_MS,
  )
  const [focusEvents, terminals, modes = ""] = answer?.split(" ") ?? []
  return focusEvents === "1" && terminals === "0" && modes.split(",").includes(FOCUS_REPORTS)
}

/** Tells the renderer once that nobody sees it. A focus report that came first stands. */
export async function reportUnseenTab(renderer: CliRenderer) {
  if ((await tmuxTabUnseen()) && !renderer.isDestroyed) renderer.assumeUnfocused()
}
