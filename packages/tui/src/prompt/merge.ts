import { unwrap } from "solid-js/store"
import { displaySlice, promptOffsetWidth } from "./display"
import type { PromptInfo } from "./history"
import { freePlaceholder } from "./part"

export const FAILED_PROMPT_SEPARATOR = "\n\n--\n\n"

/** Where a draft that comes back goes when the composer holds other text. */
export type FailedPromptPlace = "above" | "below"

/**
 * Puts a prompt that failed to send above or below what was typed in the composer since, separated by a `--` line,
 * unless the composer already contains it. The result is always an ordinary message: a shell line of either gets its
 * `!` back, and a top text that `runs` as a command of the server gets a `--` line above it. Pasted and attached parts
 * of both keep their places: part offsets are display cells, so they move by the width of everything put before them.
 * A file of the lower text whose placeholder the upper one has too gets a free number. `caret` gives the place in the
 * merged text of a character offset in the current one.
 */
export function mergeFailedPrompt(
  failed: PromptInfo,
  current: PromptInfo,
  place: FailedPromptPlace = "above",
  runs: (text: string) => boolean = () => false,
) {
  const back = asTyped(trimmed(failed))
  const own = asTyped(current)
  const attached = (part: Part) =>
    part.type !== "file" || current.parts.some((other) => other.type === "file" && other.url === part.url)
  if (own.input.includes(back.input) && failed.parts.every(attached)) return
  const [upper, lower] = place === "above" ? [back, own] : [own, back]
  const lead = runs(upper.input) ? FAILED_PROMPT_SEPARATOR.trimStart() : ""
  const prefix = lead + upper.input + FAILED_PROMPT_SEPARATOR
  const below = renumbered(lower, upper.input)
  return {
    caret: (offset: number) =>
      place === "above" ? prefix.length + below.caret(offset + own.shift) : lead.length + offset + own.shift,
    prompt: {
      ...current,
      ...(current.mode && { mode: "normal" as const }),
      input: prefix + below.input,
      parts: [
        ...upper.parts.map((part) => moved(part, promptOffsetWidth(lead))),
        ...below.parts.map((part) => moved(part, promptOffsetWidth(prefix))),
      ],
    } satisfies PromptInfo,
  }
}

function trimmed(prompt: PromptInfo): PromptInfo {
  const input = prompt.input.trimEnd()
  const kept = promptOffsetWidth(input)
  return { ...prompt, input, parts: prompt.parts.filter((part) => (range(part)?.end ?? 0) <= kept) }
}

// The composer keeps a shell line without the `!` that began it. The composer's prompt is a store, whose proxies cannot
// be cloned.
function asTyped(prompt: PromptInfo) {
  const mark = prompt.mode === "shell" ? "!" : ""
  return {
    input: mark + prompt.input,
    shift: mark.length,
    parts: structuredClone(unwrap(prompt.parts)).map((part) => moved(part, mark.length)),
  }
}

type Part = PromptInfo["parts"][number]

const NUMBERED = /^\[(Image|PDF|File) \d+\]$/

function range(part: Part) {
  if (part.type === "agent") return part.source
  return part.source?.text
}

function moved(part: Part, by: number) {
  const span = range(part)
  if (span) {
    span.start += by
    span.end += by
  }
  return part
}

function renumbered({ input, parts }: Pick<PromptInfo, "input" | "parts">, above: string) {
  const grown: { end: number; by: number }[] = []
  for (const part of parts) {
    const span = part.type === "file" ? part.source?.text : undefined
    if (part.type !== "file" || !span || !above.includes(span.value)) continue
    const { start, end } = span
    // Only a numbered label can stand twice for two files; an `@file` mention is typed text. A stored position
    // can be off (a tab, or a paste expanded on submit), and cutting there would eat what was typed.
    if (!NUMBERED.test(span.value) || displaySlice(input, start, end) !== span.value) continue
    const value = freePlaceholder(above + input, part.mime)
    const by = promptOffsetWidth(value) - (end - start)
    const before = displaySlice(input, 0, start)
    grown.push({ end: before.length + span.value.length, by: value.length - span.value.length })
    input = before + value + displaySlice(input, end)
    for (const other of parts) if (other !== part && (range(other)?.start ?? 0) >= end) moved(other, by)
    span.value = value
    span.end = end + by
  }
  // Each label grew in the text the ones before it had left, so an offset goes through them in the same order.
  const caret = (offset: number) => grown.reduce((at, label) => (at >= label.end ? at + label.by : at), offset)
  return { input, parts, caret }
}
