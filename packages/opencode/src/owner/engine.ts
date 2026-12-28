import { readFileSync } from "node:fs"
import os from "node:os"
import { Effect, Schema } from "effect"
import { lazy } from "@/util/lazy"
import { Process } from "@/util/process"
import { OwnerQuiescence } from "./quiescence"

/** The engine that does something no other one may do meanwhile, as it stands in the database. */
export const Identity = Schema.Struct({
  owner: Schema.String,
  pid: Schema.Finite,
  host: Schema.String,
  /** When it started. An engine can run in a worker, whose clock begins some time after its process does. */
  startedAt: Schema.Finite,
  /** The same on Linux, as the kernel counts it: from this boot, so that setting the clock does not move it. */
  boot: Schema.optional(Schema.Struct({ id: Schema.String, startTicks: Schema.Finite })),
})
export type Identity = typeof Identity.Type

const ownBoot = lazy(() => bootOf(process.pid))

export const self = (): Identity => {
  const boot = ownBoot()
  return {
    owner: OwnerQuiescence.status().ownerID, pid: process.pid, host: os.hostname(), startedAt: Math.round(performance.timeOrigin),
    ...(boot && { boot }),
  }
}

/** When a process started, by the kernel's count. Undefined where that cannot be read, as on macOS. */
export function bootOf(pid: number): Identity["boot"] {
  if (process.platform !== "linux") return undefined
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    // The second field is the program's name in brackets, which can hold spaces and brackets itself. This is the 22nd.
    const startTicks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19])
    const id = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
    return id && Number.isFinite(startTicks) ? { id, startTicks } : undefined
  } catch {
    // The process has just ended, or the system hides it: either way its start is not known.
    return undefined
  }
}

/** Whether the process of another engine on this host is there. Its number may have gone to a new one since. */
export function processElsewhere(engine: Pick<Identity, "owner" | "pid" | "host"> | undefined) {
  if (!engine || engine.owner === OwnerQuiescence.status().ownerID) return false
  if (engine.host !== os.hostname() || engine.pid === process.pid) return false
  try {
    process.kill(engine.pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

// `ps` cuts the start time to a second.
const START_TOLERANCE_MS = 2_000

/**
 * Whether another engine on this host lives, or undefined if that cannot be told. A process that started at another time
 * than the engine only has its number.
 */
export const livesElsewhere = Effect.fnUntraced(function* (engine: Identity) {
  if (!processElsewhere(engine)) return false
  if (process.platform === "linux") {
    // `ps` adds the uptime to a boot time that moves when the clock is set, so it would take a living engine for a later one.
    const found = bootOf(engine.pid)
    if (!engine.boot || !found) return undefined
    return found.id === engine.boot.id && found.startTicks === engine.boot.startTicks
  }
  const { text } = yield* Effect.promise(() => Process.text(["ps", "-o", "lstart=", "-p", String(engine.pid)], {
    nothrow: true, env: { TZ: "UTC", LC_ALL: "C" },
  }))
  const started = Date.parse(`${text.trim()} UTC`)
  return Number.isNaN(started) ? undefined : started <= engine.startedAt + START_TOLERANCE_MS
})

export * as Engine from "./engine"
