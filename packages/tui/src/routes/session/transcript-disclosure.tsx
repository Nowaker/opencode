import { MouseButton, type MouseEvent, type TextRenderable } from "@opentui/core"
import { createRenderEffect, createSignal, Show, type JSX } from "solid-js"
import { useTheme } from "../../context/theme"
import { onClick } from "../../ui/click"
import { markCollapsed } from "../../ui/collapsed-copy"
import { createFindFold } from "./find-fold"

export function toolOutputRowID(partID: string) {
  return `transcript-tool-output:${partID}`
}

export function TranscriptDisclosure(props: {
  readonly compact: boolean
  readonly label: string
  readonly id?: string
  readonly expandable?: boolean
  /** The match find is on while it is in here: another one, also in the same row, is another object. */
  readonly findReveal?: object
  /** Whether it starts open. */
  readonly open?: boolean
  readonly onBodyVisible?: (visible: boolean) => void
  /** What opening it shows, as text, for a copy that takes collapsed parts in full. */
  readonly copyText?: () => string | undefined
  /** Draws the label as a piece of the box around it, such as a tool call's. */
  readonly frame?: (label: JSX.Element) => JSX.Element
  readonly children?: JSX.Element
}) {
  const expanded = () => {
    props.onBodyVisible?.(true)
    return props.children
  }
  return (
    <Show
      when={props.compact ? (props.expandable === false ? "opaque" : "disclosure") : undefined}
      keyed
      fallback={expanded()}
    >
      {(mode) => {
        const { theme } = useTheme()
        const [hover, setHover] = createSignal(false)
        // Full and opaque modes retire the local reveal. Label and body updates do not.
        const fold = createFindFold(() => (mode === "disclosure" ? props.findReveal : undefined), props.open === true)
        const open = fold.open
        if (props.onBodyVisible) createRenderEffect(() => props.onBodyVisible?.(open()))
        const label = () => props.label.replace(/\s+/g, " ").trim()
        const collapsed = () => {
          const content = open() || mode === "opaque" ? undefined : props.copyText?.()
          if (content) return { full: `▾ ${label()}\n${content}`, hiddenLines: content.split("\n").length }
        }
        let plainPress = false
        const click = onClick((event: MouseEvent) => {
          if (!plainPress || !plainLeft(event)) return
          event.stopPropagation()
          fold.toggle()
        })
        const header = () => (
          <text
            ref={(target: TextRenderable) => markCollapsed(target, collapsed)}
            height={1}
            alignSelf="flex-start"
            maxWidth="100%"
            wrapMode="none"
            truncate
            fg={mode === "opaque" ? theme.textMuted : hover() ? theme.text : theme.primary}
            onMouseOver={mode === "disclosure" ? () => setHover(true) : undefined}
            onMouseOut={
              mode === "disclosure"
                ? () => {
                    plainPress = false
                    setHover(false)
                  }
                : undefined
            }
            onMouseDown={
              mode === "disclosure"
                ? (event) => {
                    plainPress = plainLeft(event)
                    click.onMouseDown(event)
                    if (!plainPress) return
                    // The label is selectable, but the renderer must not focus the transcript's scrollbox.
                    event.preventDefault()
                  }
                : undefined
            }
            onMouseUp={
              mode === "disclosure"
                ? (event) => {
                    click.onMouseUp(event)
                    plainPress = false
                  }
                : undefined
            }
            onMouseDragEnd={mode === "disclosure" ? () => (plainPress = false) : undefined}
          >
            {`${mode === "opaque" ? "" : open() ? "▾ " : "▸ "}${label()}`}
          </text>
        )
        return (
          <box id={props.id} flexDirection="column" flexShrink={0}>
            {props.frame ? props.frame(header()) : header()}
            <Show when={open()}>{props.children}</Show>
          </box>
        )
      }}
    </Show>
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
