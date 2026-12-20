import type { TextBufferRenderable, TextTableRenderable } from "@opentui/core"
import { createEffect, onCleanup } from "solid-js"
import type { FindLeaf } from "./find-corpus"
import type { FindRenderable } from "./find-jump"
import { nativeFindLeaves } from "./find-markdown"
import { bindFindLeaf } from "./find-render"
import { bindFindTable } from "./find-table"

type Leaf = Omit<FindLeaf, "target" | "text">
type Paint = Omit<Parameters<typeof bindFindLeaf>[2], "register"> & {
  readonly register: (leaf: FindLeaf<FindRenderable>) => () => void
}
type Cell = Parameters<ReturnType<typeof bindFindTable>["update"]>[0][number]

export function bindFindRich(
  root: Parameters<typeof nativeFindLeaves>[0],
  leaf: (key: string, ordinal: number) => Leaf,
  paint: Paint,
  eligible: () => boolean = () => true,
) {
  const bindings = new Map<TextBufferRenderable, { readonly id: string; readonly ordinal: number; dispose(): void }>()
  const tableBindings = new Map<TextTableRenderable, ReturnType<typeof bindFindTable>>()
  const nativeRender = root.renderBefore
  const clear = () => {
    for (const binding of bindings.values()) binding.dispose()
    bindings.clear()
    for (const binding of tableBindings.values()) binding.dispose()
    tableBindings.clear()
  }
  const update = () => {
    if (!paint.isOpen() || !eligible()) return
    const current = nativeFindLeaves(root)?.leaves ?? []
    const retained = new Set<TextBufferRenderable>()
    const tables = new Map<TextTableRenderable, Cell[]>()
    current.forEach((entry, ordinal) => {
      const position = leaf(entry.key, ordinal)
      if (entry.kind === "text") {
        retained.add(entry.target)
        const existing = bindings.get(entry.target)
        if (existing?.id === position.id && existing.ordinal === position.ordinal) return
        existing?.dispose()
        bindings.set(entry.target, { id: position.id, ordinal: position.ordinal, dispose: bindFindLeaf(entry.target, position, paint) })
        return
      }
      const cells = tables.get(entry.target) ?? []
      const target = { table: entry.target, row: entry.row, column: entry.column }
      cells.push({ ...position, target, text: entry.text })
      tables.set(entry.target, cells)
    })
    for (const [target, binding] of bindings) {
      if (!target.isDestroyed && retained.has(target)) continue
      binding.dispose()
      bindings.delete(target)
    }
    for (const [table, binding] of tableBindings) {
      if (tables.has(table) && !table.isDestroyed) continue
      binding.dispose()
      tableBindings.delete(table)
    }
    for (const [table, cells] of tables) {
      const binding = tableBindings.get(table) ?? bindFindTable(table, paint)
      tableBindings.set(table, binding)
      binding.update(cells)
    }
  }
  root.renderBefore = function (buffer, deltaTime) {
    nativeRender?.call(this, buffer, deltaTime)
    update()
  }
  createEffect(() => {
    if (paint.isOpen() && eligible()) root.requestRender()
    else clear()
  })
  onCleanup(() => {
    if (!root.isDestroyed) root.renderBefore = nativeRender
    clear()
  })
}
