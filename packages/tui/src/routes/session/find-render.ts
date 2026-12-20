import type { TextBufferRenderable } from "@opentui/core"
import { createEffect, createMemo, createRoot, createSignal, getOwner, onCleanup, untrack } from "solid-js"
import { prepareTextDecoration, setTextDecoration, textDecoration } from "../../ui/text-decoration"
import { highlightFindChunks } from "./find-chunks"
import type { FindLeaf } from "./find-corpus"
import type { FindMatch } from "./find-matcher"

type FindRenderHooks = {
  readonly isOpen: () => boolean
  readonly matchesFor: (id: string, text: string) => readonly FindMatch[]
  readonly active: () => FindMatch | undefined
  readonly palette: () => Parameters<typeof highlightFindChunks>[3]
  readonly register: (leaf: FindLeaf) => () => void
  readonly eligible?: () => boolean
}

/** Bind one existing native leaf, never a Markdown container. */
export function bindFindLeaf(target: TextBufferRenderable, leaf: Omit<FindLeaf, "text" | "target">, hooks: FindRenderHooks) {
  if (target.isDestroyed) return () => {}

  const dispose = createRoot((dispose) => {
    target.once("destroyed", dispose)
    onCleanup(() => target.off("destroyed", dispose))

    createEffect(() => {
      if (!hooks.isOpen() || hooks.eligible?.() === false) return

      const [text, setText] = createSignal<string>()
      let registered: (() => void) | undefined
      let closed = false
      let queued = false
      let painted = false

      const refresh = () => {
        if (closed || target.isDestroyed) return
        const next = textDecoration(target)?.plainText
        if (next === text()) return
        const previous = registered
        registered = next === undefined ? undefined : hooks.register({ ...leaf, text: next, target })
        previous?.()
        setText(next)
      }

      const onLines = () => {
        if (queued || closed) return
        queued = true
        // Native updates can emit before Code has finished settling, including during a repaint.
        queueMicrotask(() => {
          queued = false
          refresh()
        })
      }
      target.on("line-info-change", onLines)
      onCleanup(() => {
        closed = true
        target.off("line-info-change", onLines)
        registered?.()
        if (painted) setTextDecoration(target)
      })

      untrack(refresh)
      // Read the live projection after preparation; never publish the async result itself.
      if (!registered) void prepareTextDecoration(target).then(onLines)

      const matches = createMemo(() => {
        const source = text()
        if (source !== undefined) return hooks.matchesFor(leaf.id, source)
      })
      const active = createMemo(() => {
        const current = hooks.active()
        if (current?.id === leaf.id) {
          return matches()?.find((hit) => hit.start === current.start && hit.end === current.end)
        }
      })
      createEffect(() => {
        const source = text()
        const ranges = matches()
        if (source === undefined || !ranges?.length) {
          if (painted) setTextDecoration(target)
          painted = false
          return
        }
        const current = active()
        const palette = hooks.palette()
        painted = true
        setTextDecoration(target, (base) => {
          if (base.plainText === source) return highlightFindChunks([...base.chunks], ranges, current, palette)
        })
      })
    })
    return dispose
  })
  if (getOwner()) onCleanup(dispose)
  return dispose
}
