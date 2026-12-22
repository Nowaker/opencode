import type { TuiPluginModule } from "@opencode-ai/plugin/tui"
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"

export default {
  id: "fixture.native-activity-probe",
  async tui(api) {
    const dir = process.env.NATIVE_ACTIVITY_TEST_DIR
    if (!dir) throw new Error("Missing NATIVE_ACTIVITY_TEST_DIR")
    const activity = api.activity
    if (!activity) {
      writeFileSync(path.join(dir, "capability"), "missing")
      return
    }
    const stop = activity.observe((event) => {
      const { kind, sessionID, atMs } = event
      const keys = Object.keys(event).sort()
      appendFileSync(path.join(dir, "events"), JSON.stringify({ kind, sessionID, atMs, keys }) + "\n")
    })
    const sessionFile = path.join(dir, "session")
    const statsFile = path.join(dir, "collector-stats")
    writeFileSync(path.join(dir, "capability"), "present")
    const request = path.join(dir, "request")
    const timer = setInterval(() => {
      if (!existsSync(request)) return
      const command = readFileSync(request, "utf8")
      unlinkSync(request)
      void run(command).then(
        () => writeFileSync(path.join(dir, "done"), command),
        () => writeFileSync(path.join(dir, "done"), "failed: " + command),
      )
    }, 25)
    api.lifecycle.onDispose(() => {
      clearInterval(timer)
      stop()
    })

    async function run(command: string) {
      switch (command) {
        case "collector-stats": {
          const tools = process.env.NATIVE_ACTIVITY_TOOLS_ROOT
          if (!tools) throw new Error("Missing Tools checkout")
          const { getHumanActivityEmitterStats } = await import(path.join(tools, "_lib/vibeterm-activity/human-evidence-emitter.ts"))
          writeFileSync(statsFile, JSON.stringify(getHumanActivityEmitterStats()))
          return
        }
        case "append":
          await api.client.tui.appendPrompt({ text: "APPENDCONTROL" }, { throwOnError: true })
          return
        case "replace": {
          const draft = api.prompt.snapshot()
          if (!draft.ready) throw new Error("Composer not ready")
          const result = api.prompt.replace({
            generation: draft.generation,
            sha256: draft.sha256,
            partsSha256: draft.partsSha256,
            correlationId: "activity-test-replace",
            text: "REPLACECONTROL",
          })
          if (result.status !== "accepted") throw new Error("Composer replacement failed")
          return
        }
        case "page-up":
          api.keymap.dispatchCommand("session.page.up")
          return
        case "last":
          api.keymap.dispatchCommand("session.last")
          return
        case "stash":
          api.keymap.dispatchCommand("prompt.stash")
          return
        case "pop":
          api.keymap.dispatchCommand("prompt.stash.pop")
          return
        case "home":
          api.route.navigate("home")
          return
        case "route": {
          const route = api.route.current
          if (route.name !== "session" || !("params" in route) || typeof route.params?.sessionID !== "string") {
            throw new Error("No session route")
          }
          writeFileSync(sessionFile, route.params.sessionID)
          return
        }
        default:
          throw new Error("Unknown test command")
      }
    }
  },
} satisfies TuiPluginModule
