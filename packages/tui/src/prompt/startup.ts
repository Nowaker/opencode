/**
 * What became of `--prompt`, per start of the TUI: screens come and go. `offered`: it is in the home screen's prompt, and
 * nothing goes in again. `done`: it was sent, or is no longer the text to send. `sessionID`: the session this start opens,
 * which it is meant for.
 */
export type StartupPrompt = { offered: boolean; done: boolean; sessionID?: string }

const starts = new WeakMap<object, StartupPrompt>()

export function startupPrompt(args: object) {
  const existing = starts.get(args)
  if (existing) return existing
  const start: StartupPrompt = { offered: false, done: false }
  starts.set(args, start)
  return start
}
