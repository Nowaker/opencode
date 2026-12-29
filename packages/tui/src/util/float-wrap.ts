import type { CliRenderer, Renderable, ScrollBoxRenderable } from "@opentui/core"
import { MarkdownRenderable } from "@opentui/core"
import type { ScrollAnchor } from "./scroll"

// Keeps a transcript readable beside something that floats over its top right corner: a block whose top is on the
// float's rows leaves `columns` free at its right, the ones below have the whole width. Widths change before a frame is
// drawn, and what is below a changed block stays on its row, so the difference in height goes out at the top.
//
// A block never flips between its two widths. Its bottom stays where it is: a wide one turns narrow once its top is
// beside the float, and a narrow one, which is as tall or taller, turns wide only once even its narrow form is below it.
type Place = { block: Renderable; left: number; top: number; height: number }

// Rows a block may be past the edge when it is seen there, as after a turn of the wheel.
const SLACK = 6

export function wrapBesideFloat(
  renderer: CliRenderer,
  scroll: ScrollBoxRenderable,
  anchor: ScrollAnchor,
  float: { rows: () => number | undefined; columns: number },
) {
  // The widest each narrow block may be. A margin would not do: the blocks of a markdown are 100% wide.
  const narrow = new WeakMap<Renderable, number>()
  const seen = new WeakSet<Renderable>()
  // What the blocks of a child of the transcript are, so that only those near the view are looked at again.
  let children = new WeakMap<Renderable, "narrow" | "wide" | "mixed">()
  let childrenWidth = 0
  const root = renderer.root
  let last = ""
  // What stays on its row through the next layout: the first child below the blocks that changed, or the end.
  let held: { node?: Renderable; rows: number } | undefined

  const layout = (node: Renderable) => node.getLayoutNode().getComputedLayout()
  const compute = () => root.getLayoutNode().calculateLayout(root.width, root.height, 1)

  // The blocks a width is chosen for, with their place in the scrolled content: a child of the transcript, or each
  // paragraph, list and code block of its markdown.
  function* blocks(node: Renderable, x = 0, y = 0): Generator<Place> {
    const at = layout(node)
    const [left, top] = [x + at.left, y + at.top]
    const markdown = node instanceof MarkdownRenderable
    if (!markdown && !node.getChildren().some((child) => child instanceof MarkdownRenderable))
      return yield { block: node, left, top, height: at.height }
    for (const child of node.getChildren()) {
      if (!markdown) {
        yield* blocks(child, left, top)
        continue
      }
      const own = layout(child)
      yield { block: child, left: left + own.left, top: top + own.top, height: own.height }
    }
  }

  // True when the block had another width.
  function choose(place: Place, beside: boolean, width: number) {
    const columns = beside ? width - place.left : undefined
    seen.add(place.block)
    if (narrow.get(place.block) === columns) return false
    if (columns === undefined) narrow.delete(place.block)
    else narrow.set(place.block, columns)
    place.block.maxWidth = columns ?? "100%"
    return true
  }

  // Blocks that were drawn anew where narrow ones were have to be narrow before the scroll position is worked out from
  // the new layout. Otherwise the chat first gets shorter and then longer again.
  function adopt() {
    const rows = float.rows()
    if (rows === undefined || scroll.isDestroyed) return
    const [top, view] = [scroll.scrollTop, scroll.viewport.height]
    const width = layout(scroll.content).width - float.columns
    let changed = false
    for (const child of anchor.blocks()) {
      if (child.top + child.height <= top - view || child.top >= top + rows) continue
      if (child.node.isDestroyed || !children.has(child.node)) continue
      for (const place of blocks(child.node))
        if (!seen.has(place.block) && place.top < top + rows) changed = choose(place, true, width) || changed
    }
    if (changed) compute()
  }

  // Applies the layout just computed to the scroll position, `fromEnd` rows before the end of the content.
  function place(fromEnd: number) {
    const height = Math.max(1, layout(scroll.content).height)
    scroll.verticalScrollBar.viewportSize = Math.max(1, layout(scroll.viewport).height)
    scroll.verticalScrollBar.scrollSize = height
    scroll.scrollTo(Math.max(0, height - fromEnd))
  }

  // The index of the lowest child with a changed block.
  function chooseAll(top: number, view: number, rows: number | undefined, laidOut = true) {
    const width = layout(scroll.content).width - float.columns
    if (width !== childrenWidth) children = new WeakMap()
    childrenWidth = width
    const edge = top + (rows ?? 0)
    const end = top + view
    const room = view - (rows ?? 0) - SLACK
    let changed: number | undefined
    for (const [index, child] of anchor.blocks().entries()) {
      if (child.node.isDestroyed) continue
      const far =
        rows === undefined || child.top >= end + view
          ? "wide"
          : child.top + child.height <= top - view
            ? "narrow"
            : undefined
      if (far && (children.get(child.node) ?? "wide") === far) continue
      let [some, all] = [false, true]
      for (const place of blocks(child.node)) {
        if (!laidOut && !seen.has(place.block)) continue
        const bottom = place.top + place.height
        // What reaches past the last visible row can't change without moving the lines on screen, so it waits; and one
        // too tall to fit below the float would always have to, so it is never wide.
        const beside =
          rows !== undefined &&
          (place.top < edge || place.height > room || (narrow.has(place.block) && place.top < end && bottom > end))
        if (choose(place, beside, width)) changed = index
        some ||= beside
        all &&= beside
      }
      children.set(child.node, far ?? (all ? "narrow" : some ? "mixed" : "wide"))
    }
    return changed
  }

  // At the end of the chat it stays there, also when the prompt takes rows from it in the same layout.
  const atEnd = () => {
    const bar = scroll.verticalScrollBar
    return scroll.scrollTop >= bar.scrollSize - bar.viewportSize
  }

  // After a scroll step, before the frame's own layout: that one then takes the new widths along.
  function prepare() {
    const rows = float.rows()
    const key = `${rows}|${scroll.scrollTop}`
    if (scroll.isDestroyed || key === last) return
    last = key
    const [top, view] = [anchor.top(), layout(scroll.viewport).height]
    const changed = chooseAll(top, view, rows, false)
    if (changed === undefined) return
    const below = anchor.blocks()[changed + 1]
    held =
      below && !atEnd()
        ? { node: below.node, rows: below.top - top }
        : { rows: atEnd() ? view : layout(scroll.content).height - top }
  }

  function settle() {
    if (scroll.isDestroyed) return
    const rows = float.rows()
    const end = atEnd()
    if (held && !held.node?.isDestroyed) {
      const height = layout(scroll.content).height
      place(held.node ? height - layout(held.node).top + held.rows : held.rows)
      anchor.placed()
    }
    held = undefined
    for (let pass = 0; pass < 12; pass++) {
      const view = layout(scroll.viewport).height
      const height = layout(scroll.content).height
      const top = end ? Math.max(0, height - view) : anchor.top()
      if (chooseAll(top, view, rows) === undefined) break
      compute()
      place(end ? layout(scroll.viewport).height : height - top)
      anchor.placed()
    }
    last = `${rows}|${scroll.scrollTop}`
  }

  scroll.content.onLifecyclePass = prepare
  renderer.registerLifecyclePass(scroll.content)
  root.prependListener("layout-changed", adopt)
  root.on("layout-changed", settle)
  scroll.once("destroyed", () => {
    renderer.unregisterLifecyclePass(scroll.content)
    root.off("layout-changed", adopt)
    root.off("layout-changed", settle)
  })
}
