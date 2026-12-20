import type { TuiPluginModule } from "@opencode-ai/plugin/tui"

// Emits stray output from the TUI thread once the server tool has run, then marks that it did.
export default {
  id: "fixture.stray-output-tui",
  async tui(api) {
    const done = process.env.STRAY_OUTPUT_TUI_DONE
    if (!done) throw new Error("Missing STRAY_OUTPUT_TUI_DONE")
    let emitted = false
    api.event.on("message.part.updated", (event) => {
      const part = event.properties.part
      if (emitted || part.type !== "tool" || part.tool !== "stray_output" || part.state.status !== "completed") return
      emitted = true
      process.emitWarning("stray-tui-warning-marker")
      console.error("stray-tui-console-marker")
      process.stderr.write("stray-tui-stderr-marker\n")
      void Bun.write(done, "emitted\n")
    })
  },
} satisfies TuiPluginModule
