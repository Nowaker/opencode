import os from "node:os"
import { Effect, Schema } from "effect"
import { Process } from "@/util/process"
import { OwnerQuiescence } from "./quiescence"

/** The engine that does something no other one may do meanwhile, as it stands in the database. */
export const Identity = Schema.Struct({
  owner: Schema.String,
  pid: Schema.Finite,
  host: Schema.String,
  /** When it started. An engine can run in a worker, whose clock begins some time after its process does. */
  startedAt: Schema.Finite,
})
export type Identity = typeof Identity.Type

export const self = (): Identity => ({
  owner: OwnerQuiescence.status().ownerID, pid: process.pid, host: os.hostname(), startedAt: Math.round(performance.timeOrigin),
})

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

// `ps` cuts the start time to a second, and on Linux it moves a little when the clock is set.
const START_TOLERANCE_MS = 2_000

/**
 * Whether another engine on this host lives, or undefined if `ps` did not say. A process that started later than the
 * engine only has its number.
 */
export const livesElsewhere = Effect.fnUntraced(function* (engine: Identity) {
  if (!processElsewhere(engine)) return false
  const { text } = yield* Effect.promise(() => Process.text(["ps", "-o", "lstart=", "-p", String(engine.pid)], {
    nothrow: true, env: { TZ: "UTC", LC_ALL: "C" },
  }))
  const started = Date.parse(`${text.trim()} UTC`)
  return Number.isNaN(started) ? undefined : started <= engine.startedAt + START_TOLERANCE_MS
})

export * as Engine from "./engine"
