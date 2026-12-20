import type { Message, Part, ToolPart, UserMessage } from "@opencode-ai/sdk/v2"
import { LEADING_BLOCK } from "@opencode-ai/core/util/vibeterm-head"
import { humanDeliveryKind, isAutomatedVtCall, isTransportVtCall } from "../../util/content-class/deliveries"
import { fullProvenanceText, parseProvenanceBlock } from "../../util/vibeterm-provenance"

export function userKind(parts: readonly Part[]): "prompts" | "notices" {
  const texts = parts.filter((part) => part.type === "text" && !part.synthetic)
  return texts.length > 0 && texts.every((part) => part.type === "text" && part.ignored) ? "notices" : "prompts"
}

export type PromptKind = ReturnType<typeof userKind> | "forwarded_prompts" | "machine_prompts" | "question_answers"

export function promptKind(parts: readonly Part[], message?: Pick<UserMessage, "promptOrigin">): PromptKind {
  const notice = userKind(parts) === "notices"
  const first = parts.find((part) => part.type === "text" && !part.synthetic && (notice || !part.ignored))
  const delivery = first?.type === "text" ? openingDelivery(fullProvenanceText(first)) : undefined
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

function openingDelivery(text: string) {
  let body = text
  let delivery: { readonly call: string; readonly entries: NonNullable<ReturnType<typeof parseProvenanceBlock>> } | undefined
  while (true) {
    const block = LEADING_BLOCK.exec(body)?.[0]
    if (!block) break
    const entries = parseProvenanceBlock(block)
    if (!entries) break
    const found = entries.find((entry) => entry.key === "call" && entry.value.kind === "scalar") ??
      entries.find((entry) => entry.key === "source" && entry.value.kind === "scalar")
    if (found?.value.kind !== "scalar") break
    delivery = { call: found.value.value, entries }
    if (!isTransportVtCall(delivery.call)) break
    body = body.slice(block.length).trimStart().replace(/^---[ \t]*\r?\n\s*/, "")
  }
  return delivery
}

export function proseKind(message: Message, parts: readonly Part[], part?: Extract<Part, { type: "text" }>): "answers" | "notes" {
  if (message.role !== "assistant" || message.error || message.summary) return "notes"
  if (message.finish !== "stop" && message.finish !== "length") return "notes"
  const lastTool = parts.findLastIndex((item) => item.type === "tool")
  return lastTool < 0 || (part && parts.findIndex((item) => item.id === part.id) > lastTool) ? "answers" : "notes"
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
