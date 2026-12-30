import type { Plugin } from "@opencode-ai/plugin"

// Holds a prompt whose text is `[held] <url>` in the chat.message hook until that URL answers.
export default (async () => ({
  "chat.message": async (_input, output) => {
    for (const part of output.parts) if (part.type === "text" && part.text.startsWith("[held] ")) await fetch(part.text.slice(7))
  },
})) satisfies Plugin
