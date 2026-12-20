type FindRange = { readonly start: number; readonly end: number }

type PreviewSlice = {
  readonly sourceStart: number
  readonly shownStart: number
  readonly length: number
}

export type FindPreview =
  | { readonly kind: "full" }
  | { readonly kind: "clipped"; readonly slices: readonly PreviewSlice[] }
  | { readonly kind: "unknown" }

// All offsets are UTF-16. The clipper supplies ordered, disjoint slices copied from the same
// formatted leaf that was searched. Synthetic separators and labels belong to no slice.
// A known preview with no visible source returns empty ranges; unknown provenance returns undefined.
export function projectFindPreview(preview: FindPreview, ranges: readonly FindRange[], active?: FindRange) {
  if (preview.kind === "unknown") return undefined
  if (preview.kind === "full") return { ranges, active: active ? [active] : [] }

  const project = (range: FindRange) =>
    preview.slices.flatMap((slice) => {
      const start = Math.max(range.start, slice.sourceStart)
      const end = Math.min(range.end, slice.sourceStart + slice.length)
      if (start >= end) return []
      const shift = slice.shownStart - slice.sourceStart
      return [{ start: start + shift, end: end + shift }]
    })

  return { ranges: ranges.flatMap(project), active: active ? project(active) : [] }
}
