import type { TextTableRenderable } from "@opentui/core"
import { createEffect, createRoot, createSignal, onCleanup } from "solid-js"
import { setTableDecoration } from "../../ui/text-decoration"
import { highlightFindChunks } from "./find-chunks"
import type { FindLeaf } from "./find-corpus"
import type { FindMatch } from "./find-matcher"

type TableTarget = { readonly table: TextTableRenderable; readonly row: number; readonly column: number }
type Cell = FindLeaf<TableTarget> & { readonly target: TableTarget }

export function bindFindTable(table: TextTableRenderable, paint: {
  readonly register: (leaf: Cell) => () => void
  readonly matchesFor: (id: string, text: string) => readonly FindMatch[]
  readonly active: () => FindMatch | undefined
  readonly palette: () => Parameters<typeof highlightFindChunks>[3]
}) {
  const dispose = createRoot((dispose) => {
    const [cells, updateCells] = createSignal<readonly Cell[]>([])
    const registrations = new Map<string, { cell: Cell; dispose: () => void }>()
    let painted = false
    table.once("destroyed", dispose)
    onCleanup(() => {
      table.off("destroyed", dispose)
      if (painted && !table.isDestroyed) setTableDecoration(table)
      for (const entry of registrations.values()) entry.dispose()
      registrations.clear()
    })

    createEffect(() => {
      const current = paint.active()
      const marked = new Map(cells().flatMap((cell) => {
        const ranges = paint.matchesFor(cell.id, cell.text)
        if (!ranges.length) return []
        return [[`${cell.target.row}:${cell.target.column}`, { cell, ranges }] as const]
      }))
      if (!marked.size) {
        if (painted) setTableDecoration(table)
        painted = false
        return
      }
      const palette = paint.palette()
      setTableDecoration(table, ({ row, column, text, chunks }) => {
        const entry = marked.get(`${row}:${column}`)
        if (!entry || entry.cell.text !== text) return
        return highlightFindChunks([...chunks], entry.ranges, current?.id === entry.cell.id ? current : undefined, palette)
      })
      painted = true
    })

    return {
      dispose,
      update(next: readonly Cell[]) {
        if (table.isDestroyed) return
        const remaining = new Set(registrations.keys())
        let changed = false
        for (const cell of next) {
          remaining.delete(cell.id)
          const previous = registrations.get(cell.id)
          if (previous?.cell.text === cell.text && previous.cell.ordinal === cell.ordinal) continue
          registrations.set(cell.id, { cell, dispose: paint.register(cell) })
          previous?.dispose()
          changed = true
        }
        for (const id of remaining) {
          registrations.get(id)?.dispose()
          registrations.delete(id)
          changed = true
        }
        if (changed) updateCells(next)
      },
    }
  }, null)
  return dispose
}
