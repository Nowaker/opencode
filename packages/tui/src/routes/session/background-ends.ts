import type { Part } from "@opencode-ai/sdk/v2"

// The fields of Vibeterm's exit notice, in the order it writes them. Its notices of matching lines have no status.
const EXIT = /<task-id>(bash_\w+)<\/task-id>\n<status>(\w+)<\/status>[\s\S]*?<summary>(?:Background command (?:was )?)?([^<]+)<\/summary>/g
const ID = /\bbash_\w+/g

/**
 * How each background command of a session ended, by its ID, as far as the session was told: by Vibeterm's exit
 * notice, or by the agent's own `background_cancel`, after which no notice comes.
 */
export function backgroundEnds(
  messages: readonly { readonly id: string; readonly role: string }[],
  partsOf: (messageID: string) => readonly Part[],
): ReadonlyMap<string, string> {
  const ends = new Map<string, string>()
  for (const message of messages)
    for (const part of partsOf(message.id)) {
      if (message.role === "user" && part.type === "text" && part.text.includes("call: vibeterm_bash_exit"))
        for (const [, id, , summary] of part.text.matchAll(EXIT)) ends.set(id, summary.trim())
      if (part.type !== "tool" || part.tool !== "background_cancel" || part.state.status !== "completed") continue
      if (part.state.output.startsWith("[ERROR]")) continue
      for (const [id] of part.state.output.matchAll(ID)) if (!ends.has(id)) ends.set(id, "stopped by the agent")
    }
  return ends
}
