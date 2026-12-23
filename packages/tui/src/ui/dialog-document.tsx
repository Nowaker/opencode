import { TextAttributes, type BoxRenderable, type MouseEvent, type ScrollBoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, onMount, type JSX, type ParentProps } from "solid-js"
import { useTuiConfig } from "../config"
import { useTheme } from "../context/theme"
import { useBindings } from "../keymap"
import { getScrollAcceleration } from "../util/scroll"
import { isClick } from "./click"
import { useDialog } from "./dialog"

// A dialog to read: a title, a line saying what it is, and a body as tall as its content that scrolls once the screen
// has no more room for it.
export function DialogDocument(props: ParentProps<{ title: string; about: JSX.Element; footer?: JSX.Element }>) {
  const dialog = useDialog()
  const { theme } = useTheme()
  const tuiConfig = useTuiConfig()
  const dimensions = useTerminalDimensions()
  const scrollAcceleration = createMemo(() => getScrollAcceleration(tuiConfig))
  const [rows, setRows] = createSignal(1)
  let scroll: ScrollBoxRenderable | undefined
  let body: BoxRenderable | undefined

  // The dialog starts a quarter of the way down the screen (ui/dialog.tsx). Around the body it has 7 rows: its
  // paddings, the two title lines, two gaps and the footer. One more keeps it off the last row.
  const height = () =>
    Math.max(1, Math.min(rows(), dimensions().height - Math.ceil(dimensions().height / 4) - (props.footer ? 8 : 6)))

  const scrolls = (key: string, by: () => number) => ({
    key,
    desc: "Scroll",
    group: "Dialog",
    cmd: () => scroll?.scrollBy(by()),
  })
  useBindings(() => ({
    priority: 1,
    bindings: [
      scrolls("up", () => -1),
      scrolls("down", () => 1),
      scrolls("pageup", () => -height()),
      scrolls("pagedown", () => height()),
      scrolls("home", () => -rows()),
      scrolls("end", () => rows()),
    ],
  }))

  onMount(() => dialog.setSize("large"))

  return (
    <box paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
      <box>
        <box flexDirection="row" justifyContent="space-between" gap={2}>
          <text attributes={TextAttributes.BOLD} fg={theme.text} wrapMode="word">
            {props.title}
          </text>
          <text
            flexShrink={0}
            fg={theme.textMuted}
            onMouseUp={(event: MouseEvent) => {
              if (isClick(event)) dialog.clear()
            }}
          >
            esc
          </text>
        </box>
        {props.about}
      </box>
      <scrollbox
        height={height()}
        scrollAcceleration={scrollAcceleration()}
        verticalScrollbarOptions={{
          trackOptions: { backgroundColor: theme.backgroundPanel, foregroundColor: theme.borderActive },
        }}
        ref={(value: ScrollBoxRenderable) => (scroll = value)}
      >
        <box
          flexShrink={0}
          gap={1}
          paddingRight={1}
          ref={(value: BoxRenderable) => (body = value)}
          onSizeChange={() => body && setRows(body.height)}
        >
          {props.children}
        </box>
      </scrollbox>
      {props.footer}
    </box>
  )
}
