import type { PartTable } from "@opencode-ai/core/session/sql"
import type { Part } from "@opencode-ai/core/v1/session"

type PartRow = typeof PartTable.$inferSelect
type Entry = { readonly messageID: PartRow["message_id"]; readonly time_updated: number; readonly part: Part; readonly weight: number; used: number }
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

/** A read of rows in progress, and what was invalidated since it began: such a row may be from before the change. */
export type Reading = { readonly changed: Array<(row: PartRow) => boolean> }

export function createPartCache(buildPart: (row: PartRow) => Part, now = Date.now) {
  const entries = new Map<PartRow["id"], Entry>()
  // The cached parts of each message, so a removed message takes its parts along without a search of the whole cache.
  const byMessage = new Map<PartRow["message_id"], Set<PartRow["id"]>>()
  const readings = new Set<Reading>()
  let totalWeight = 0

  function changed(match: (row: PartRow) => boolean) {
    for (const reading of readings) reading.changed.push(match)
  }

  function forget(id: PartRow["id"]) {
    const entry = entries.get(id)
    if (!entry) return
    entries.delete(id)
    totalWeight -= entry.weight
    const siblings = byMessage.get(entry.messageID)
    siblings?.delete(id)
    if (siblings?.size === 0) byMessage.delete(entry.messageID)
  }

  // The size catches a rewrite that kept time_updated, unless it also kept the size.
  function hit(row: PartKey) {
    const entry = entries.get(row.id)
    if (!entry || entry.messageID !== row.message_id || entry.time_updated !== row.time_updated || entry.weight !== row.dataBytes + ENTRY_OVERHEAD) return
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
    /** Before the rows are asked for. What is forgotten until `end` is not let in from this read. */
    begin(): Reading {
      const reading = { changed: [] }
      readings.add(reading)
      return reading
    },
    end: (reading: Reading) => void readings.delete(reading),
    forget(id: PartRow["id"]) {
      changed((row) => row.id === id)
      forget(id)
    },
    /** By what is cached, not by what is stored: a part can be gone from the database and still be here. */
    forgetMessage(messageID: PartRow["message_id"]) {
      changed((row) => row.message_id === messageID)
      for (const id of [...(byMessage.get(messageID) ?? [])]) forget(id)
    },
    forgetSessions(sessionIDs: ReadonlySet<PartRow["session_id"]>) {
      changed((row) => sessionIDs.has(row.session_id))
      for (const [id, entry] of entries) if (sessionIDs.has(entry.part.sessionID)) forget(id)
    },
    has: (id: PartRow["id"]) => entries.has(id),
    cached: hit,
    read(row: PartRow & PartKey, admission: Admission = "evict", reading?: Reading) {
      const cached = hit(row)
      if (cached) return cached

      const part = buildPart(row)
      if (reading?.changed.some((match) => match(row))) return part
      const weight = row.dataBytes + ENTRY_OVERHEAD
      forget(row.id)
      if (weight > MAX_WEIGHT) return part
      if (admission === "fill") {
        evictIdle(weight)
        if (totalWeight + weight > MAX_WEIGHT) return part
      }

      totalWeight += weight
      entries.set(row.id, { messageID: row.message_id, time_updated: row.time_updated, part, weight, used: now() })
      byMessage.set(row.message_id, (byMessage.get(row.message_id) ?? new Set()).add(row.id))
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
