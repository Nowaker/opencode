import { displaySlice, promptOffsetWidth } from "./display"
import type { PromptInfo } from "./history"

export type PromptPart = PromptInfo["parts"][number]

export function stripPromptPartIDs<Part extends { id: string; messageID: string; sessionID: string }>(part: Part) {
  const { id: _id, messageID: _messageID, sessionID: _sessionID, ...rest } = part
  return rest
}

/** The first `[Image 1]`, `[PDF 1]` or `[File 1]` that the prompt's text does not hold yet. */
export function freePlaceholder(input: string, mime: string) {
  const kind = mime.startsWith("image/") ? "Image" : mime === "application/pdf" ? "PDF" : "File"
  let number = 1
  while (input.includes(`[${kind} ${number}]`)) number++
  return `[${kind} ${number}]`
}

export function expandPastedTextPlaceholders(text: string, parts: readonly unknown[]) {
  return parts.reduce<string>((result, part) => {
    if (!isPastedTextPart(part)) return result
    return result.replace(part.source.text.value, () => part.text)
  }, text)
}

function isPastedTextPart(part: unknown): part is { type: "text"; text: string; source: { text: { value: string } } } {
  if (!part || typeof part !== "object" || !("type" in part) || part.type !== "text") return false
  if (!("text" in part) || typeof part.text !== "string" || !("source" in part)) return false
  const source = part.source
  if (!source || typeof source !== "object" || !("text" in source)) return false
  const text = source.text
  return Boolean(text && typeof text === "object" && "value" in text && typeof text.value === "string")
}

export function expandTrackedPastedText(text: string, ranges: { start: number; end: number; text: string }[]) {
  return ranges
    .slice()
    .sort((a, b) => b.start - a.start)
    .reduce((result, part) => displaySlice(result, 0, part.start) + part.text + displaySlice(result, part.end), text)
}

/** What stands for the part in the prompt's text, and where. */
export function labelOf(part: PromptPart) {
  if (part.type === "agent") return part.source
  return part.source?.text
}

/** The part at its label's place in `text`, which no other part gets then, or nothing when no label is left for it. */
export function placePart<P extends PromptPart>(part: P, text: string, taken: Set<number>): P | undefined {
  const label = labelOf(part)
  const at = label?.value ? placeOf(label, text, taken) : -1
  if (!label || at === -1) return
  taken.add(at)
  const start = promptOffsetWidth(text.slice(0, at))
  const moved = { ...label, start, end: start + promptOffsetWidth(label.value) }
  return { ...part, source: part.type === "agent" ? moved : { ...part.source, text: moved } }
}

/** The parts of a prompt whose text was edited elsewhere: those whose label is still there, and those that never had one. */
export function placeParts(parts: readonly PromptPart[], text: string) {
  const taken = new Set<number>()
  return parts.flatMap((part) => (labelOf(part)?.value ? (placePart(part, text, taken) ?? []) : [part]))
}

// Where a file's label stands in the text: at its stored position when it is there, else the next place after it that no
// other part has, as an expanded paste moves a label to the right, else the first such place.
function placeOf(label: { start: number; end: number; value: string }, text: string, taken: ReadonlySet<number>) {
  const stored = displaySlice(text, 0, label.start).length
  if (!taken.has(stored) && text.startsWith(label.value, stored)) return stored
  const next = (from: number) => {
    let at = text.indexOf(label.value, from)
    while (at !== -1 && (taken.has(at) || continues(label.value, text, at))) at = text.indexOf(label.value, at + 1)
    return at
  }
  const after = next(stored)
  return after === -1 ? next(0) : after
}

// Whether the mention found here is only the start of a longer one, as `@a.ts` is in `@a.tsx`.
function continues(value: string, text: string, at: number) {
  return value.startsWith("@") && /^(?:[\w/\\#[(@$+-]|\.\w)/.test(text.slice(at + value.length, at + value.length + 2))
}
