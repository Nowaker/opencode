import { Show } from "solid-js"
import { useTheme } from "../context/theme"
import { useKV } from "../context/kv"
import type { JSX } from "@opentui/solid"
import type { RGBA, TextRenderable } from "@opentui/core"
import { registerOpencodeSpinner } from "./register-spinner"
import { TuiLayout } from "../layout"

registerOpencodeSpinner()

export const SPINNER_FRAMES = [...TuiLayout.Spinner.frames]

export function Spinner(props: { children?: JSX.Element; color?: RGBA; textRef?: (target: TextRenderable) => void }) {
  const { theme } = useTheme()
  const kv = useKV()
  const color = () => props.color ?? theme.textMuted
  // Handing props.textRef to `ref` directly makes Solid assign to it when it is undefined, which throws on a getter.
  const textRef = (target: TextRenderable) => props.textRef?.(target)
  return (
    <Show when={kv.get("animations_enabled", true)} fallback={<text fg={color()} ref={textRef}>⋯ {props.children}</text>}>
      <box flexDirection="row" gap={1}>
        <spinner frames={SPINNER_FRAMES} interval={TuiLayout.Spinner.interval} color={color()} />
        <Show when={props.children}>
          <text fg={color()} ref={textRef}>{props.children}</text>
        </Show>
      </box>
    </Show>
  )
}
