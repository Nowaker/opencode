import {
  MacOSScrollAccel,
  type CliRenderer,
  type Renderable,
  type ScrollAcceleration,
  type ScrollBoxRenderable,
} from "@opentui/core"

export type ScrollConfig = {
  scroll_acceleration?: { enabled?: boolean }
  scroll_speed?: number
}

export class CustomSpeedScroll implements ScrollAcceleration {
  constructor(private speed: number) {}

  tick(_now?: number): number {
    return this.speed
  }

  reset(): void {}
}

export function getScrollAcceleration(tuiConfig?: ScrollConfig): ScrollAcceleration {
  if (tuiConfig?.scroll_acceleration?.enabled) {
    return new MacOSScrollAccel()
  }
  if (tuiConfig?.scroll_speed !== undefined) {
    return new CustomSpeedScroll(tuiConfig.scroll_speed)
  }

  return new CustomSpeedScroll(3)
}

// Keep the reader's place through reflow, including when the transcript swaps
// a full block for a compact row with the same message/part ID.
export function keepScrollAnchor(renderer: CliRenderer, scroll: ScrollBoxRenderable) {
  let previous: { node: Renderable; id: string; top: number; height: number }[] = []
  let pending: { top: number; contentHeight: number; viewportHeight: number } | undefined

  const restore = () => {
    if (!pending || scroll.scrollHeight !== pending.contentHeight || scroll.viewport.height !== pending.viewportHeight)
      return
    const top = pending.top
    pending = undefined
    scroll.scrollTo(top)
  }

  const measure = () => {
    previous = scroll.getChildren().map((child) => {
      const layout = child.getLayoutNode().getComputedLayout()
      return { node: child, id: child.id, top: layout.top, height: layout.height }
    })
  }

  const keep = () => {
    // Layout is computed here, but the scrollbox has not applied its new bounds.
    pending = undefined
    const old = previous
    measure()
    const top = scroll.scrollTop
    if (top >= scroll.scrollHeight - scroll.viewport.height) return

    const byID = new Map(previous.map((block) => [block.id, block]))
    for (const anchor of old) {
      if (anchor.height === 0 || anchor.top + anchor.height <= top) continue
      const next = byID.get(anchor.id)
      if (!next?.height) continue
      const target = next.top + Math.min(top - anchor.top, next.height - 1)
      if (target === top) return
      pending = {
        top: target,
        contentHeight: Math.max(1, scroll.content.getLayoutNode().getComputedLayout().height),
        viewportHeight: Math.max(1, scroll.viewport.getLayoutNode().getComputedLayout().height),
      }
      restore()
      return
    }
  }

  renderer.root.on("layout-changed", keep)
  // These events run after the scrollbox's own resize handlers update its bounds,
  // but before descendant positions are used to build the frame.
  scroll.content.on("resize", restore)
  scroll.viewport.on("resize", restore)
  scroll.once("destroyed", () => renderer.root.off("layout-changed", keep))
  // For whoever changes the layout and sets the scroll position itself.
  return {
    blocks: () => previous,
    top: () => pending?.top ?? scroll.scrollTop,
    placed: () => ((pending = undefined), measure()),
  }
}

export type ScrollAnchor = ReturnType<typeof keepScrollAnchor>
