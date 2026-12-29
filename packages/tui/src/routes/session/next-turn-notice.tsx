import { Show } from "solid-js"
import { useLocal } from "../../context/local"
import { useTheme } from "../../context/theme"
import { profileParts, type NextTurnProfile } from "../../component/prompt/next-turn"
import { SplitBorder } from "../../ui/border"

// The next-turn override in the transcript, for the person only: never part of what the model reads. `pending` is
// drawn below the last entry from the owner's state while the override waits, and goes when the owner drops it;
// `applied` draws the owner's own record that a turn used it, which stays where the owner wrote it.
export function NextTurnNotice(props: { kind: "pending" | "applied"; profile: NextTurnProfile; id?: string; visible?: boolean; time?: string }) {
  const local = useLocal()
  const { theme } = useTheme()
  // tui.json agent_display.notices names the agent; with 'none' an agent override shows as 'Agent changed'.
  const parts = () =>
    profileParts(props.profile, (agent) => local.agent.label(agent, "notices") ?? "Agent changed")
  const color = () => (props.profile.agent ? local.agent.color(props.profile.agent) : theme.textMuted)

  return (
    <box id={props.id} visible={props.visible ?? true} marginTop={1} flexShrink={0}>
      <box border={["left"]} borderColor={color()} customBorderChars={SplitBorder.customBorderChars}>
        <box paddingTop={1} paddingBottom={1} paddingLeft={2} backgroundColor={theme.backgroundPanel} flexShrink={0}>
          <text fg={theme.textMuted}>
            {props.kind === "pending" ? "Next turn override · waiting for the next turn" : "Next turn override used"}
            {props.time ? ` · ${props.time}` : ""}
          </text>
          <text fg={theme.text}>
            <span style={{ fg: props.profile.agent ? color() : theme.textMuted, bold: !!props.profile.agent }}>
              {parts().agent ?? "Session's agent"}
            </span>
            <span style={{ fg: theme.textMuted }}> · </span>
            <span style={{ fg: parts().model ? theme.text : theme.textMuted }}>{parts().model ?? "session's model"}</span>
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
