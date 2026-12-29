export function collapseToolOutput(output: string, maxLines: number, maxChars: number) {
  const result = toolOutputPreview(output, maxLines, maxChars)
  return { output: result.output, overflow: result.overflow }
}

type SourceSlice = { sourceStart: number; shownStart: number; length: number }
type ToolOutputPreview = {
  output: string
  overflow: boolean
  preview: { kind: "full" } | { kind: "clipped"; slices: SourceSlice[] }
}

/** How many lines of `output` its preview does not show whole. */
export function hiddenLines(output: string, preview: ToolOutputPreview["preview"]) {
  if (preview.kind === "full") return 0
  const position = { at: 0 }
  return output.split("\n").filter((line) => {
    const start = position.at
    const end = start + line.length
    position.at = end + 1
    return !preview.slices.some((slice) => slice.sourceStart <= start && slice.sourceStart + slice.length >= end)
  }).length
}

export function toolOutputPreview(output: string, maxLines: number, maxChars: number, tail = false, head = 0) {
  if (maxLines === 0) return clipped("", [], output.length > 0)
  return previewOutput(output, { maxLines, maxChars, tail, head })
}

function clipped(output: string, slices: SourceSlice[], overflow = true): ToolOutputPreview {
  return { output, overflow, preview: { kind: "clipped", slices: slices.filter((slice) => slice.length > 0) } }
}

function previewOutput(
  output: string,
  { maxLines, maxChars, tail, head }: { maxLines: number; maxChars: number; tail: boolean; head: number },
): ToolOutputPreview {
  const lines = output.split("\n")
  if (lines.length <= maxLines && Array.from(output).length <= maxChars) {
    return { output, overflow: false, preview: { kind: "full" } }
  }

  if (!tail) {
    const kept = lines.slice(0, maxLines)
    const prefix = kept.join("\n")
    const chars = Array.from(prefix)
    const short = chars.length > maxChars
    const shown = short ? chars.slice(0, Math.max(0, maxChars - 1)).join("") : prefix
    return clipped(shown + (short || kept.length === 0 ? "…" : "\n…"), [
      { sourceStart: 0, shownStart: 0, length: shown.length },
    ])
  }

  const first = Math.min(head, maxLines - 2)
  const last = maxLines - first - 1
  if (first >= 1 && lines.length > first + last) {
    const lineChars = Math.max(1, Math.floor(maxChars / maxLines))
    const top = Array.from(lines.slice(0, first).join("\n"))
    const short = top.length > first * lineChars
    const prefix = (short ? top.slice(0, first * lineChars - 1) : top).join("")
    const hidden = lines.length - first - last
    const beforeSuffix = `${prefix}${short ? "…" : ""}\n(${hidden} more ${hidden === 1 ? "line" : "lines"})\n`
    const suffix = Array.from(lines.slice(-last).join("\n")).slice(-last * lineChars).join("")
    return clipped(beforeSuffix + suffix, [
      { sourceStart: 0, shownStart: 0, length: prefix.length },
      { sourceStart: output.length - suffix.length, shownStart: beforeSuffix.length, length: suffix.length },
    ])
  }

  const count = Math.max(1, lines.length - Math.max(0, maxLines - 1))
  const label = `(${count} earlier ${count === 1 ? "line" : "lines"})`
  const available = maxChars - Array.from(label).length - 1
  if (maxLines <= 1 || available <= 0) return clipped(label, [])
  const suffix = Array.from(lines.slice(-(maxLines - 1)).join("\n")).slice(-available).join("")
  return clipped(`${label}\n${suffix}`, [
    { sourceStart: output.length - suffix.length, shownStart: label.length + 1, length: suffix.length },
  ])
}

export function collapseTail(output: string, maxLines: number, maxChars: number) {
  return previewOutput(output, { maxLines, maxChars, tail: true, head: 0 }).output
}

// The fork's head-and-tail preview on top of `collapseTail`: the first `head` lines, a `(N more lines)`
// marker and the last lines, `maxLines` rows in all, each part capped at its lines' share of
// `maxChars`. At least one last line shows. Without room for a head, or with no whole line to hide
// (only long lines), it is `collapseTail` itself.
export function collapseHeadTail(output: string, head: number, maxLines: number, maxChars: number) {
  return previewOutput(output, { maxLines, maxChars, tail: true, head }).output
}
