export * as SlowStatement from "./slow-statement"

import type { Fiber } from "effect"
import { WriteHold } from "./write-hold"

// bun:sqlite runs a statement synchronously on the calling thread, so a slow one blocks the event loop and every
// fiber with it: nothing else can report what is happening until it returns. Each statement is timed here, and one
// that took at least the threshold is handed to observers with the fiber that issued it, so the engine can record
// it under the work that asked for it. Timing costs two clock reads; rows and bytes are counted only for slow ones.

const DEFAULT_THRESHOLD_MS = 100

export interface Slow {
  readonly fiber: Fiber.Fiber<unknown, unknown>
  /** `select message`, `update part`: the statement's kind and first table, never its text or parameters. */
  readonly label: string
  readonly started: number
  readonly ms: number
  readonly rows: number
  /** Characters of text and bytes of blobs in the result. */
  readonly bytes: number
  readonly failed: boolean
}

const limit = threshold()
const observers = new Map<(slow: Slow) => void, number>()

/** `minimumMs` defaults to the process threshold; 0 reports every statement, for measuring what an operation runs. */
export function observe(observer: (slow: Slow) => void, minimumMs = limit) {
  observers.set(observer, minimumMs)
  return () => {
    observers.delete(observer)
  }
}

export function threshold(value = process.env.OPENCODE_SQLITE_SLOW_MS) {
  if (value === undefined || value.trim() === "") return DEFAULT_THRESHOLD_MS
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_THRESHOLD_MS
}

export function time<T>(fiber: Fiber.Fiber<unknown, unknown>, query: string, run: () => T): T {
  if (observers.size === 0) return run()
  const started = Date.now()
  const begin = performance.now()
  let failed = true
  let result: T | undefined
  try {
    result = run()
    failed = false
    return result
  } finally {
    const ms = performance.now() - begin
    let slow: Slow | undefined
    for (const [observer, minimumMs] of observers) {
      if (ms < minimumMs) continue
      if (!slow) {
        const size = measure(result)
        slow = { fiber, label: label(query), started, ms: Math.round(ms), rows: size.rows, bytes: size.bytes, failed }
      }
      observer(slow)
    }
  }
}

function label(query: string) {
  const kind = WriteHold.classify(query).kind
  if (kind.includes(" ")) return kind
  const table = /\bfrom\s+[`"[]?(\w{1,64})/i.exec(query.slice(0, 2000))?.[1]
  return table ? `${kind} ${table}` : kind
}

function measure(result: unknown) {
  if (!Array.isArray(result)) return { rows: 0, bytes: 0 }
  let bytes = 0
  for (const row of result) {
    const values: unknown[] = Array.isArray(row) ? row : typeof row === "object" && row !== null ? Object.values(row) : []
    for (const value of values) {
      if (typeof value === "string") bytes += value.length
      else if (value instanceof Uint8Array) bytes += value.byteLength
    }
  }
  return { rows: result.length, bytes }
}
