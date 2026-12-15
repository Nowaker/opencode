import type { Message, PermissionRuleset } from "@opencode-ai/sdk/v2"
import { Wildcard } from "@opencode-ai/core/util/wildcard"

export function isDefaultTitle(title: string) {
  return /^(New session - |Child session - )\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(title)
}

// How an idle session ended: 'finished' when its last turn completed, 'idle' when it was interrupted,
// failed, or never ran.
export function sessionOutcome(messages: readonly Message[]) {
  const last = messages.at(-1)
  if (last?.role !== "assistant") return "idle"
  if (last.error || !last.time.completed) return "idle"
  return "finished"
}

// Whether a session's permission rules deny every tool of an MCP server, as opencode hides a tool whose
// last matching rule denies it for every pattern. A rule naming one of the server's tools leaves it available.
export function mcpDenied(server: string, rules: PermissionRuleset) {
  // Tool names as opencode's McpCatalog.toolName builds them: `<server>_<tool>`, each part sanitized.
  const tools = `${server.replace(/[^a-zA-Z0-9_-]/g, "_")}_*`
  const rule = rules.findLast((rule) => Wildcard.match(tools, rule.permission))
  return rule?.pattern === "*" && rule.action === "deny"
}
