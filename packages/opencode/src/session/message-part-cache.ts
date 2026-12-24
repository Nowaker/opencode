import type { PartTable } from "@opencode-ai/core/session/sql"
import type { Part } from "@opencode-ai/core/v1/session"

type PartRow = typeof PartTable.$inferSelect
type Entry = { readonly time_updated: number; readonly part: Part; readonly weight: number; used: number }
type PartKey = { readonly id: PartRow["id"]; readonly message_id: PartRow["message_id"]; readonly time_updated: number; readonly dataBytes: number }

const MAX_WEIGHT = 32 * 1024 * 1024
const ENTRY_OVERHEAD = 256
const IDLE_MS = 5 * 60 * 1000

/*
 * Parts are evicted least recently read first. A read of an older page ("fill") evicts only parts nobody has read for
 * IDLE_MS, and is not let in when that frees too little: a client walking a history larger than the cache in a loop
 * would otherwise evict each part just before it reads it again, and miss on every row (on m4max, 2026-12-19, one
 * process re-read 19.7 GB of part JSON from a 33 MB history this way). Without the idle rule a full cache would keep
 * idle sessions' parts and shut out every other session's older pages. The newest page and exact reads evict as needed.
 */
export type Admission = "evict" | "fill"

export function createPartCache(buildPart: (row: PartRow) => Part, now = Date.now) {
  const entries = new Map<PartRow["id"], Entry>()
  let totalWeight = 0

  function forget(id: PartRow["id"]) {
    const entry = entries.get(id)
    if (!entry) return
    entries.delete(id)
    totalWeight -= entry.weight
  }

  // The size catches a rewrite that kept time_updated, unless it also kept the size.
  function hit(row: PartKey) {
    const entry = entries.get(row.id)
    if (!entry || entry.part.messageID !== row.message_id || entry.time_updated !== row.time_updated || entry.weight !== row.dataBytes + ENTRY_OVERHEAD) return
    entry.used = now()
    entries.delete(row.id)
    entries.set(row.id, entry)
    return entry.part
  }

  // The map is in last-read order, so the first part read recently ends the search.
  function evictIdle(weight: number) {
    const idleSince = now() - IDLE_MS
    for (const [id, entry] of entries) {
      if (totalWeight + weight <= MAX_WEIGHT || entry.used >= idleSince) return
      forget(id)
    }
  }

  return {
    forget,
    forgetWhere(match: (part: Part) => boolean) {
      for (const [id, entry] of entries) if (match(entry.part)) forget(id)
    },
    has: (id: PartRow["id"]) => entries.has(id),
    cached: hit,
    read(row: PartRow & PartKey, admission: Admission = "evict") {
      const cached = hit(row)
      if (cached) return cached

      const part = buildPart(row)
      const weight = row.dataBytes + ENTRY_OVERHEAD
      forget(row.id)
      if (weight > MAX_WEIGHT) return part
      if (admission === "fill") {
        evictIdle(weight)
        if (totalWeight + weight > MAX_WEIGHT) return part
      }

      totalWeight += weight
      entries.set(row.id, { time_updated: row.time_updated, part, weight, used: now() })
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
