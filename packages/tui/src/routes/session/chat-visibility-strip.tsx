import { MouseButton, TextAttributes, type MouseEvent } from "@opentui/core"
import { createSignal, Show } from "solid-js"
import { useTheme } from "../../context/theme"
import { onClick } from "../../ui/click"

const padding = 1
const gap = 1
const controlsLabel = "Controls"
const controlsWidth = controlsLabel.length + 2 * padding
const machineWidth = "Machine: hidden".length + 2 * padding
const compactMachineWidth = "VT: hidden".length + 2 * padding
const toolsWidth = "Tools: important".length + 2 * padding

export function ChatVisibilityStrip(props: {
  readonly width: number
  readonly machineShown: boolean
  readonly toolsMode: "all" | "important" | "compact"
  readonly onOpen: () => void
  readonly onToggleMachine: () => void
  readonly onCycleTools: () => void
}) {
  const label = () => (props.width >= controlsLabel.length ? controlsLabel : "…")
  const padded = () => props.width >= controlsWidth
  const fullMachine = () => props.width >= controlsWidth + machineWidth + toolsWidth + 2 * gap

  return (
    <box height={1} flexShrink={0} flexDirection="row" justifyContent="flex-end" gap={gap}>
      <StripButton
        label={label()}
        width={padded() ? controlsWidth : Math.min(props.width, label().length)}
        padded={padded()}
        primary
        run={props.onOpen}
      />
      <Show when={props.width >= controlsWidth + compactMachineWidth + gap}>
        <StripButton
          label={`${fullMachine() ? "Machine" : "VT"}: ${props.machineShown ? "shown" : "hidden"}`}
          width={fullMachine() ? machineWidth : compactMachineWidth}
          padded
          run={props.onToggleMachine}
        />
      </Show>
      <Show when={props.width >= controlsWidth + compactMachineWidth + toolsWidth + 2 * gap}>
        <StripButton label={`Tools: ${props.toolsMode}`} width={toolsWidth} padded run={props.onCycleTools} />
      </Show>
    </box>
  )
}

function StripButton(props: {
  readonly label: string
  readonly width: number
  readonly padded: boolean
  readonly primary?: boolean
  readonly run: () => void
}) {
  const { theme } = useTheme()
  const [hover, setHover] = createSignal(false)
  let plainPress = false
  const click = onClick((event: MouseEvent) => {
    if (!plainPress || !plainLeft(event)) return
    event.stopPropagation()
    props.run()
  })

  return (
    <box
      width={props.width}
      paddingX={props.padded ? padding : 0}
      flexShrink={0}
      backgroundColor={hover() ? theme.backgroundMenu : theme.backgroundElement}
      onMouseOver={() => setHover(true)}
      onMouseOut={() => {
        plainPress = false
        setHover(false)
      }}
      onMouseDown={(event) => {
        plainPress = plainLeft(event)
        click.onMouseDown(event)
        // Keep the composer focused while the renderer still handles text selection.
        if (plainPress) event.preventDefault()
      }}
      onMouseUp={(event) => {
        click.onMouseUp(event)
        plainPress = false
      }}
      onMouseDragEnd={() => (plainPress = false)}
    >
      <text fg={theme.text} attributes={props.primary ? TextAttributes.BOLD : 0} wrapMode="none">
        {props.label}
      </text>
    </box>
  )
}

function plainLeft(event: MouseEvent) {
  return (
    event.button === MouseButton.LEFT &&
    !event.defaultPrevented &&
    !event.modifiers.alt &&
    !event.modifiers.ctrl &&
    !event.modifiers.shift
  )
}
