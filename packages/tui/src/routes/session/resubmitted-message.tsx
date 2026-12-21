import type { MouseEvent } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import type { UserMessage } from "@opencode-ai/sdk/v2"
import { createSignal } from "solid-js"
import { useTheme } from "../../context/theme"
import { onClick } from "../../ui/click"
import { cellText, markOwnIds } from "../../ui/id-click"
import { Locale, type DateTimeFormat } from "../../util/locale"

export function resubmissionDetails(message: UserMessage, format?: DateTimeFormat) {
  const route = `${message.model.providerID}/${message.model.modelID}`
  const time = Locale.todayTimeOrDateTime(message.time.created, format)
  return message.model.variant ? [route, message.model.variant, time] : [route, time]
}

const label = "resubmitted"

export function ResubmittedMessage(props: {
  readonly message: UserMessage
  readonly first: boolean
  readonly format?: DateTimeFormat
  readonly machine?: string
  readonly showID: boolean
  readonly onOriginal: (messageID: string) => void
}) {
  const { theme } = useTheme()
  const renderer = useRenderer()
  const [hover, setHover] = createSignal(false)
  const click = onClick((event: MouseEvent) => {
    const id = props.message.resubmittedFrom
    const target = event.target
    if (!id || !target || event.defaultPrevented || event.modifiers.alt || event.modifiers.ctrl || event.modifiers.shift)
      return
    const row = cellText(renderer.currentRenderBuffer, event.y, target.x, target.x + target.width).trimEnd()
    const column = event.x - target.x
    if (!row.endsWith(label) || column < row.length - label.length || column >= row.length) return
    event.stopPropagation()
    props.onOriginal(id)
  })

  return (
    <box id={props.message.id} marginTop={props.first ? 0 : 1} paddingLeft={3} flexShrink={0}>
      <text
        fg={theme.textMuted}
        ref={markOwnIds}
        onMouseOver={() => setHover(true)}
        onMouseOut={() => setHover(false)}
        {...click}
      >
        <span style={{ fg: theme.text }}>{Locale.titlecase(props.message.agent)}</span>
        {" · "}
        {resubmissionDetails(props.message, props.format).join(" · ")}
        {props.machine ? ` · @${props.machine}` : ""}
        {props.showID ? ` · ${props.message.id}` : ""}
        {" · "}
        <span style={{ fg: hover() ? theme.text : theme.primary }}>
          <u>{label}</u>
        </span>
      </text>
    </box>
  )
}
