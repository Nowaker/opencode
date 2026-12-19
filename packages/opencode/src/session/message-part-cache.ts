import type { PartTable } from "@opencode-ai/core/session/sql"
import type { Part } from "@opencode-ai/core/v1/session"

type PartRow = typeof PartTable.$inferSelect
type Entry = { readonly time_updated: number; readonly part: Part; readonly weight: number }

const MAX_WEIGHT = 32 * 1024 * 1024
const ENTRY_OVERHEAD = 256

/*
 * Parts are evicted least recently read first. A read of an older page ("fill") is only let into free room and never
 * evicts: a client walking a history larger than the cache in a loop would otherwise evict each part just before it
 * reads it again, and miss on every row (on m4max, 2026-12-19, one process re-read 19.7 GB of part JSON from a 33 MB
 * history this way). The newest page and exact reads evict as before.
 */
export type Admission = "evict" | "fill"

export function createPartCache(buildPart: (row: PartRow) => Part) {
  const entries = new Map<PartRow["id"], Entry>()
  let totalWeight = 0

  function forget(id: PartRow["id"]) {
    const entry = entries.get(id)
    if (!entry) return
    entries.delete(id)
    totalWeight -= entry.weight
  }

  function touch(id: PartRow["id"], entry: Entry) {
    entries.delete(id)
    entries.set(id, entry)
    return entry.part
  }

  return {
    forget,
    cached(row: { readonly id: PartRow["id"]; readonly time_updated: number }) {
      const entry = entries.get(row.id)
      return entry && entry.time_updated === row.time_updated ? touch(row.id, entry) : undefined
    },
    read(row: PartRow & { readonly dataBytes: number }, admission: Admission = "evict") {
      const cached = entries.get(row.id)
      if (cached && cached.time_updated === row.time_updated) return touch(row.id, cached)

      const part = buildPart(row)
      const weight = row.dataBytes + ENTRY_OVERHEAD
      forget(row.id)
      if (weight > MAX_WEIGHT) return part
      if (admission === "fill" && totalWeight + weight > MAX_WEIGHT) return part

      totalWeight += weight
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
