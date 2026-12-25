import type { BoxRenderable, OptimizedBuffer, RGBA } from "@opentui/core"
import { createEffect, createMemo } from "solid-js"
import { useTheme } from "../../context/theme"
import { TuiLayout } from "../../layout"
import { onClick } from "../../ui/click"
import { advancedLine, advancedWidth } from "./prompt-options"

const GAP = TuiLayout.Prompt.advancedGap

/**
 * Advanced at the right end of the prompt's agent/model line. It gives its width up before anything else on the line
 * does, and draws what fits the width of the very frame it draws in, so it neither lags a resize nor starts out blank.
 */
export function AdvancedLine(props: {
  changed: readonly string[]
  shortcut: string | undefined
  // The fade the line's other parts come in with.
  fade: (color: RGBA) => RGBA
  onOpen: () => void
}) {
  const { theme } = useTheme()
  let box: BoxRenderable
  const parts = (room: number) => advancedLine(props.changed, props.shortcut, room, Bun.stringWidth)
  const width = createMemo(() => GAP + advancedWidth(parts(Infinity), Bun.stringWidth))
  const colors = createMemo(() => ({
    name: props.fade(theme.textMuted),
    changed: props.fade(theme.warning),
    key: props.fade(theme.text),
  }))
  const shown = () => {
    const fitting = parts(box.width - GAP)
    return { fitting, start: box.x + box.width - advancedWidth(fitting, Bun.stringWidth) }
  }
  createEffect(() => {
    parts(Infinity)
    colors()
    box.requestRender()
  })

  return (
    <box
      ref={(value: BoxRenderable) => (box = value)}
      height={1}
      width={width()}
      minWidth={0}
      flexShrink={1_000_000}
      // The line's own gap is part of the room kept free on the left.
      marginLeft={-TuiLayout.Prompt.metaGap}
      renderAfter={(buffer: OptimizedBuffer) => {
        const { fitting, start } = shown()
        fitting.reduce((x, part) => {
          buffer.drawText(part.text, x, box.y, colors()[part.tone])
          return x + Bun.stringWidth(part.text) + 1
        }, start)
      }}
      {...onClick((event) => {
        if (event.x >= shown().start) props.onOpen()
      })}
    />
  )
}
