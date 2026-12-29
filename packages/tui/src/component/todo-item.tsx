import { useTheme } from "../context/theme"
import type { TextRenderable } from "@opentui/core"

export interface TodoItemProps {
  status: string
  content: string
  textRef?: (target: TextRenderable) => void
}

/** The mark before a todo, such as "[✓]". */
export function todoMark(status: string) {
  return `[${status === "completed" ? "✓" : status === "in_progress" ? "•" : " "}]`
}

export function TodoItem(props: TodoItemProps) {
  const { theme } = useTheme()

  return (
    <box flexDirection="row" gap={0}>
      <text
        flexShrink={0}
        style={{
          fg: props.status === "in_progress" ? theme.warning : theme.textMuted,
        }}
      >
        {todoMark(props.status)}{" "}
      </text>
      <text
        flexGrow={1}
        ref={props.textRef}
        wrapMode="word"
        style={{
          fg: props.status === "in_progress" ? theme.warning : theme.textMuted,
        }}
      >
        {props.content}
      </text>
    </box>
  )
}
