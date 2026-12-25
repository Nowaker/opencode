export * as ProcessIdentity from "./process-identity"

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

/**
 * What tells a process from a later one with the same pid: when it started, on Linux with the boot it belongs to.
 * Undefined when no such process runs, or on a platform that cannot say.
 */
export function of(pid: number): string | undefined {
  try {
    if (process.platform === "linux") {
      const started = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)?.split(" ")[19]
      return started && `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}:${started}`
    }
    if (process.platform === "darwin")
      // In UTC and one language: the same process must read the same after the machine changed its time zone.
      return (
        execFileSync("ps", ["-p", String(pid), "-o", "lstart="], {
          encoding: "utf8",
          env: { ...process.env, TZ: "UTC", LC_ALL: "C" },
          stdio: ["ignore", "pipe", "ignore"],
        }).trim() || undefined
      )
  } catch (error) {
    // /proc has no such directory, or ps found no such process.
    if (error instanceof Error && ("code" in error || "status" in error)) return
    throw error
  }
}
