import type { MouseEvent } from "@opentui/core"
import { isClick } from "../../ui/click"
import { createSignal } from "solid-js"
import { useTheme } from "../../context/theme"

export function HistoryErrorRow(props: { error: string; retrying: boolean; onRetry: () => void }) {
  const { theme } = useTheme()
  const [hover, setHover] = createSignal(false)
  return (
    <box id="history-error" flexDirection="row" gap={2} flexShrink={0}>
      <text fg={theme.error} flexShrink={1}>
        History did not load: {props.error}
      </text>
      <text
        flexShrink={0}
        wrapMode="none"
        fg={props.retrying ? theme.textMuted : hover() ? theme.text : theme.primary}
        onMouseOver={() => setHover(true)}
        onMouseOut={() => setHover(false)}
        onMouseUp={(event: MouseEvent) => {
          if (props.retrying) return
          if (!isClick(event)) return
          props.onRetry()
        }}
      >
        {props.retrying ? "loading…" : "retry"}
      </text>
    </box>
  )
}
