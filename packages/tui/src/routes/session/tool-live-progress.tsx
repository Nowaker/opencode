import type { SessionMessageAssistantTool } from "@opencode/client"
import type { RGBA } from "@opentui/core"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { Locale } from "../../util/locale"

function line(value: unknown) {
  return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim().slice(0, 240) : ""
}

function progressOf(state: SessionMessageAssistantTool["state"]) {
  if (state.status !== "running") return
  const nested = state.metadata.metadata
  const value = state.metadata.vibetermProgress ??
    (nested && typeof nested === "object" && "vibetermProgress" in nested ? nested.vibetermProgress : undefined)
  if (!value || typeof value !== "object" || !("current" in value)) return
  const current = value.current
  if (!current || typeof current !== "object" || !("label" in current) || !("startedAt" in current)) return
  const label = line(current.label)
  const startedAt = current.startedAt
  if (!label || typeof startedAt !== "number" || !Number.isSafeInteger(startedAt) || startedAt <= 0) return
  const tail = "tail" in value && Array.isArray(value.tail) ? value.tail.slice(-3).map(line).filter(Boolean) : []
  return { label, startedAt, tail }
}

export function RunningToolProgress(props: {
  readonly state: SessionMessageAssistantTool["state"]
  readonly color?: RGBA
  readonly indent?: number
}) {
  const progress = createMemo(() => progressOf(props.state))
  return (
    <Show when={progress()}>
      {(progress) => {
        const [now, setNow] = createSignal(Date.now())
        const clock = setInterval(() => setNow(Date.now()), 1000)
        onCleanup(() => clearInterval(clock))
        const elapsed = () => Locale.duration(Math.max(0, now() - progress().startedAt))
        return (
          <box paddingLeft={props.indent ?? 0}>
            <text fg={props.color}>
              {[`${progress().label} · ${elapsed()}`, ...progress().tail].join("\n")}
            </text>
          </box>
        )
      }}
    </Show>
  )
}
