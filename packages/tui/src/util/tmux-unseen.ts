import type { CliRenderer } from "@opentui/core"
import { askTmux, inTmux } from "./tmux"

const TMUX_ANSWER_MS = 5_000
const FOCUS_REPORTS = "1004"
const ASK_AGAIN_MS = 1_000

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

/**
 * Tells the renderer that nobody sees it, until a focus report comes. Any input or resize ends that too, and overtakes
 * an answer still on its way: a tab opened with the keyboard in its sidebar gets no focus report. But programs also type
 * into a tab nobody sees and change its size, so after the first such end tmux is asked once more.
 */
export async function reportUnseenTab(renderer: CliRenderer, env: NodeJS.ProcessEnv = process.env, retry = true) {
  const activity = renderer.activity
  if (!(await tmuxTabUnseen(env)) || renderer.isDestroyed) return
  renderer.assumeUnfocused(activity, () => {
    if (!retry) return
    setTimeout(() => {
      if (!renderer.isDestroyed && !renderer.focusReported) void reportUnseenTab(renderer, env, false)
    }, ASK_AGAIN_MS).unref()
  })
}
