import { useTheme } from "../context/theme"
import type { TextRenderable } from "@opentui/core"

export interface TodoItemProps {
  status: string
  content: string
  /** The item's number on the list, by which a prompt can name it. */
  number?: number
  textRef?: (target: TextRenderable) => void
}

const marks: Record<string, string> = { completed: "✓", in_progress: "•", cancelled: "-" }

/** The mark before a todo, such as "[✓]". */
export function todoMark(status: string) {
  return `[${marks[status] ?? " "}]`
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
        {todoMark(props.status)}
        {props.number === undefined ? " " : ` ${props.number} `}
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
