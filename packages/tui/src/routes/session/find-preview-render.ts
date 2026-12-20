import type { TextBufferRenderable } from "@opentui/core"
import { createEffect, createRoot, createSignal, onCleanup } from "solid-js"
import { setTextDecoration } from "../../ui/text-decoration"
import { highlightFindChunks } from "./find-chunks"
import type { FindRange } from "./find-matcher"
import { projectFindPreview, type FindPreview } from "./find-preview"
import type { bindFindLeaf } from "./find-render"

export type FindDisplay = { readonly source: string; readonly text: string; readonly preview: FindPreview }

export function findAffixedDisplay(target: TextBufferRenderable, source: string, prefix: string): FindDisplay | undefined {
  const text = target.plainText
  if (!source || !text.startsWith(prefix + source)) return
  return { source, text, preview: { kind: "clipped", slices: [{ sourceStart: 0, shownStart: prefix.length, length: source.length }] } }
}

export function bindFindPreview(target: TextBufferRenderable, id: string, display: () => FindDisplay | undefined, paint: Parameters<typeof bindFindLeaf>[2], register: (shown: FindDisplay) => () => void) {
  createRoot((dispose) => {
    target.once("destroyed", dispose)
    onCleanup(() => target.off("destroyed", dispose))
    createEffect(() => {
      if (!paint.isOpen()) return
      const [revision, setRevision] = createSignal(0)
      let queued = false
      let closed = false
      const refresh = () => {
        if (closed || queued) return
        queued = true
        queueMicrotask(() => {
          queued = false
          if (!closed) setRevision((value) => value + 1)
        })
      }
      target.on("line-info-change", refresh)
      onCleanup(() => { closed = true; target.off("line-info-change", refresh) })
      createEffect(() => {
        revision()
        const shown = display()
        if (shown) onCleanup(register(shown))
      })
      createEffect(() => {
        revision()
        const shown = display()
        if (!shown) return
        const current = paint.active()
        const ranges = paint.matchesFor(id, shown.source)
        if (!ranges.length) return
        const projection = projectFindPreview(shown.preview, ranges, current?.id === id ? current : undefined)
        if (!projection?.ranges.length) return
        const palette = paint.palette()
        setTextDecoration(target, (base) => {
          if (base.plainText !== shown.text) return
          const painted = highlightFindChunks([...base.chunks], projection.ranges, undefined, palette)
          return projection.active.reduce((chunks, range) => highlightFindChunks(chunks, [range], range, palette), painted)
        })
        onCleanup(() => setTextDecoration(target))
      })
    })
  }, null)
}

export function displayOffset(preview: FindPreview, range: FindRange) {
  return projectFindPreview(preview, [range])?.ranges[0]?.start
}
