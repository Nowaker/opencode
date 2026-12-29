import { RenderableEvents, type Renderable, type RGBA, type TextChunk } from "@opentui/core"
import type { Theme } from "../theme"
import { toolInputColors } from "../theme/tool-code"
import { yamlRanges, yamlSegments } from "../util/message-blocks"

// A text block with more lines of YAML than this stays plain: it is data rather than text to read. A text block is a text
// part of an answer, or a stretch of a prompt between two formatted blocks.
const LINE_LIMIT = 200

const lineCount = (ranges: readonly { lines: number }[]) => ranges.reduce((sum, range) => sum + range.lines, 0)

// The YAML in a stretch of prose, colored as a tool's input block is. `chunks` are the text as drawn, `source` is what
// was written. Only colors change, and only of plain text: links, inline code and emphasis keep their own.
export function colorYaml(chunks: TextChunk[], source: string, theme: Theme, ranges = yamlRanges(source)) {
  if (ranges.length === 0 || lineCount(ranges) > LINE_LIMIT) return chunks
  // Hidden markup shortens a line but never joins two, so a line of the source is the same line on screen.
  const lines = chunks
    .map((chunk) => chunk.text)
    .join("")
    .split("\n")
  if (lines.length !== source.split("\n").length) return chunks
  const starts: number[] = [0]
  for (const line of lines) starts.push(starts[starts.length - 1] + line.length + 1)
  const colors = toolInputColors(theme)
  const spans = ranges.flatMap((range) => {
    const ends = { at: starts[range.line] }
    return yamlSegments(lines.slice(range.line, range.line + range.lines).join("\n")).map((segment) => {
      const from = ends.at
      ends.at += segment.text.length
      return { from, to: ends.at, fg: colors[segment.kind] }
    })
  })

  // Chunks and spans are both in the order of the text, so one walk over them cuts the chunks at the spans.
  const result: TextChunk[] = []
  let at = 0
  let next = 0
  for (const chunk of chunks) {
    const start = at
    const end = start + chunk.text.length
    if (chunk.link || chunk.attributes || !plain(chunk.fg, theme)) {
      result.push(chunk)
      at = end
      continue
    }
    while (at < end) {
      while (spans[next] && spans[next].to <= at) next++
      const span = spans[next]
      const inside = span !== undefined && span.from <= at
      const to = Math.min(end, inside ? span.to : (span?.from ?? end))
      result.push({ ...chunk, text: chunk.text.slice(at - start, to - start), ...(inside ? { fg: span.fg } : {}) })
      at = to
    }
  }
  return result
}

// `colorYaml` for a text part of an answer, which is drawn paragraph by paragraph: the limit counts them together.
// `redraw` is called when the part passes the limit, or comes back under it, since that changes blocks already drawn.
export function answerYaml(redraw: () => void) {
  const counts = new WeakMap<Renderable, number>()
  let total = 0
  let over = false
  return (chunks: TextChunk[], source: string, theme: Theme, block: Renderable) => {
    // A paragraph replaced while its colors were still being worked out.
    if (block.isDestroyed) return chunks
    const ranges = yamlRanges(source)
    const known = counts.get(block)
    const count = lineCount(ranges)
    if (known === undefined)
      block.once(RenderableEvents.DESTROYED, () => {
        total -= counts.get(block) ?? 0
      })
    counts.set(block, count)
    total += count - (known ?? 0)
    if (total > LINE_LIMIT !== over) {
      over = !over
      queueMicrotask(redraw)
    }
    return over ? chunks : colorYaml(chunks, source, theme, ranges)
  }
}

const plain = (fg: RGBA | undefined, theme: Theme) => !fg || fg.equals(theme.text) || fg.equals(theme.markdownText)
