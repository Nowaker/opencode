import type { TextRenderable } from "@opentui/core"
import type { TextProps } from "@opentui/solid"
import { createEffect, createMemo, For, Show, splitProps } from "solid-js"
import type { DateTimeFormat } from "../util/locale"
import { localizeText, record } from "./in-text-time"

// A `<text>` showing the times written in `text` on the viewer's clock, underlined. A copy made in
// the TUI gives back `text` as written; with `click`, a click on a time opens what it was.
// `createdAt` dates a bare time (`05:57Z`); leave it out where no write time is recorded and bare
// times stay as written.
export function LocalizedText(
  props: Omit<TextProps, "children" | "ref"> & {
    text: string
    createdAt?: number
    format?: DateTimeFormat
    click?: boolean
    ref?: (renderable: TextRenderable) => void
  },
) {
  const [own, rest] = splitProps(props, ["text", "createdAt", "format", "click", "ref"])
  const local = createMemo(() => localizeText(own.text, own.createdAt, own.format))
  let target: TextRenderable | undefined
  createEffect(() => {
    const value = local()
    if (target) record(target, value.text, value.spans, own.click ?? true)
  })
  return (
    <text
      {...rest}
      ref={(renderable: TextRenderable) => {
        target = renderable
        own.ref?.(renderable)
      }}
    >
      <For each={local().segments}>
        {(segment) => (
          <Show when={segment.time} fallback={<span>{segment.text}</span>}>
            <u>{segment.text}</u>
          </Show>
        )}
      </For>
    </text>
  )
}
