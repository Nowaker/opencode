import type { TextBufferRenderable } from "@opentui/core"

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/** Maps a UTF-16 offset in plainText to an unscrolled layout row, not a screen row. */
export function findMatchRow(renderable: TextBufferRenderable, start: number): number | undefined {
  if (renderable.truncate || renderable.width <= 0) return
  const text = renderable.plainText
  if (!Number.isInteger(start) || start < 0 || start >= text.length || text[start] === "\n") return

  const prefix = text.slice(0, start).split("\n")
  const source = prefix.length - 1
  const offset = prefix[source].length
  const end = text.indexOf("\n", start)
  const line = text.slice(start - offset, end === -1 ? text.length : end)
  const cluster = graphemes.segment(line).containing(offset)
  if (!cluster) return

  // OpenTUI's text buffer gives tabs two cells, independent of the preceding column.
  const column = Bun.stringWidth(line.slice(0, cluster.index).replaceAll("\t", "  "))
  const info = renderable.lineInfo
  for (let row = info.lineSources.lastIndexOf(source); row >= 0 && info.lineSources[row] === source; row--) {
    const first = info.lineStartCols[row - info.lineWraps[row]]
    const relative = info.lineStartCols[row] - first
    if (column < relative) continue
    return column < relative + info.lineWidthCols[row] ? row : undefined
  }
}
