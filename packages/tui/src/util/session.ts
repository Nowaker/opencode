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

// Whether a session's permission rules are sure to deny every tool of an MCP server, as opencode hides a tool whose
// last matching rule denies it for every pattern. The server's tools are not known here, so any later rule that could
// allow one of them counts as doing so.
export function mcpDenied(server: string, rules: PermissionRuleset) {
  // Tool names as opencode's McpCatalog.toolName builds them: `<server>_<tool>`, each part sanitized.
  const prefix = `${server.replace(/[^a-zA-Z0-9_-]/g, "_")}_`
  const denies = (rule: PermissionRuleset[number]) => rule.pattern === "*" && rule.action === "deny"
  const blanket = rules.findLastIndex((rule) => denies(rule) && Wildcard.match(`${prefix}*`, rule.permission))
  return blanket !== -1 && rules.slice(blanket + 1).every((rule) => denies(rule) || !matchesBelow(rule.permission, prefix))
}

// Whether a wildcard pattern matches any longer name that starts with `prefix`.
function matchesBelow(pattern: string, prefix: string): boolean {
  if (!prefix) return pattern !== ""
  if (pattern[0] === "*") return matchesBelow(pattern.slice(1), prefix) || matchesBelow(pattern, prefix.slice(1))
  return (pattern[0] === "?" || pattern[0] === prefix[0]) && matchesBelow(pattern.slice(1), prefix.slice(1))
}
