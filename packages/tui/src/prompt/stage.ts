import type { SessionStage, SessionStageNode } from "@opencode-ai/sdk/v2"
import { formatDuration } from "../util/format"

// Short words for the engine's span names; a name not listed here is shown as the engine wrote it.
const LABELS: Record<string, (detail: string | undefined) => string | undefined> = {
  "session.turn": () => undefined,
  "session.start": () => "starting",
  "session.step": (detail) => `step ${detail?.split(" · ")[0] ?? ""}`.trim(),
  "session.history": () => "history",
  "history.scan": (detail) => (detail ? `reading ${detail}` : "reading history"),
  "history.page": (detail) => (detail ? `reading ${detail}` : "reading history"),
  "prompt.admit": () => "admitting prompt",
  "prompt.tools": () => "resolving tools",
  "prompt.build": () => "building prompt",
  "prompt.system": (detail) => `system ${detail ?? ""}`.trim(),
  "prompt.messages": (detail) => (detail ? `converting ${detail}` : "converting messages"),
  "plugin.hook": (detail) => `hook ${detail ?? ""}`.trim(),
  "llm.request": (detail) => `request ${detail ?? ""}`.trim(),
  "llm.language": () => "loading provider",
  "llm.prepare": (detail) => (detail ? `preparing request (${detail})` : "preparing request"),
  // Sent to Meridian, the wait is Meridian's until it has reported its own stages; then the open `llm.model` names it.
  "llm.wait": (detail) => {
    if (detail?.startsWith("meridian answered")) return undefined
    if (detail === "meridian" || detail?.startsWith("meridian · ")) return "waiting for meridian"
    return "waiting for first byte"
  },
  "llm.model": () => "waiting for model",
  "llm.reasoning": () => "thinking",
  "llm.text": () => "writing",
  "llm.tool-input": (detail) => `writing ${detail ?? "tool"} call`,
  "tool.run": (detail) => `tool ${detail ?? ""}`.trim(),
  "snapshot.wait": () => "waiting for snapshots",
  "snapshot.track": () => "snapshot",
  "snapshot.patch": () => "snapshot patch",
  "snapshot.git": (detail) => `git ${detail ?? ""}`.trim(),
  "compaction.run": () => "compaction",
  "compaction.part": (detail) => `part ${detail ?? ""}`.trim(),
  "compaction.select": (detail) => `selecting ${detail ?? ""}`.trim(),
  "retry.wait": (detail) => `retry wait ${detail ?? ""}`.trim(),
  "permission.wait": (detail) => `waiting for permission ${detail ?? ""}`.trim(),
  "question.wait": () => "waiting for an answer",
  "pause.wait": () => "paused",
  "cancel.wait": () => "finishing the stopped turn",
  "sqlite.wait": () => "waiting for the database",
  "sqlite.query": (detail) => `sqlite ${detail ?? ""}`.trim(),
}

export function stageLabel(node: SessionStageNode) {
  const label = LABELS[node.name]
  if (label) return label(node.detail)
  return node.detail ? `${node.name} ${node.detail}` : node.name
}

/**
 * One line for the spinner row: the open work from outermost to innermost, then how long the innermost has run.
 * It fits `width` by dropping the outermost text first, so the part that says where a turn is stuck stays visible.
 */
export function formatStage(stage: SessionStage | undefined, now: number, width: number): string {
  const innermost = stage?.path.at(-1)
  if (!stage || !innermost || width <= 0) return ""
  // A blocked event loop is why the work looks slow: the work that held it is named, and keeps at least half the row.
  if (stage.blocked) {
    const block = ` · blocked ${formatDuration(Math.max(1, Math.round(stage.blocked.ms / 1000)))} by ${stage.blocked.by}`
    const main = formatStage({ path: stage.path, ...(stage.also && { also: stage.also }) }, now, Math.max(Math.ceil(width / 2), width - block.length))
    const room = width - main.length
    return room <= 1 ? main : main + (block.length <= room ? block : `${block.slice(0, room - 1)}…`)
  }
  const labels = stage.path.flatMap((node) => {
    const label = stageLabel(node)
    return label ? [label] : []
  })
  const elapsed = formatDuration(Math.floor((now - innermost.since) / 1000))
  const also = stage.also?.length ? ` +${stage.also.length}` : ""
  const suffix = `${elapsed ? ` ${elapsed}` : ""}${also}`
  const text = labels.join(" › ")
  const room = width - suffix.length
  if (room <= 1) return suffix.trimStart().slice(0, width)
  return (text.length <= room ? text : `…${text.slice(text.length - room + 1)}`) + suffix
}
