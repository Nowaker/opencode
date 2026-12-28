import type { RGBA, TextChunk } from "@opentui/core"
import type { Theme } from "../theme"
import { toolInputColors } from "../theme/tool-code"
import { yamlRanges, yamlSegments } from "../util/message-blocks"

// The YAML in a block of markdown prose, colored as a tool's input block is. `chunks` are the block as drawn, `source`
// is its markdown. Only colors change, and only of plain text: links, inline code and emphasis keep their own.
export function colorYaml(chunks: TextChunk[], source: string, theme: Theme) {
  const ranges = yamlRanges(source)
  if (ranges.length === 0) return chunks
  const text = chunks.map((chunk) => chunk.text).join("")
  // Hidden markup shortens a line but never joins two, so a line of the source is the same line on screen.
  const lines = text.split("\n")
  if (lines.length !== source.split("\n").length) return chunks
  const starts = lines.reduce<number[]>((all, line) => [...all, all[all.length - 1] + line.length + 1], [0])
  const lineAt = (offset: number) => source.slice(0, offset).split("\n").length - 1
  const colors = toolInputColors(theme)
  const spans = ranges.flatMap((range) => {
    const start = starts[lineAt(range.start)]
    const body = text.slice(start, starts[lineAt(range.end) + 1] - 1)
    const ends = { at: start }
    return yamlSegments(body).map((segment) => {
      const from = ends.at
      ends.at += segment.text.length
      return { from, to: ends.at, fg: colors[segment.kind] }
    })
  })
  const position = { at: 0 }
  return chunks.flatMap((chunk) => {
    const from = position.at
    const to = from + chunk.text.length
    position.at = to
    if (chunk.link || chunk.attributes || !plain(chunk.fg, theme)) return [chunk]
    const inside = spans.filter((span) => span.from < to && span.to > from)
    if (inside.length === 0) return [chunk]
    const cuts = [...new Set([from, to, ...inside.flatMap((span) => [span.from, span.to])])]
      .filter((cut) => cut >= from && cut <= to)
      .toSorted((a, b) => a - b)
    return cuts.slice(1).map((end, index) => {
      const start = cuts[index]
      const span = inside.find((item) => item.from <= start && item.to >= end)
      return { ...chunk, text: chunk.text.slice(start - from, end - from), ...(span ? { fg: span.fg } : {}) }
    })
  })
}

const plain = (fg: RGBA | undefined, theme: Theme) => !fg || fg.equals(theme.text) || fg.equals(theme.markdownText)
