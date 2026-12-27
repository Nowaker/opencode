/*
 * Measurement prototype, never to land: what a TUI saves when it draws less while its terminal is out of focus.
 * OPENCODE_PROTO_HIDDEN:
 *   <ms>     events reach the store that often instead of every 100 ms
 *   blocks   a block arrives at its start and at its end, nothing in between
 *   status   nothing of a turn reaches the store until focus returns; the status line keeps running
 *   unmount  the transcript is not mounted and its messages leave the store; both are read again on return
 */
import type { GlobalEvent, Part } from "@opencode-ai/sdk/v2"
import type { CliRenderer } from "@opentui/core"
import { createSignal } from "solid-js"

const mode = process.env.OPENCODE_PROTO_HIDDEN ?? ""
const interval = Number(mode) || undefined
const [away, setAway] = createSignal(false)
export const protoUnmounted = () => mode === "unmount" && away()

type Hooks = {
  forget?: () => void
  reread?: () => Promise<void>
  trim?: (count: string) => unknown
}
export const protoHooks: Hooks = {}

const counts = { passed: 0, held: 0, released: 0, returnMs: 0, trim: undefined as unknown }

type Held = { event: GlobalEvent; text?: string }
/** The newest state of each message and part, in the order they first came. */
const held = new Map<string, Held>()
const seen = new Set<string>()

function finished(part: Part) {
  if (part.type === "tool") return part.state.status === "completed" || part.state.status === "error"
  if (part.type === "text" || part.type === "reasoning") return part.time?.end !== undefined
  return true
}

/** What a block shows changes with this: pending, running with complete parameters, finished. */
const stage = (part: Part) => (part.type === "tool" ? part.state.status : finished(part) ? "end" : "start")

/** True when the event must go on to the store now. */
function admit(event: GlobalEvent): boolean {
  const payload = event.payload
  if (payload.type === "message.part.delta") {
    const { partID, delta, field } = payload.properties
    if (field !== "text") return true
    const existing = held.get(partID)
    if (existing) existing.text = (existing.text ?? "") + delta
    else held.set(partID, { event, text: delta })
    return false
  }
  if (payload.type === "message.part.updated") {
    const part = payload.properties.part
    if (mode === "blocks") {
      const key = `${part.id}:${stage(part)}`
      if (finished(part) || !seen.has(key)) {
        seen.add(key)
        held.delete(part.id)
        return true
      }
    }
    if (mode === "unmount" && finished(part)) held.delete(part.id)
    else held.set(part.id, { event })
    return false
  }
  if (payload.type === "message.updated") {
    if (mode === "blocks") return true
    if (mode === "status") held.set(payload.properties.info.id, { event })
    return false
  }
  return true
}

function release(emit: (events: readonly GlobalEvent[]) => void) {
  const events = [...held.values()].map(({ event, text }): GlobalEvent => {
    const payload = event.payload
    if (text === undefined) return event
    if (payload.type === "message.part.delta") return { ...event, payload: { ...payload, properties: { ...payload.properties, delta: text } } }
    if (payload.type !== "message.part.updated") return event
    const part = payload.properties.part
    if (part.type !== "text" && part.type !== "reasoning") return event
    return { ...event, payload: { ...payload, properties: { ...payload.properties, part: { ...part, text: part.text + text } } } }
  })
  held.clear()
  seen.clear()
  counts.released += events.length
  if (events.length) emit(events)
}

export function createProtoGate(renderer: CliRenderer, batcher: { flush(): void }, emit: (events: readonly GlobalEvent[]) => void) {
  if (!mode) return { interval: () => undefined, admit: () => true }
  renderer.on("blur", () => {
    batcher.flush()
    setAway(true)
    if (mode === "unmount") protoHooks.forget?.()
  })
  renderer.on("focus", () => {
    const start = performance.now()
    batcher.flush()
    if (mode !== "unmount") {
      setAway(false)
      release(emit)
      counts.returnMs = performance.now() - start
      return
    }
    void protoHooks.reread?.().then(() => {
      release(emit)
      setAway(false)
      counts.returnMs = performance.now() - start
    })
  })
  return {
    interval: () => (away() ? interval : undefined),
    admit(event: GlobalEvent) {
      if (!away() || interval) return true
      const pass = admit(event)
      counts[pass ? "passed" : "held"]++
      return pass
    },
  }
}


;(globalThis as { __ocProto?: unknown }).__ocProto = {
  history(count: string) {
    counts.trim = protoHooks.trim?.(count)
  },
  stats: () => ({ mode, away: away(), ...counts, holding: held.size }),
}
