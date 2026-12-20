import { TextAttributes, type RGBA, type TextChunk } from "@opentui/core"
import type { FindRange } from "./find-matcher"

type Colors = { readonly fg: RGBA; readonly bg: RGBA }

// Ranges are half-open UTF-16 offsets into the joined text, ordered by start.
// Use exact boundaries even within a grapheme: expanding would color non-matching text.
export function highlightFindChunks(
  chunks: TextChunk[],
  ranges: readonly FindRange[],
  active: FindRange | undefined,
  palette: { readonly passive: Colors; readonly active: Colors },
): TextChunk[] {
  if (ranges.length === 0) return chunks

  const hits: { start: number; end: number }[] = []
  for (const range of ranges) {
    if (range.end <= range.start) continue
    const previous = hits[hits.length - 1]
    if (previous && range.start < previous.end) {
      previous.end = Math.max(previous.end, range.end)
      continue
    }
    hits.push({ ...range })
  }

  const out: TextChunk[] = []
  let changed = false
  let index = 0
  let start = 0
  for (const chunk of chunks) {
    const end = start + chunk.text.length
    let at = start
    if (at === end) out.push(chunk)
    while (at < end) {
      const hit = hits[index]
      if (hit && hit.end <= at) {
        index++
        continue
      }
      if (!hit || at < hit.start) {
        const next = hit ? Math.min(end, hit.start) : end
        out.push(at === start && next === end ? chunk : { ...chunk, text: chunk.text.slice(at - start, next - start) })
        at = next
        continue
      }

      const current = active && active.start <= at && at < active.end
      const boundary = current ? active.end : active && at < active.start ? active.start : hit.end
      const next = Math.min(end, hit.end, boundary)
      out.push({
        ...chunk,
        text: chunk.text.slice(at - start, next - start),
        ...(current ? palette.active : palette.passive),
        ...(current ? { attributes: (chunk.attributes ?? 0) | TextAttributes.BOLD } : {}),
      })
      changed = true
      at = next
    }
    start = end
  }
  return changed ? out : chunks
}
