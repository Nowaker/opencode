import { Show } from "solid-js"
import { useLocal } from "../../context/local"
import { useTheme } from "../../context/theme"
import { modelLabel, type NextTurnProfile } from "../../component/prompt/next-turn"
import { SplitBorder } from "../../ui/border"

// The next-turn override in the transcript, for the person only: never part of what the model reads. `pending` is
// drawn below the last entry from the owner's state while the override waits, and goes when the owner drops it;
// `applied` draws the owner's own record that a turn used it, which stays where the owner wrote it.
export function NextTurnNotice(props: {
  kind: "pending" | "applied"
  profile: NextTurnProfile
  /** The agent the prompt asked for and the one the turn ran on, when the owner's record says: the engine can swap them. */
  requested?: string
  ran?: string
  id?: string
  visible?: boolean
  time?: string
}) {
  const local = useLocal()
  const { theme } = useTheme()
  // tui.json agent_display.notices names the agent; with 'none' an agent override shows as 'Agent changed'.
  const asked = () => props.profile.agent ?? props.requested
  const swapped = () => {
    const from = asked()
    if (!from || !props.ran || props.ran === from) return
    const label = local.agent.label(from, "notices")
    return label !== undefined && label === local.agent.label(props.ran, "notices") ? undefined : props.ran
  }
  const agent = () => swapped() ?? props.profile.agent
  const color = () => {
    const name = agent()
    return name ? local.agent.color(name) : theme.textMuted
  }
  const title = () => {
    const from = asked()
    const label = from && local.agent.label(from, "notices")
    const ran = swapped()
    if (!ran) return props.profile.agent ? (label ?? "Agent changed") : "Session's agent"
    if (!label) return props.profile.agent ? "Another agent than the one asked for" : "Another agent than the session's"
    return `${local.agent.label(ran, "notices")} (${props.profile.agent ? "asked for" : "session's agent"}: ${label})`
  }

  return (
    <box id={props.id} visible={props.visible ?? true} marginTop={1} flexShrink={0}>
      <box border={["left"]} borderColor={color()} customBorderChars={SplitBorder.customBorderChars}>
        <box paddingTop={1} paddingBottom={1} paddingLeft={2} backgroundColor={theme.backgroundPanel} flexShrink={0}>
          <text fg={theme.textMuted}>
            {props.kind === "pending" ? "Next turn override · waiting for the next turn" : "Next turn override used"}
            {props.time ? ` · ${props.time}` : ""}
          </text>
          <text fg={theme.text}>
            <span style={{ fg: color(), bold: !!agent() }}>
              {title()}
            </span>
            <span style={{ fg: theme.textMuted }}> · </span>
            <span style={{ fg: modelLabel(props.profile) ? theme.text : theme.textMuted }}>{modelLabel(props.profile) ?? "session's model"}</span>
          </text>
          <Show when={props.kind === "pending"}>
            <text fg={theme.textMuted}>
              Only you see this. The next turn runs on it, then the session's own choice comes back.
            </text>
          </Show>
        </box>
      </box>
    </box>
  )
}
