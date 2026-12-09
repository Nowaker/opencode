import type { ToolPart } from "@opencode-ai/sdk/v2"
import { createMemo, Show } from "solid-js"
import { useTheme } from "../../context/theme"
import { formatDuration } from "../../util/format"
import { secondTicker } from "../../util/ticker"

function line(value: unknown) {
  return typeof value === "string" ? value.slice(0, 240).replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim() : ""
}

function runningProgress(state: ToolPart["state"]) {
  if (state.status !== "running") return
  const value: unknown = state.metadata?.vibetermProgress
  if (!value || typeof value !== "object" || !("current" in value)) return
  const current = value.current
  if (!current || typeof current !== "object" || !("label" in current) || !("startedAt" in current)) return
  const label = line(current.label)
  const startedAt = current.startedAt
  if (!label || typeof startedAt !== "number" || !Number.isSafeInteger(startedAt) || startedAt <= 0) return
  const tail = "tail" in value && Array.isArray(value.tail) ? value.tail.slice(-3).map(line).filter(Boolean) : []
  return { label, startedAt, tail }
}

export function RunningToolProgress(props: { readonly state: ToolPart["state"]; readonly indent?: number }) {
  const { theme } = useTheme()
  const progress = createMemo(() => runningProgress(props.state))
  return (
    <Show when={progress()}>
      {(progress) => {
        const elapsed = createMemo(() =>
          formatDuration(Math.floor((secondTicker.watch() - progress().startedAt) / 1000)) || "0s",
        )
        return (
          <text fg={theme.textMuted} paddingLeft={props.indent ?? 0}>
            {[`${progress().label} · ${elapsed()}`, ...progress().tail].join("\n")}
          </text>
        )
      }}
    </Show>
  )
}
