import type { Plugin } from "@opencode-ai/plugin"

// Stands in for a Vibeterm ticket, which the chat.message hook redeems into another model.
export default (async () => ({
  "chat.message": async (_input, output) => {
    if (!output.parts.some((part) => part.type === "text" && part.text.startsWith("[ticket]"))) return
    output.message.model = { providerID: "test", modelID: "ticket-model" }
  },
})) satisfies Plugin
