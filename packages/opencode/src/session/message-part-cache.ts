import type { PartTable } from "@opencode-ai/core/session/sql"
import type { Part } from "@opencode-ai/core/v1/session"

type PartRow = typeof PartTable.$inferSelect
type Entry = { readonly time_updated: number; readonly part: Part; readonly weight: number }

const MAX_WEIGHT = 32 * 1024 * 1024
const ENTRY_OVERHEAD = 256

export function createPartCache(buildPart: (row: PartRow) => Part) {
  const entries = new Map<PartRow["id"], Entry>()
  let totalWeight = 0

  function forget(id: PartRow["id"]) {
    const entry = entries.get(id)
    if (!entry) return
    entries.delete(id)
    totalWeight -= entry.weight
  }

  return {
    forget,
    cached(row: { readonly id: PartRow["id"]; readonly time_updated: number }) {
      const entry = entries.get(row.id)
      return entry && entry.time_updated === row.time_updated ? entry.part : undefined
    },
    read(row: PartRow & { readonly dataBytes: number }) {
      const cached = entries.get(row.id)
      if (cached && cached.time_updated === row.time_updated) return cached.part

      const part = buildPart(row)
      const weight = row.dataBytes + ENTRY_OVERHEAD
      if (weight > MAX_WEIGHT) {
        forget(row.id)
        return part
      }

      totalWeight += weight - (cached?.weight ?? 0)
      entries.set(row.id, { time_updated: row.time_updated, part, weight })
      if (totalWeight > MAX_WEIGHT) {
        for (const id of entries.keys()) {
          forget(id)
          if (totalWeight <= MAX_WEIGHT) break
        }
      }
      return part
    },
  }
}
