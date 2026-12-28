import type { Message, PermissionRuleset } from "@opencode-ai/sdk/v2"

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

// Whether a session's permission rules are sure to deny every tool of an MCP server: one denies all tools or all of the
// server's by name (`*`, `github_*`), and no later one could allow a tool of it. The TUI does not know the server's
// tools, so a server whose tools are denied one by one is not called denied.
export function mcpDenied(server: string, rules: PermissionRuleset) {
  // Tool names as opencode's McpCatalog.toolName builds them: `<server>_<tool>`, each part sanitized.
  const prefix = `${server.replace(/[^a-zA-Z0-9_-]/g, "_")}_`
  const denies = (rule: PermissionRuleset[number]) => rule.pattern === "*" && rule.action === "deny"
  const blanket = rules.findLastIndex((rule) => denies(rule) && ["*", `${prefix}*`].includes(rule.permission))
  if (blanket === -1) return false
  return rules.slice(blanket + 1).every((rule) => {
    if (denies(rule)) return true
    const wildcard = rule.permission.search(/[*?]/)
    if (wildcard === -1) return !rule.permission.startsWith(prefix)
    const start = rule.permission.slice(0, wildcard)
    return !start.startsWith(prefix) && !prefix.startsWith(start)
  })
}
