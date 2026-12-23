import { resolve, type Info, type Resolved } from "../../src/config"
import { TuiKeybind } from "../../src/config/keybind"

type ResolvedInput = Omit<Info, "attention" | "keybinds" | "leader_timeout"> & {
  attention?: Partial<Resolved["attention"]>
  keybinds?: Partial<TuiKeybind.Keybinds>
  leader_timeout?: number
}

export function createTuiResolvedConfig(input: ResolvedInput = {}) {
  return resolve(
    // Set here, because the default comes from the environment and Vibeterm turns it on in its own shells.
    { ...input, transcript: { bound_offscreen_history: false, ...input.transcript } },
    { terminalSuspend: process.platform !== "win32" },
  )
}
