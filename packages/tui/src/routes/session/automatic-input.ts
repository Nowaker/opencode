export * as AutomaticInput from "./automatic-input"

import { isCompactionContinuation, omoDirective, type OmoDirective } from "@opencode-ai/core/v1/derived-input"
import { createSignal } from "solid-js"
import type { Part, TextPart } from "@opencode-ai/sdk/v2"

// Text that opencode, a plugin or a tool wrote into a user message rather than a person: synthetic, so its author is
// not the user, yet the model reads it like the rest of the prompt because it is not ignored and not blank. An
// approved-action receipt is the owner's record, drawn as it always was, so it never counts as automatic input.
export function isAutomatic(part: Part): part is TextPart {
  return (
    part.type === "text" &&
    !!part.synthetic &&
    !part.ignored &&
    part.text.trim() !== "" &&
    part.metadata?.vibetermApprovedAction === undefined
  )
}

// Whether nobody asked for the message: it holds automatic input and neither a typed text nor an attached file. Such a
// message is no prompt to queue, take back or send.
export function automaticOnly(parts: readonly Part[]) {
  return parts.some(isAutomatic) && !parts.some((part) => part.type === "file" || (part.type === "text" && !part.synthetic))
}

const DIRECTIVES: Record<OmoDirective, string> = {
  "todo-continuation": "to-do reminder",
  "boulder-continuation": "work plan reminder",
  "boulder-completion": "work plan completion notice",
  "compaction-recovery": "agent recovery after compaction",
  "goal-continuation": "goal reminder",
  "ralph-loop": "loop reminder",
  "runtime-fallback": "model fallback retry",
  continuation: "reminder",
}

// What wrote an automatic part, from a marker its producer stored on it. A part without one is shown without a source.
export function source(part: TextPart) {
  const directive = omoDirective(part)
  if (directive) return `${DIRECTIVES[directive]} from Oh My OpenAgent`
  if (isCompactionContinuation(part)) return "after compaction"
  if (part.metadata?.backgroundTaskResult !== undefined) return "background task result"
}

export type Segment = { automatic: boolean; id: string; text: string; sources: string[] }

// The texts a user message shows, in the order they were stored, with neighbours of the same author joined. `lead`
// replaces the first typed text, as the Vibeterm section takes its blocks off it.
export function segments(parts: readonly Part[], lead?: string) {
  const typed = parts.find((part) => part.type === "text" && !part.synthetic)
  return parts.reduce<Segment[]>((list, part) => {
    if (part.type !== "text") return list
    if (part.synthetic && !isAutomatic(part)) return list
    const automatic = !!part.synthetic
    const text = part === typed && lead !== undefined ? lead : part.text
    if (!text) return list
    const found = automatic ? source(part) : undefined
    const last = list.at(-1)
    if (last?.automatic === automatic) {
      last.text = `${last.text}\n\n${text}`
      if (found && !last.sources.includes(found)) last.sources.push(found)
      return list
    }
    list.push({ automatic, id: part.id, text, sources: found ? [found] : [] })
    return list
  }, [])
}

// A message only opencode wrote to resume the turn an automatic compaction interrupted. It shows with the compaction.
export function continuesCompaction(parts: readonly Part[]) {
  return holdsOnly(parts, isCompactionContinuation)
}

// A message only a compaction or OMO wrote to go on with earlier work, on the agent and model of that work.
export function followsUp(parts: readonly Part[]) {
  return holdsOnly(parts, (part) => isCompactionContinuation(part) || omoDirective(part) !== undefined)
}

function holdsOnly(parts: readonly Part[], accept: (part: TextPart) => boolean) {
  const automatic = parts.filter(isAutomatic)
  return automatic.length > 0 && automatic.every(accept) && !parts.some((part) => part.type === "text" && !part.synthetic)
}

export function typedText(parts: readonly Part[]) {
  return parts.flatMap((part) => (part.type === "text" && !part.synthetic ? [part.text] : [])).join("")
}

// What a message holds as text for someone to copy: what was typed, or, when nobody asked for the message, the
// automatic input exactly as the model read it.
export function copyText(parts: readonly Part[]) {
  if (!automaticOnly(parts)) return typedText(parts)
  return parts
    .filter(isAutomatic)
    .map((part) => part.text)
    .join("\n\n")
}

const SHORT_LINES = 6
const SHORT_CHARACTERS = 600
const PREVIEW_LINES = 3
const PREVIEW_CHARACTERS = 300

// How a collapsed automatic text starts, or nothing when it is short enough to show whole. The preview is the text's
// own first lines, cut at a line or, for one long line, at a character; `rest` says what expanding adds.
export function preview(text: string) {
  const lines = text.split("\n")
  if (lines.length <= SHORT_LINES && text.length <= SHORT_CHARACTERS) return
  const head = lines.slice(0, PREVIEW_LINES).join("\n")
  if (head.length > PREVIEW_CHARACTERS)
    return { text: `${head.slice(0, PREVIEW_CHARACTERS)}…`, rest: `${text.length} characters in full` }
  const more = lines.length - PREVIEW_LINES
  return { text: head, rest: `${more} more ${more === 1 ? "line" : "lines"}` }
}

// What the session-wide toggle last chose, and the texts opened or closed one at a time since, by segment ID. They
// last until opencode exits.
const [all, setAll] = createSignal(false)
const [overrides, setOverrides] = createSignal<Record<string, boolean>>({})

export const expandedAll = all

export function expanded(id: string) {
  return overrides()[id] ?? all()
}

export function setExpanded(ids: readonly string[], open: boolean) {
  setOverrides((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, open])) }))
}

export function toggleAll() {
  setOverrides({})
  setAll((prev) => !prev)
}

// The automatic texts of a message long enough to collapse, by segment ID.
export function collapsible(parts: readonly Part[]) {
  return segments(parts).flatMap((segment) => (segment.automatic && preview(segment.text) ? [segment.id] : []))
}
