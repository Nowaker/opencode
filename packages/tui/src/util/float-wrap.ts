import type { CliRenderer, Renderable, ScrollBoxRenderable } from "@opentui/core"
import { MarkdownRenderable } from "@opentui/core"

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
  float: { rows: () => number | undefined; columns: number; placed: () => void },
) {
  // The widest each narrow block may be. A margin would not do: the blocks of a markdown are 100% wide.
  const narrow = new WeakMap<Renderable, number>()
  const root = renderer.root
  let settling = false
  let last = ""
  // Where every block is, good until the next layout.
  let places: Place[] | undefined

  const layout = (node: Renderable) => node.getLayoutNode().getComputedLayout()

  // The blocks a width is chosen for, with their top in the scrolled content: each child of the transcript, or each
  // paragraph, list and code block of its markdown.
  function* blocks(): Generator<Place> {
    for (const child of scroll.getChildren()) yield* inside(child, 0, 0)
  }
  function* inside(node: Renderable, x: number, y: number): Generator<Place> {
    const at = layout(node)
    const [left, top] = [x + at.left, y + at.top]
    const markdown = node instanceof MarkdownRenderable
    if (!markdown && !node.getChildren().some((child) => child instanceof MarkdownRenderable))
      return yield { block: node, left, top, height: at.height }
    for (const child of node.getChildren()) {
      if (!markdown) {
        yield* inside(child, left, top)
        continue
      }
      const own = layout(child)
      yield { block: child, left: left + own.left, top: top + own.top, height: own.height }
    }
  }

  // Applies the layout just computed to the scroll position, `fromEnd` rows before the end of the content.
  function place(fromEnd: number) {
    const height = Math.max(1, layout(scroll.content).height)
    scroll.verticalScrollBar.viewportSize = Math.max(1, layout(scroll.viewport).height)
    scroll.verticalScrollBar.scrollSize = height
    scroll.scrollTo(Math.max(0, height - fromEnd))
  }

  function settle(relaid: boolean) {
    if (settling || scroll.isDestroyed) return
    const rows = float.rows()
    const key = `${rows}|${scroll.scrollTop}`
    if (!relaid && key === last) return
    settling = true
    // At the end of the chat it stays there, also when the prompt takes rows from it in the same layout.
    const bar = scroll.verticalScrollBar
    const atEnd = scroll.scrollTop >= bar.scrollSize - bar.viewportSize
    try {
      if (relaid) places = undefined
      for (let pass = 0; pass < 12; pass++) {
        places ??= [...blocks()]
        const view = scroll.viewport.height
        const edge = scroll.scrollTop + (rows ?? 0)
        const end = scroll.scrollTop + view
        const room = view - (rows ?? 0) - SLACK
        const width = layout(scroll.content).width - float.columns
        let changed = 0
        for (const { block, left, top, height } of places) {
          const was = narrow.has(block)
          // What reaches past the last visible row can't change without moving the lines on screen, so it waits; and one
          // too tall to fit below the float would always have to, so it is never wide.
          const beside =
            rows !== undefined && (top < edge || height > room || (was && top < end && top + height > end))
          if (beside === was && (!was || narrow.get(block) === width - left)) continue
          if (beside) narrow.set(block, width - left)
          else narrow.delete(block)
          block.maxWidth = beside ? width - left : "100%"
          changed++
        }
        if (!changed) break
        const fromEnd = atEnd ? layout(scroll.viewport).height : layout(scroll.content).height - scroll.scrollTop
        places = undefined
        root.getLayoutNode().calculateLayout(root.width, root.height, 1)
        place(fromEnd)
        float.placed()
      }
    } finally {
      settling = false
      last = `${rows}|${scroll.scrollTop}`
    }
  }

  // A scroll step changes no layout, so it is seen here; any other change once its layout is computed.
  scroll.content.onLifecyclePass = () => {
    if (!root.getLayoutNode().isDirty()) settle(false)
  }
  renderer.registerLifecyclePass(scroll.content)
  const relaid = () => settle(true)
  root.on("layout-changed", relaid)
  scroll.once("destroyed", () => {
    renderer.unregisterLifecyclePass(scroll.content)
    root.off("layout-changed", relaid)
  })
}
