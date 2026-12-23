import type { ToolPart } from "@opencode-ai/sdk/v2"
import stripAnsi from "strip-ansi"
import { readDisplay } from "../../util/file-output"
import { genericOutputIsData } from "../../util/generic-output"
import { formatToolInput, inlineToolInput, nestedToolInput } from "../../util/tool-input"
import { JSON_AS_YAML, outputLanguage, parseOutputJson } from "../../util/tool-output"

export type ToolBodyDisplay = (
  | { readonly kind: "shell" | "read" | "grep"; readonly output: boolean }
  | { readonly kind: "write" | "other" }
  | {
      readonly kind: "generic"
      readonly input: "inline" | "yaml"
      readonly output: boolean
      readonly syntax?: Record<string, string>
    }
) & { readonly error?: "inline" | "block" }

export type ToolBodySource = {
  readonly key: string
  readonly kind: "tool-input" | "tool-output" | "tool-error"
  readonly ordinal: 0 | 1 | 2
  readonly leaf?: number
  readonly text: string
  readonly written?: string
}

export function toolBodySources(part: ToolPart, display: ToolBodyDisplay): ToolBodySource[] {
  const state = part.state
  const current = state.status !== "completed" || !state.time.compacted
  const metadata = state.status !== "pending" && current ? state.metadata : undefined
  const completed = state.status === "completed" && current ? state.output : undefined
  const input = state.input ?? {}
  const leaves: ToolBodySource[] = []

  if (display.kind === "shell") {
    if (typeof input.command === "string" && input.command) {
      leaves.push({ key: `${part.id}:input`, kind: "tool-input", ordinal: 0, text: input.command })
    }
    if (display.output && typeof metadata?.output === "string") {
      const text = stripAnsi(metadata.output.trim())
      if (text) leaves.push({ key: `${part.id}:output`, kind: "tool-output", ordinal: 1, text })
    }
  }
  if (display.kind === "write" && current && (state.status === "running" || metadata?.diagnostics !== undefined)) {
    if (typeof input.content === "string" && input.content) {
      leaves.push({ key: `${part.id}:input`, kind: "tool-input", ordinal: 0, text: input.content })
    }
  }
  if (display.kind === "generic") {
    const text = display.input === "yaml" ? yamlText(input) : inlineToolInput(input)
    if (text) leaves.push({ key: `${part.id}:input`, kind: "tool-input", ordinal: 0, text })
    // What the one-line form leaves out opens beneath it when Find stops there.
    const nested = display.input === "inline" ? nestedToolInput(input) : undefined
    if (nested) leaves.push({ key: `${part.id}:input.nested`, kind: "tool-input", ordinal: 0, leaf: 1, text: yamlText(nested) })
    const body = display.output && completed ? genericBody(part.tool, completed, display) : undefined
    if (body) leaves.push({ key: `${part.id}:output`, kind: "tool-output", ordinal: 1, ...body })
  }
  if ((display.kind === "read" || display.kind === "grep") && display.output && completed?.trim()) {
    const text = display.kind === "read" ? readDisplay(completed) : completed.trim()
    if (text) leaves.push({ key: `${part.id}:output`, kind: "tool-output", ordinal: 1, text })
  }
  if (state.status === "error" && state.error && display.error) {
    const denied = ["QuestionRejectedError", "rejected permission", "specified a rule", "user dismissed"].some(
      (label) => state.error.includes(label),
    )
    if (display.error === "block" || !denied) {
      leaves.push({ key: `${part.id}:error`, kind: "tool-error", ordinal: 2, text: state.error })
    }
  }
  return leaves
}

function genericBody(tool: string, written: string, display: Extract<ToolBodyDisplay, { kind: "generic" }>) {
  const text = written.trim()
  if (!text) return
  const language = outputLanguage(display.syntax, tool, text)
  if (language === JSON_AS_YAML) {
    const value = parseOutputJson(text)
    if (value !== undefined) return { text: yamlText(value) }
  }
  if (language || genericOutputIsData(text)) return { text }
  return { text, written }
}

function yamlText(value: unknown) {
  return formatToolInput(value).rows.map((row) => row.map((segment) => segment.text).join("")).join("\n")
}
