import type { OmoIdleCounts, OmoIdleParticipant, OmoIdleProof } from "@opencode-ai/plugin"

type Reporter = Parameters<OmoIdleParticipant["register"]>[0]
type Slot = {
  phase: "loading" | "ready" | "closing" | "closed"
  conflicted: boolean
  registration?: { readonly read: Reporter }
  readonly holds: Set<Disposable>
}

type Probe =
  | { readonly status: "idle"; readonly revision: number; readonly counts: OmoIdleProof["counts"]; readonly reservations: 0 }
  | { readonly status: "busy"; readonly active: number }
  | { readonly status: "unknown" }

const sources = ["queuedTasks", "runningTasks", "pendingParentWakes", "monitors"] as const

export function makeOmoIdleRegistry(assertOpen: () => void, blocked: () => boolean) {
  const slots = new Set<Slot>()
  let revision = 0
  let unsafeTeardown = false

  function open() {
    assertOpen()
    const slot: Slot = { phase: "loading", conflicted: false, holds: new Set() }
    slots.add(slot)
    revision++

    const finished = () => slot.phase === "closing" || slot.phase === "closed"
    const participant: OmoIdleParticipant = {
      register(read) {
        if (finished()) throw new Error("OMO idle slot is closed")
        assertOpen()
        if (typeof read !== "function") throw new TypeError("OMO idle reporter must be a function")
        if (slot.registration) {
          slot.conflicted = true
          revision++
          throw new Error("OMO idle slot already has a reporter")
        }
        const registration = { read }
        slot.registration = registration
        revision++
        return {
          [Symbol.dispose]() {
            if (slot.registration !== registration) return
            delete slot.registration
            revision++
          },
        }
      },
      reserve() {
        if (finished()) return { kind: "closed" }
        if (blocked()) return { kind: "held" }
        const hold: Disposable = {
          [Symbol.dispose]() {
            if (slot.holds.delete(hold)) revision++
          },
        }
        slot.holds.add(hold)
        revision++
        return { kind: "admitted", hold }
      },
    }

    return {
      participant,
      isReady: () => slot.phase === "ready",
      hasReporter: () => slot.registration !== undefined,
      ready() {
        if (slot.phase !== "loading") return
        slot.phase = "ready"
        revision++
      },
      beginClose() {
        if (finished()) return
        slot.phase = "closing"
        revision++
      },
      close(trustworthy: boolean) {
        if (slot.phase === "closed") return
        // A failed teardown can leave unobservable work behind. No later instance can certify this owner.
        if (!trustworthy || slot.conflicted || slot.registration || slot.holds.size) unsafeTeardown = true
        slot.phase = "closed"
        delete slot.registration
        slot.holds.clear()
        slots.delete(slot)
        revision++
      },
    }
  }

  function probe(shellJobs: number): Probe {
    const start = revision
    let reservations = 0
    for (const slot of slots) reservations += slot.holds.size
    if (shellJobs || reservations) return { status: "busy", active: shellJobs + reservations }
    if (unsafeTeardown || !slots.size) return { status: "unknown" }

    const counts = { queuedTasks: 0, runningTasks: 0, pendingParentWakes: 0, monitors: 0, shellJobs }
    for (const slot of slots) {
      if (slot.phase !== "ready" || slot.conflicted || !slot.registration) return { status: "unknown" }
      const reported = readCounts(slot.registration.read)
      // A reporter may synchronously withdraw another slot or itself. The whole observation is then stale.
      if (!reported || revision !== start) return { status: "unknown" }
      for (const key of sources) counts[key] += reported[key]
    }
    const active = counts.queuedTasks + counts.runningTasks + counts.pendingParentWakes + counts.monitors
    if (!Number.isSafeInteger(active)) return { status: "unknown" }
    if (active) return { status: "busy", active }
    return { status: "idle", revision: start, counts, reservations: 0 }
  }

  return { open, probe }
}

function readCounts(read: Reporter): OmoIdleCounts | undefined {
  try {
    const value: unknown = read()
    if (!value || typeof value !== "object" || Array.isArray(value)) return
    const counts = { queuedTasks: 0, runningTasks: 0, pendingParentWakes: 0, monitors: 0 }
    for (const key of sources) {
      const count: unknown = Object.getOwnPropertyDescriptor(value, key)?.value
      if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return
      counts[key] = count
    }
    return counts
  } catch {
    return undefined
  }
}
