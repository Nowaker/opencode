import { unwrap } from "solid-js/store"
import { displaySlice, promptOffsetWidth } from "./display"
import type { PromptInfo } from "./history"
import { freePlaceholder } from "./part"

export const FAILED_PROMPT_SEPARATOR = "\n\n--\n\n"

/**
 * Puts a prompt that failed to send above what was typed in the composer since, separated by a `--` line,
 * unless the composer already contains it. Pasted and attached parts of both keep their places: part offsets
 * are display cells, so the current prompt's parts move by the width of everything put before them. A file of
 * the current prompt whose placeholder the failed one has too gets a free number. `shift` is the distance of the
 * current prompt in characters, for moving the caret.
 */
export function mergeFailedPrompt(failed: PromptInfo, current: PromptInfo) {
  const text = failed.input.trimEnd()
  const attached = (part: Part) =>
    part.type !== "file" || current.parts.some((other) => other.type === "file" && other.url === part.url)
  if (current.input.includes(text) && failed.parts.every(attached)) return
  const prefix = text + FAILED_PROMPT_SEPARATOR
  const width = promptOffsetWidth(prefix)
  const kept = promptOffsetWidth(text)
  const below = renumbered(current, text)
  return {
    shift: prefix.length,
    prompt: {
      ...current,
      input: prefix + below.input,
      parts: [
        ...failed.parts.filter((part) => (range(part)?.end ?? 0) <= kept),
        ...below.parts.map((part) => moved(part, width)),
      ],
    } satisfies PromptInfo,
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

// The composer's prompt is a store, whose proxies cannot be cloned.
function renumbered(prompt: PromptInfo, above: string) {
  const parts = structuredClone(unwrap(prompt.parts))
  let input = prompt.input
  for (const part of parts) {
    const span = part.type === "file" ? part.source?.text : undefined
    if (part.type !== "file" || !span || !above.includes(span.value)) continue
    const { start, end } = span
    // Only a numbered label can stand twice for two files; an `@file` mention is typed text. A stored position
    // can be off (a tab, or a paste expanded on submit), and cutting there would eat what was typed.
    if (!NUMBERED.test(span.value) || displaySlice(input, start, end) !== span.value) continue
    const value = freePlaceholder(above + input, part.mime)
    const by = promptOffsetWidth(value) - (end - start)
    input = displaySlice(input, 0, start) + value + displaySlice(input, end)
    for (const other of parts) if (other !== part && (range(other)?.start ?? 0) >= end) moved(other, by)
    span.value = value
    span.end = end + by
  }
  return { input, parts }
}
