import { MouseButton, TextAttributes, type InputRenderable, type MouseEvent } from "@opentui/core"
import { createEffect, createSignal, For, Show, type JSX } from "solid-js"
import { useTuiConfig } from "../../config"
import { useTheme } from "../../context/theme"
import { useBindings } from "../../keymap"
import { onClick } from "../../ui/click"
import { findContrast } from "./find-contrast"
import type { FindQuery } from "./find-matcher"

export type FindToggle = "regex" | "caseSensitive" | "wholeWord"

const gap = 1
const padding = 1
const button = (label: string) => label.length + 2 * padding
const findWidth = button("Find")
const prevWidth = button("Prev")
const closeWidth = button("esc")
const olderWidth = button("Older")
const toggles = [
  { key: "regex", full: "Regex", short: "Re" },
  { key: "caseSensitive", full: "Case", short: "Aa" },
  { key: "wholeWord", full: "Word", short: "Wd" },
] as const
// Sized to "off" so switching a toggle never moves its neighbours.
const fullWidth = (label: string) => button(`${label}: off`)
const shortWidth = (label: string) => button(`${label}:off`)
const fixedControls = gap + findWidth + gap + prevWidth + closeWidth
const fullToggles = toggles.reduce((sum, item) => sum + fullWidth(item.full) + gap, 0)
const shortToggles = toggles.reduce((sum, item) => sum + shortWidth(item.short) + gap, 0)
// One controls row with full toggle labels from 76 columns (the query gets 24 cells at 80, 64 at 120).
const fullFrom = 20 + fixedControls + fullToggles
// One controls row with short toggle labels from 62; below that the buttons wrap to a second row.
const oneRowFrom = 16 + fixedControls + shortToggles
const scope = "Find in chat"
const scopeFrom = 40

// Rows the bar occupies at this width: the controls and the status row, plus one when the buttons wrap.
export function chatFindBarRows(width: number) {
  return width >= oneRowFrom ? 2 : 3
}

export function ChatFindBar(props: {
  readonly width: number
  readonly query: FindQuery
  // Worded by the route: "3 of 41", "No matches", "Searching…", "Invalid pattern: …".
  readonly status: string
  readonly error?: boolean
  // Whether Find and Prev have a match to step to.
  readonly canStep: boolean
  // Offers earlier history when the loaded transcript is not the whole session.
  readonly older?: "ready" | "loading"
  // False while a dialog or another mode owns the keyboard.
  readonly active: boolean
  readonly onText: (text: string) => void
  readonly onToggle: (toggle: FindToggle) => void
  readonly onNext: () => void
  readonly onPrev: () => void
  readonly onOlder: () => void
  readonly onClose: () => void
  readonly inputRef?: (input: InputRenderable) => void
}) {
  const { theme } = useTheme()
  const tuiConfig = useTuiConfig()
  const [input, setInput] = createSignal<InputRenderable>()
  const oneRow = () => props.width >= oneRowFrom
  const full = () => props.width >= fullFrom
  const next = () => {
    if (props.canStep) props.onNext()
  }
  const prev = () => {
    if (props.canStep) props.onPrev()
  }
  const older = () => {
    if (props.older === "ready") props.onOlder()
  }

  // The route owns the query; write it back only when it changed from outside, so typing keeps the cursor.
  createEffect(() => {
    const field = input()
    const text = props.query.text
    if (field && !field.isDestroyed && field.value !== text) field.value = text
  })

  // Scoped to the focused input, so these run before the session's Escape interrupt and the input's own Enter.
  useBindings(() => ({
    target: input,
    enabled: () => props.active,
    bindings: [
      { key: "return", desc: "Next match", group: "Find", cmd: next },
      { key: "shift+return", desc: "Previous match", group: "Find", cmd: prev },
      { key: "down", desc: "Next match", group: "Find", cmd: next },
      { key: "up", desc: "Previous match", group: "Find", cmd: prev },
      { key: "escape", desc: "Close find", group: "Find", cmd: () => props.onClose() },
      { key: "alt+r", desc: "Toggle regular expression", group: "Find", cmd: () => props.onToggle("regex") },
      { key: "alt+c", desc: "Toggle case sensitive", group: "Find", cmd: () => props.onToggle("caseSensitive") },
      { key: "alt+w", desc: "Toggle whole word", group: "Find", cmd: () => props.onToggle("wholeWord") },
      { key: "alt+o", desc: "Search older history", group: "Find", cmd: older },
    ],
  }))

  // Made per placement, so moving between one and two rows never reparents the input.
  const Buttons = () => (
    <>
      <BarButton label="Find" width={findWidth} primary disabled={!props.canStep} run={next} />
      <Show when={oneRow() || props.width >= findWidth + gap + prevWidth}>
        <BarButton label="Prev" width={prevWidth} disabled={!props.canStep} run={prev} />
      </Show>
      <For each={toggles}>
        {(item, index) => (
          <Show when={oneRow() || props.width >= wrappedToggleEnd(index())}>
            <BarButton
              label={full() ? `${item.full}: ` : `${item.short}:`}
              width={full() ? fullWidth(item.full) : shortWidth(item.short)}
              run={() => props.onToggle(item.key)}
            >
              <span style={{ fg: theme.text, bold: props.query[item.key] }}>
                {props.query[item.key] ? "on" : "off"}
              </span>
            </BarButton>
          </Show>
        )}
      </For>
    </>
  )

  return (
    <box flexDirection="column" flexShrink={0} height={chatFindBarRows(props.width)}>
      <box height={1} flexDirection="row" gap={gap}>
        <input
          flexGrow={1}
          flexShrink={1}
          minWidth={1}
          placeholder={props.query.regex ? "Pattern" : "Text"}
          placeholderColor={findContrast(theme.textMuted, theme.backgroundElement)}
          backgroundColor={theme.backgroundElement}
          focusedBackgroundColor={theme.backgroundElement}
          textColor={theme.text}
          focusedTextColor={theme.text}
          cursorColor={theme.primary}
          cursorStyle={tuiConfig.cursor}
          onInput={(text) => props.onText(text)}
          ref={(field: InputRenderable) => {
            field.value = props.query.text
            field.gotoBufferEnd()
            field.traits = { status: "FIND" }
            setInput(field)
            props.inputRef?.(field)
            // Focus once mounted, as the select dialog does; the route refocuses through inputRef.
            setTimeout(() => {
              if (field.isDestroyed || !props.active) return
              field.focus()
            }, 1)
          }}
        />
        <Show when={oneRow()}>
          <Buttons />
        </Show>
        <BarButton label="esc" width={closeWidth} muted run={() => props.onClose()} />
      </box>
      <Show when={!oneRow()}>
        <box height={1} flexDirection="row" gap={gap}>
          <Buttons />
        </box>
      </Show>
      <box height={1} flexDirection="row" gap={gap}>
        <text flexGrow={1} flexShrink={1} overflow="hidden" wrapMode="none" fg={theme.text}>
          <Show when={props.width >= scopeFrom}>{props.status ? `${scope} · ` : scope}</Show>
          <span style={{ fg: props.error ? findContrast(theme.error, theme.background) : theme.text }}>{props.status}</span>
        </text>
        <Show when={props.older === "ready"}>
          <BarButton label="Older" width={olderWidth} run={older} />
        </Show>
        <Show when={props.older === "loading"}>
          <text flexShrink={0} fg={theme.text} wrapMode="none">
            Loading older…
          </text>
        </Show>
      </box>
    </box>
  )
}

// Width the wrapped buttons row needs to show the toggle at `index` after Find and Prev.
function wrappedToggleEnd(index: number) {
  return toggles
    .slice(0, index + 1)
    .reduce((sum, item) => sum + gap + shortWidth(item.short), findWidth + gap + prevWidth)
}

function BarButton(props: {
  readonly label: string
  readonly width: number
  readonly primary?: boolean
  readonly muted?: boolean
  readonly disabled?: boolean
  readonly run: () => void
  readonly children?: JSX.Element
}) {
  const { theme } = useTheme()
  const [hover, setHover] = createSignal(false)
  const background = () => hover() && !props.disabled ? theme.backgroundMenu : theme.backgroundElement
  let plainPress = false
  const click = onClick((event: MouseEvent) => {
    if (!plainPress || !plainLeft(event)) return
    event.stopPropagation()
    if (!props.disabled) props.run()
  })

  return (
    <box
      width={props.width}
      paddingX={padding}
      flexShrink={0}
      backgroundColor={background()}
      onMouseOver={() => setHover(true)}
      onMouseOut={() => {
        plainPress = false
        setHover(false)
      }}
      onMouseDown={(event) => {
        plainPress = plainLeft(event)
        click.onMouseDown(event)
        // Keep the find input focused while the renderer still handles text selection.
        if (plainPress) event.preventDefault()
      }}
      onMouseUp={(event) => {
        click.onMouseUp(event)
        plainPress = false
      }}
      onMouseDragEnd={() => (plainPress = false)}
    >
      <text
        fg={findContrast(props.disabled || props.muted ? theme.textMuted : theme.text, background())}
        attributes={props.primary && !props.disabled ? TextAttributes.BOLD : 0}
        wrapMode="none"
      >
        {props.label}
        {props.children}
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
