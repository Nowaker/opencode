export * as TranscriptFilter from "./transcript-filter"

import type { Message, Part, ToolPart } from "@opencode-ai/sdk/v2"
import type { TuiConfig } from "../../config"
import { bashFileAction } from "../../util/file-output"
import { promptKind, proseKind, questionAnswers, toolOutput, userKind } from "./transcript-classifier"
export { activeReasoning, importantTool, promptKind, proseKind, questionAnswers, toolOutput, userKind } from "./transcript-classifier"

// What the session transcript shows, one entry kind per row of the transcript filter dialog, most
// important first. Ticked shows. Two kinds have a second level used while they are unticked:
// tool calls by tool name ("only show these", with "other" for the rest) and file actions by what
// they do.
export const Kinds = [
  { key: "prompts", label: "Prompts" },
  { key: "forwarded_prompts", label: "Forwarded prompts" },
  { key: "machine_prompts", label: "Machine prompts" },
  { key: "question_answers", label: "Human question answers" },
  { key: "answers", label: "Final answers" },
  { key: "questions", label: "Questions" },
  { key: "errors", label: "Errors" },
  { key: "notices", label: "Notices" },
  { key: "todos", label: "Todos" },
  { key: "subagents", label: "Subagents" },
  { key: "notes", label: "Progress notes" },
  { key: "file_actions", label: "File actions" },
  { key: "tools", label: "Tool calls" },
  { key: "tool_outputs", label: "Tool outputs" },
  { key: "thinking", label: "Thinking" },
  { key: "compaction", label: "Compaction markers" },
  { key: "footers", label: "Turn footers" },
] as const
export type Kind = (typeof Kinds)[number]["key"]

export const FileActions = [
  { key: "edits", label: "Edits, writes and patches" },
  { key: "reads", label: "Reads" },
  { key: "searches", label: "Searches" },
] as const
export type FileAction = (typeof FileActions)[number]["key"]

// `only` holds the second level's decisions by name; a name without one follows `other`.
export type Group = { shown: boolean; only: Readonly<Record<string, boolean>>; other: boolean }
export type Selection = Readonly<Record<Kind, Group>>

export type Entry = { kind: Kind; name?: string }

type KV = { get(key: string, fallback?: unknown): unknown; set?(key: string, value: unknown): void }
type Config = Pick<TuiConfig.Info, "transcript">

export const KVKey = "transcript_filter"
// Kinds that already had a toggle before this filter keep its kv.json key.
const legacyKeys: Partial<Record<Kind, string>> = {
  tools: "tool_details_visibility",
  footers: "assistant_metadata_visibility",
}
// "Hide tool details" hid these too, so until one is chosen on its own it follows that toggle.
const followsToolDetails: readonly Kind[] = ["file_actions", "todos", "questions", "subagents"]

const shown: Group = { shown: true, only: {}, other: false }

// Every group is a fresh copy, since a store holding the selection may change it in place.
export function resolve(config: Config, kv: KV): Selection {
  const stored = record(kv.get(KVKey))
  return Object.fromEntries(
    Kinds.map((kind) => {
      const inherited = kind.key === "forwarded_prompts" || kind.key === "machine_prompts" || kind.key === "question_answers"
      const group = configured(config, kind.key) ??
        (inherited && !Object.hasOwn(stored, kind.key) ? configured(config, "prompts") : undefined) ??
        saved(kv, record(stored[kind.key] ?? (inherited ? stored.prompts : undefined)), kind.key)
      return [kind.key, { shown: group.shown, other: group.other, only: { ...group.only } }]
    }),
  ) as Record<Kind, Group>
}

export function filtering(selection: Selection) {
  return Kinds.some((kind) => !selection[kind.key].shown)
}

export function shows(selection: Selection, entry: Entry) {
  const group = selection[entry.kind]
  if (group.shown) return true
  if (entry.name === undefined) return false
  return Object.hasOwn(group.only, entry.name) ? group.only[entry.name] : group.other
}

// A running call always shows, so the turn is never silent while it works, and a failed one also
// shows while errors do.
export function showsTool(selection: Selection, part: ToolPart, entry = toolEntry(part)) {
  if (part.state.status === "pending" || part.state.status === "running") return true
  if (shows(selection, entry)) return true
  return part.state.status === "error" && selection.errors.shown
}

export function toolEntry(part: ToolPart): Entry {
  if (part.tool === "question") return { kind: "questions" }
  if (part.tool === "todowrite" || part.tool === "todoread") return { kind: "todos" }
  if (part.tool === "task") return { kind: "subagents" }
  const action = fileAction(part)
  if (action) return { kind: "file_actions", name: action }
  return { kind: "tools", name: part.tool }
}

function fileAction(part: ToolPart): FileAction | undefined {
  if (part.tool === "read") return "reads"
  if (["edit", "write", "apply_patch", "multiedit", "patch"].includes(part.tool)) return "edits"
  if (["grep", "glob", "list"].includes(part.tool)) return "searches"
  if (part.tool !== "bash") return
  const command = part.state.input?.command
  const action = typeof command === "string" ? bashFileAction(command) : undefined
  if (action === "read") return "reads"
  if (action === "search") return "searches"
}

// The prompt opencode writes after an automatic compaction to resume the turn it interrupted. It is synthetic, so
// it reads as no prompt and no notice; the transcript shows it with the compaction it follows.
export function compactionContinue(parts: readonly Part[]) {
  return parts.flatMap((part) =>
    part.type === "text" && part.synthetic && part.metadata?.compaction_continue === true ? [part] : [],
  )[0]
}

export function finalAnswer(message: Message) {
  return message.role === "assistant" && !!message.finish && !["tool-calls", "unknown"].includes(message.finish)
}

// Whether anything loaded would be drawn, from the newest message back so the usual answer is quick.
export function anyShown(
  messages: readonly Message[],
  partsOf: (messageID: string) => readonly Part[],
  selection: Selection,
) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    const parts = partsOf(message.id)
    if (message.role === "user") {
      if (parts.some((part) => part.type === "text" && !part.synthetic) && selection[userKind(parts)].shown) return true
      if ((parts.some((part) => part.type === "compaction") || compactionContinue(parts)) && selection.compaction.shown)
        return true
      continue
    }
    if (!message.time.completed) return true
    if (selection.footers.shown) return true
    if (message.error && message.error.name !== "MessageAbortedError" && selection.errors.shown) return true
    const text = finalAnswer(message) ? selection.answers.shown : selection.notes.shown
    for (const part of parts) {
      if (part.type === "text" && part.text.trim() && text) return true
      if (part.type === "reasoning" && part.text.trim() && selection.thinking.shown) return true
      if (part.type === "tool" && showsTool(selection, part)) return true
    }
  }
  return false
}

export type Counts = {
  kinds: Record<Kind, number>
  tools: { name: string; count: number }[]
  files: Record<FileAction, number>
}

// Counted once when the dialog opens: every finished entry loaded, and tool calls by name, most
// used first.
export function count(messages: readonly Message[], partsOf: (messageID: string) => readonly Part[]): Counts {
  const kinds = Object.fromEntries(Kinds.map((kind) => [kind.key, 0])) as Record<Kind, number>
  const files = Object.fromEntries(FileActions.map((action) => [action.key, 0])) as Record<FileAction, number>
  const tools = new Map<string, number>()
  for (const message of messages) {
    const parts = partsOf(message.id)
    if (message.role === "user") {
      if (parts.some((part) => part.type === "text" && !part.synthetic)) {
        const kind = promptKind(parts, message)
        kinds[kind]++
        if (kind === "machine_prompts" && userKind(parts) === "notices") kinds.notices++
      }
      if (parts.some((part) => part.type === "compaction")) kinds.compaction++
      continue
    }
    if (message.time.completed) kinds.footers++
    if (message.error && message.error.name !== "MessageAbortedError") kinds.errors++
    for (const part of parts) {
      if (part.type === "text" && part.text.trim()) {
        const prose = proseKind(message, parts, part)
        if (prose) kinds[prose]++
      }
      if (part.type === "reasoning" && part.text.trim()) kinds.thinking++
      if (part.type !== "tool") continue
      if (questionAnswers(part)) kinds.question_answers++
      if (toolOutput(part)) kinds.tool_outputs++
      if (part.state.status === "error") kinds.errors++
      const entry = toolEntry(part)
      kinds[entry.kind]++
      if (entry.kind === "file_actions") files[entry.name as FileAction]++
      if (entry.kind === "tools") tools.set(entry.name!, (tools.get(entry.name!) ?? 0) + 1)
    }
  }
  return {
    kinds,
    files,
    tools: [...tools.entries()]
      .map(([name, count]) => ({ name, count }))
      .toSorted((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  }
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? { ...value } : {}
}

function saved(kv: KV, stored: Record<string, unknown>, kind: Kind): Group {
  const legacy = legacyKeys[kind]
  const fallback = followsToolDetails.includes(kind) ? kv.get("tool_details_visibility", true) : true
  return {
    shown: (legacy ? kv.get(legacy, true) : (stored.shown ?? fallback)) === true,
    only: Object.fromEntries(Object.entries(record(stored.only)).filter((entry): entry is [string, boolean] =>
      typeof entry[1] === "boolean",
    )),
    other: stored.other === true,
  }
}

function configured(config: Config, kind: Kind): Group | undefined {
  const values: Readonly<Partial<Record<Kind, boolean | readonly string[]>>> | undefined = config.transcript?.show
  const value = values?.[kind]
  if (value === undefined) return
  if (typeof value === "boolean") return value ? shown : { shown: false, only: {}, other: false }
  return { shown: false, only: Object.fromEntries(value.map((name) => [name, true])), other: false }
}
