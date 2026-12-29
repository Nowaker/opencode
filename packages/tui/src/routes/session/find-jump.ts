import { TextBufferRenderable, type Renderable, type ScrollBoxRenderable, type TextTableRenderable } from "@opentui/core"
import { tableDecorationRow } from "../../ui/text-decoration"
import type { FindLeaf } from "./find-corpus"
import type { FindMatch } from "./find-matcher"
import { findMatchRow } from "./find-position"
import { savedContextPartID } from "./find-projection"

type FindViewport = {
  readonly scroll: ScrollBoxRenderable
  /** Resolve by stable ID and the text snapshot that produced the hit. */
  readonly lookup: (id: string) => FindLeaf<FindRenderable> | undefined
}

export type FindRenderable = TextBufferRenderable | {
  readonly table: TextTableRenderable
  readonly row: number
  readonly column: number
} | {
  readonly display: TextBufferRenderable
  readonly offset: (source: number) => number | undefined
}

/** Pass limited=true also when route coverage does not permit a wrap. */
export function findViewportMatch(
  input: {
    readonly hits: readonly FindMatch[]
    readonly activeIndex: number
    readonly direction: "next" | "prev"
    readonly limited: boolean
  },
  viewport?: FindViewport,
): FindMatch | undefined {
  const next = input.direction === "next"
  const step = next ? 1 : -1
  const edge = next ? 0 : input.hits.length - 1
  if (input.activeIndex >= 0) {
    return input.hits[input.activeIndex + step] ?? (input.limited ? undefined : input.hits[edge])
  }
  if (!viewport || viewport.scroll.isDestroyed || viewport.scroll.viewport.height <= 0) return input.hits[edge]

  const top = viewport.scroll.viewport.y
  const anchors = transcriptAnchors(viewport.scroll)
  let unmeasured: FindMatch | undefined
  for (let index = edge; index >= 0 && index < input.hits.length; index += step) {
    const hit = input.hits[index]
    if (!hit) break
    const y = matchY(viewport.lookup(hit.id), hit, anchors)
    if (y === undefined) {
      unmeasured ??= hit
      continue
    }
    // Next includes the first visible row; previous starts immediately above it.
    if (next ? y >= top : y < top) return unmeasured ?? hit
    // This measured hit puts the preceding unmeasured run on the wrong side too.
    unmeasured = undefined
  }
  // Every match is on the other side of the screen. Without a wrap, the nearest one is still a first match to go to.
  return unmeasured ?? input.hits[input.limited ? input.hits.length - 1 - edge : edge]
}

/** Measure after paint, once fold/layout changes and scroll anchoring have settled. */
export function findMatchScrollTop(viewport: FindViewport, hit: FindMatch): number | undefined {
  const scroll = viewport.scroll
  if (scroll.isDestroyed || scroll.viewport.height <= 0) return
  const y = matchY(viewport.lookup(hit.id), hit, transcriptAnchors(scroll))
  if (y === undefined) return
  return scroll.scrollTop + y - scroll.viewport.y
}

function transcriptAnchors(scroll: ScrollBoxRenderable) {
  return new Map(scroll.getChildren().filter((child) => child.visible && !child.isDestroyed).map((child) => [child.id, child]))
}

function matchY(leaf: FindLeaf<FindRenderable> | undefined, hit: FindMatch, anchors: ReadonlyMap<string, Renderable>) {
  if (!leaf) return
  // The saved context is a row inside its part's; every other anchor is a row of the transcript itself.
  const part = savedContextPartID(leaf.anchorID)
  const anchor = part === undefined ? anchors.get(leaf.anchorID) : anchors.get(part)?.findDescendantById(leaf.anchorID)
  if (!anchor) return
  const target = leaf.target
  if (!target) return anchor.y
  const mapped = "display" in target ? target : undefined
  const text = target instanceof TextBufferRenderable ? target : mapped?.display
  const cell = "table" in target ? target : undefined
  const owner = text ?? cell?.table
  if (!owner || owner.isDestroyed || (text && !mapped && text.plainText !== leaf.text)) return anchor.y
  // The leaf may have a live ref under a folded or detached subtree.
  for (let node: Renderable | null = owner; node; node = node.parent) {
    if (!node.visible || node.isDestroyed) break
    if (node !== anchor) continue
    const start = mapped ? mapped.offset(hit.start) : hit.start
    if (start === undefined) break
    const row = text ? findMatchRow(text, start) : cell && tableDecorationRow(cell.table, cell, start, leaf.text)
    if (row !== undefined) return owner.y + row - (text?.scrollY ?? 0)
    break
  }
  return anchor.y
}
