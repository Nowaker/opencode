import type { Message, Part, ToolPart, UserMessage } from "@opencode-ai/sdk/v2"
import { humanDeliveryKind, isAutomatedVtCall } from "../../util/content-class/deliveries"
import { AutomaticInput } from "./automatic-input"
import { readPartProvenance } from "../../util/vibeterm-provenance"

// A user message is a notice when every text it shows is marked for the reader only, as Vibeterm's user_message is; it
// belongs with the compaction when only the automatic continuation after one wrote it; otherwise it is a prompt,
// whether a person typed it or opencode wrote it.
export function userKind(parts: readonly Part[]): "prompts" | "notices" | "compaction" {
  const texts = parts.filter((part) => part.type === "text" && !part.synthetic)
  if (texts.length === 0) return AutomaticInput.continuesCompaction(parts) ? "compaction" : "prompts"
  return texts.every((part) => part.type === "text" && part.ignored) ? "notices" : "prompts"
}

export type PromptKind = ReturnType<typeof userKind> | "forwarded_prompts" | "machine_prompts" | "question_answers"

export function promptKind(parts: readonly Part[], message?: Pick<UserMessage, "promptOrigin">): PromptKind {
  const user = userKind(parts)
  if (user === "compaction") return user
  if (!parts.some((part) => (part.type === "text" && !part.synthetic) || part.type === "file") && parts.some(AutomaticInput.isAutomatic))
    return "machine_prompts"
  const notice = user === "notices"
  const first = parts.find((part) => part.type === "text" && !part.synthetic && (notice || !part.ignored))
  const entries = first?.type === "text" ? readPartProvenance(first)?.entries : undefined
  const origin = entries?.find((entry) => entry.key === "call" && entry.value.kind === "scalar") ??
    entries?.find((entry) => entry.key === "source" && entry.value.kind === "scalar")
  const call = origin?.value.kind === "scalar" ? origin.value.value : undefined
  const delivery = entries && call ? { entries, call } : undefined
  if (notice) return delivery?.call === "vibeterm_user_message" ? "machine_prompts" : "notices"
  const human = delivery && humanDeliveryKind(delivery.call)
  if (!delivery || !human) {
    return message?.promptOrigin?.client === "oh-my-openagent" || (delivery && isAutomatedVtCall(delivery.call))
      ? "machine_prompts"
      : "prompts"
  }
  if (human === "answer") {
    const scalar = delivery.entries.find((entry) => entry.key === "answered_by")?.value
    const objects = delivery.entries.find((entry) => entry.key === "objects")?.value
    const answeredWhollyByAi = scalar?.kind === "scalar"
      ? scalar.value === "ai"
      : objects?.kind === "records" && objects.records.length > 0 &&
        objects.records.every((record) => record.some((pair) => pair.key === "answered_by" && pair.value === "ai"))
    return answeredWhollyByAi ? "machine_prompts" : "question_answers"
  }
  if (human === "paste" || (human === "typed" && delivery.call !== "voice")) return "forwarded_prompts"
  return "prompts"
}

export function proseKind(message: Message, parts: readonly Part[], part?: Extract<Part, { type: "text" }>): "answers" | "notes" | undefined {
  if (message.role !== "assistant") return "notes"
  const index = part ? parts.findIndex((item) => item.id === part.id) : -1
  if (index >= 0 && parts.slice(index + 1).some((item) =>
    item.type === "tool" || ((item.type === "text" || item.type === "reasoning") && item.text.trim()),
  )) return "notes"
  if (message.time.completed === undefined) return
  if (message.error || message.summary) return "notes"
  if (message.finish !== "stop" && message.finish !== "length") return "notes"
  const lastTool = parts.findLastIndex((item) => item.type === "tool")
  return lastTool < 0 || index > lastTool ? "answers" : "notes"
}

export function importantTool(tool: string): boolean {
  return tool === "question" || tool === "todowrite" || tool === "vibeterm_async_question" || tool === "vibeterm_ask_input"
}

export function activeReasoning(
  message: Message,
  part: Part,
  activity: { readonly current: boolean; readonly busy: boolean; readonly last: boolean },
): boolean {
  return message.role === "assistant" && !message.finish && message.time.completed === undefined &&
    activity.current && activity.busy && activity.last && part.type === "reasoning" && part.time.end === undefined
}

export function questionAnswers(part: ToolPart): string[][] | undefined {
  if (part.tool !== "question" || part.state.status !== "completed") return
  const answers: unknown = part.state.metadata?.answers
  if (!Array.isArray(answers) || !answers.length) return
  if (answers.every((row): row is string[] => Array.isArray(row) && row.every((value) => typeof value === "string")))
    return answers
}

export function toolOutput(part: ToolPart): string | undefined {
  if (part.tool === "question" || part.state.status !== "completed" || !part.state.output.trim()) return
  return part.state.output
}
