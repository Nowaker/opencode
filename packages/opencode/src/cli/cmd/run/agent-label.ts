import { AgentDisplay } from "@opencode-ai/tui/util/agent-display"
import * as Locale from "@/util/locale"

// The text an agent shows as, undefined where tui.json `agent_display` hides it. Takes the exact agent name.
export type AgentLabel = (agent: string) => string | undefined

export function createAgentLabel(mode: AgentDisplay.Name, agents: () => readonly { name: string }[]): AgentLabel {
  return (agent) => {
    const names = agents().map((item) => item.name)
    // Until the list has loaded, a short name could be that of two agents.
    const shown = AgentDisplay.name(agent, mode === "shortened" && names.length === 0 ? "full" : mode, names)
    return shown === undefined ? undefined : Locale.titlecase(shown)
  }
}
