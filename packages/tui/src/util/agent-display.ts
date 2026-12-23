// No imports: the instant startup screen loads this before the TUI.
// How tui.json `agent_display` draws an agent where it is named. Presentation only: agent IDs in
// selection, routing, profiles, pickers and mentions stay the exact names.

export type Name = "full" | "shortened" | "none"
export type Surface = "prompt" | "footer" | "notices"
export type Settings = {
  prompt: { name: Name; square: boolean }
  footer: { name: Name; square: boolean }
  notices: { name: Name }
}

// The square drawn in the agent's colour before its name. The assistant footer keeps its own `▣`.
export const SQUARE = "■"

// Unset fields keep the look opencode has without the setting: full names everywhere, the footer's
// `▣` and no square in the prompt.
export function resolve(value: Partial<{ [Key in keyof Settings]: Partial<Settings[Key]> }> | undefined): Settings {
  return {
    prompt: { name: value?.prompt?.name ?? "full", square: value?.prompt?.square ?? false },
    footer: { name: value?.footer?.name ?? "full", square: value?.footer?.square ?? true },
    notices: { name: value?.notices?.name ?? "full" },
  }
}

// `Sisyphus - ultraworker` -> `Sisyphus`; a name without " - " is unchanged. The short form is used only
// when no other name in `catalog` shortens to the same text, ignoring case.
// Pass exact names, never titlecased ones: `Foo - A` and `foo - a` are two agents.
export function shortenAgentName(name: string, catalog: readonly string[]) {
  const short = shortForm(name)
  if (short === name) return name
  const key = short.toLowerCase()
  return catalog.some((other) => other !== name && shortForm(other).toLowerCase() === key) ? name : short
}

// The name an agent shows as, before the caller titlecases it; undefined for `none`.
export function name(agent: string, mode: Name, catalog: readonly string[]) {
  if (mode === "none") return
  return mode === "shortened" ? shortenAgentName(agent, catalog) : agent
}

// A plugin's text in pieces, `before` and `after` going away with a name that is not drawn. `message` says the same in
// full: it is what shows with full names, before any agent is known, and when the pieces come to nothing.
export type TextPart = string | { agent: string; before?: string; after?: string }
export function text(message: string, parts: readonly TextPart[] | undefined, mode: Name, catalog: readonly string[]) {
  if (mode === "full" || !parts || catalog.length === 0) return message
  const drawn = parts.map((part) => {
    if (typeof part === "string") return part
    const shown = name(part.agent, mode, catalog)
    return shown === undefined ? "" : `${part.before ?? ""}${shown}${part.after ?? ""}`
  })
  return drawn.join("") || message
}

function shortForm(name: string) {
  const index = name.indexOf(" - ")
  if (index < 0) return name
  return name.slice(0, index).trim() || name
}

export * as AgentDisplay from "./agent-display"
