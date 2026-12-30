import { batch, createMemo, createSignal } from "solid-js"

/**
 * The fold of a part that a click opens and closes and that find opens while its match is in there. `reveal` is that
 * match: another one, also in the same part, is another object. A click also closes what find opened; it opens again
 * once find goes to another match.
 */
export function createFindFold(reveal: () => object | undefined = () => undefined, initial = false) {
  const [expanded, setExpanded] = createSignal(initial)
  const [closedAt, setClosedAt] = createSignal<object>()
  // A step to the next match in here changes `reveal`, and what is drawn only if this changes with it.
  const open = createMemo(() => {
    if (expanded()) return true
    const found = reveal()
    return found !== undefined && found !== closedAt()
  })
  const set = (next: boolean) =>
    batch(() => {
      setExpanded(next)
      setClosedAt(next ? undefined : reveal())
    })
  return {
    open,
    /** Opened by hand, whatever find does. */
    expanded,
    set,
    toggle: () => set(!open()),
  }
}
