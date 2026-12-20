import type { PluginModule } from "@opencode-ai/plugin"
import { tool } from "@opencode-ai/plugin"

// Emits stray output from the server worker the way a plugin or library might.
export default {
  id: "fixture.stray-output-server",
  async server() {
    return {
      tool: {
        stray_output: tool({
          description: "Write stray output from the server worker",
          args: {},
          async execute() {
            process.emitWarning("stray-worker-warning-marker")
            console.error("stray-worker-console-marker")
            process.stderr.write("stray-worker-stderr-marker\n")
            return "stray output written"
          },
        }),
      },
    }
  },
} satisfies PluginModule
