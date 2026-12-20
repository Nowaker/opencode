import {
  resolveRenderLib,
  type TextBufferRenderable,
  type TextChunk,
  type TextTableDecorationCell,
  type TextTableRenderable,
} from "@opentui/core"

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

type DecorationBase = {
  readonly plainText: string
  readonly chunks: readonly TextChunk[]
}

/** Read the last settled display projection, not Code's temporary parser input. */
export function textDecoration(target: TextBufferRenderable): DecorationBase | undefined {
  if (target.isDestroyed) return
  const chunks = target.decorationBase
  if (chunks) return { plainText: target.plainText, chunks }
}

/** Prepare this leaf even if it has not been drawn; does not prepare a Markdown container's children. */
export async function prepareTextDecoration(target: TextBufferRenderable): Promise<DecorationBase | undefined> {
  if (target.isDestroyed) return
  await target.prepareDecorationBase()
  return textDecoration(target)
}

export function setTextDecoration(
  target: TextBufferRenderable,
  transform?: (base: DecorationBase) => readonly TextChunk[] | undefined,
): void {
  if (target.isDestroyed) return
  target.setTextDecoration(
    transform && ((chunks) => {
      const plainText = target.plainText
      return decorationChunks(plainText, chunks, transform({ plainText, chunks }))
    }),
  )
}

export function tableDecoration(table: TextTableRenderable): TextTableDecorationCell[] {
  return table.isDestroyed ? [] : Array.from(table.decorationCells())
}

export function setTableDecoration(
  table: TextTableRenderable,
  transform?: (cell: TextTableDecorationCell) => readonly TextChunk[] | undefined,
): void {
  table.setCellDecoration(
    transform && ((cell) => {
      const decorated = decorationChunks(cell.text, cell.chunks, transform(cell))
      if (decorated && linkRanges(decorated) === linkRanges(cell.chunks)) return decorated
    }),
  )
}

/** Maps a UTF-16 offset in the settled cell to a table-local raster row. */
export function tableDecorationRow(
  table: TextTableRenderable,
  cell: Pick<TextTableDecorationCell, "row" | "column">,
  start: number,
  expectedText?: string,
): number | undefined {
  const layout = table.getDecorationCellLayout(cell.row, cell.column)
  if (!layout || (expectedText !== undefined && layout.text !== expectedText)) return
  if (!Number.isInteger(start) || start < 0 || start >= layout.text.length || layout.text[start] === "\n") return

  const prefix = layout.text.slice(0, start).split("\n")
  const source = prefix.length - 1
  const lineStart = start - prefix[source].length
  const end = layout.text.indexOf("\n", start)
  const line = layout.text.slice(lineStart, end === -1 ? layout.text.length : end)
  const cluster = graphemes.segment(line).containing(start - lineStart)
  if (!cluster) return
  const lib = resolveRenderLib()
  const encoded = cluster.index > 0 ? lib.encodeUnicode(line.slice(0, cluster.index), layout.widthMethod) : undefined
  if (encoded === null) return
  const column = encoded?.data.reduce((width, glyph) => width + glyph.width, 0) ?? 0
  if (encoded) lib.freeUnicode(encoded)
  const info = layout.lineInfo
  for (let row = info.lineSources.lastIndexOf(source); row >= 0 && info.lineSources[row] === source; row--) {
    const relative = info.lineStartCols[row] - info.lineStartCols[row - info.lineWraps[row]]
    if (column < relative) continue
    if (column < relative + Math.min(layout.width, info.lineWidthCols[row])) return layout.top + row
    return
  }
}

function decorationChunks(text: string, base: readonly TextChunk[], decorated: readonly TextChunk[] | undefined) {
  if (!decorated || decorated === base || decorated.map((chunk) => chunk.text).join("") !== text) return
  // OpenTUI encodes runs separately. A split surrogate would replace one glyph with two U+FFFDs.
  if (decorated.some((chunk) => /[\uD800-\uDFFF]/u.test(chunk.text))) return
  return [...decorated]
}

function linkRanges(chunks: readonly TextChunk[]) {
  const ranges: { start: number; end: number; url: string }[] = []
  let start = 0
  for (const chunk of chunks) {
    const end = start + chunk.text.length
    if (chunk.link && start < end) {
      const previous = ranges.at(-1)
      if (previous?.url === chunk.link.url && previous.end === start) previous.end = end
      else ranges.push({ start, end, url: chunk.link.url })
    }
    start = end
  }
  return JSON.stringify(ranges)
}
