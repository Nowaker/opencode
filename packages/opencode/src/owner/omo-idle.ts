import type { OmoIdleCounts, OmoIdleParticipant, OmoIdleProof } from "@opencode-ai/plugin"

type Reporter = Parameters<OmoIdleParticipant["register"]>[0]
type Slot = {
  phase: "loading" | "ready" | "closing" | "closed"
  conflicted: boolean
  withheld?: string
  registration?: { readonly read: Reporter }
  readonly holds: Set<Disposable>
}

type Probe =
  | { readonly status: "idle"; readonly revision: number; readonly counts: OmoIdleProof["counts"]; readonly reservations: 0 }
  | { readonly status: "busy"; readonly active: number; readonly reason: string }
  | { readonly status: "unknown"; readonly reason: string }

const sources = ["queuedTasks", "runningTasks", "pendingParentWakes", "monitors"] as const
const names = {
  queuedTasks: "queued task",
  runningTasks: "running task",
  pendingParentWakes: "undelivered parent wake",
  monitors: "monitor",
  shellJobs: "Bash command",
  // OMO holds one for a start, a delivery or a recovery, and for a monitor as long as it runs.
  reservations: "OMO operation",
}

function describe(counts: Partial<Record<keyof typeof names, number>>) {
  return Object.entries(names)
    .flatMap(([key, name]) => {
      const count = counts[key as keyof typeof names]
      return count ? [`${count} ${count === 1 ? name : `${name}s`}`] : []
    })
    .join(", ")
}

function unknown(reason: string) {
  return { status: "unknown", reason } as const
}

/** Why the slot cannot vouch for its instance's background work, or undefined when it can. */
function blocker(slot: Slot) {
  if (slot.phase === "loading") return slot.withheld ?? "plugins are still loading"
  if (slot.phase !== "ready") return "its plugins are shut down or shutting down"
  if (slot.conflicted) return "OMO registered its reporter twice"
  if (!slot.registration) return "OMO registered no reporter for its background work"
}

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
      blocker: () => blocker(slot),
      /** The plugins loaded, but not so that this slot could ever vouch for them; says why. */
      withhold(reason: string) {
        slot.withheld = reason
      },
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
    if (shellJobs || reservations)
      return { status: "busy", active: shellJobs + reservations, reason: describe({ shellJobs, reservations }) }
    if (unsafeTeardown) return unknown("an earlier plugin instance ended without accounting for its background work")
    if (!slots.size) return unknown("no plugin instance is loaded")

    const counts = { queuedTasks: 0, runningTasks: 0, pendingParentWakes: 0, monitors: 0, shellJobs }
    for (const slot of slots) {
      const blocked = blocker(slot)
      if (blocked) return unknown(blocked)
      const reported = slot.registration && readCounts(slot.registration.read)
      if (!reported) return unknown("OMO did not report valid counts of its background work")
      // A reporter may synchronously withdraw another slot or itself. The whole observation is then stale.
      if (revision !== start) return unknown("background work changed while it was counted")
      for (const key of sources) counts[key] += reported[key]
    }
    const active = counts.queuedTasks + counts.runningTasks + counts.pendingParentWakes + counts.monitors
    if (!Number.isSafeInteger(active)) return unknown("OMO did not report valid counts of its background work")
    if (active) return { status: "busy", active, reason: describe(counts) }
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
