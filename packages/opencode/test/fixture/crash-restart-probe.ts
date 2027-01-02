import type { TuiPluginModule } from "@opencode-ai/plugin/tui"
import { appendFileSync } from "node:fs"

let starts = 0

/** Says what its API shows, one JSON line per change, and crashes the screens it was first started on once the prompt says so. */
export default {
  id: "crash-restart-probe",
  async tui(api) {
    const start = ++starts
    const say = (line: object) => appendFileSync(process.env.CRASH_RESTART_LOG!, JSON.stringify({ start, ...line }) + "\n")
    let last = ""
    const timer = setInterval(() => {
      const text = api.prompt.read().input
      const { ready, generation, sha256, partsSha256 } = api.prompt.snapshot()
      const seen = JSON.stringify([text, ready])
      if (seen !== last) say({ text, ready })
      last = seen
      if (start === 1 && text === "crash now") {
        clearInterval(timer)
        api.ui.dialog.replace(() => {
          throw new Error("crashed on purpose")
        })
      }
      if (start === 2 && text === "crash now again")
        say({ replaced: api.prompt.replace({ generation, sha256, partsSha256, correlationId: "probe", text: "from the plugin" }).status })
    }, 20)
    api.slots.register({ slots: { app_bottom: () => (say({ drawn: true }), null) } })
    api.lifecycle.onDispose(() => {
      clearInterval(timer)
      say({ ended: true })
    })
    say({ started: true })
  },
} satisfies TuiPluginModule & { id: string }
