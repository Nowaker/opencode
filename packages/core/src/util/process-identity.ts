export * as ProcessIdentity from "./process-identity"

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { lazy } from "./lazy"

/**
 * What tells a process from every other one that ever had its pid: the boot it belongs to and its exact start. Undefined
 * when no such process runs, or where that cannot be said. Vibeterm compares the same words (`readBootSessionId` and
 * `processIdentity` in its `_lib`).
 */
export function of(pid: number): string | undefined {
  const start = startOf(pid)
  const boot = start === undefined ? undefined : bootID()
  return boot && `${boot}:${start}`
}

const bootID = lazy(() => {
  if (process.platform === "linux") return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
  const uuid = execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], { encoding: "utf8" }).trim()
  return uuid ? `kern.bootsessionuuid:${uuid}` : undefined
})

function startOf(pid: number) {
  if (process.platform === "darwin") return darwinStart(pid)
  if (process.platform !== "linux") return
  try {
    return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)?.split(" ")[19]
  } catch (error) {
    if (error instanceof Error && "code" in error) return
    throw error
  }
}

// `ps` knows a start only to the second, in which a pid can come round again.
const PROC_PIDTBSDINFO = 3
const BSDINFO_SIZE = 136
const START_SECONDS = 120
const START_MICROSECONDS = 128

const procPidinfo = lazy(() => {
  // By name, so that a build for a runtime without it does not look for the module.
  const ffi = process.getBuiltinModule?.("bun:ffi") as typeof import("bun:ffi") | undefined
  return ffi?.dlopen("/usr/lib/libproc.dylib", {
    proc_pidinfo: {
      args: [ffi.FFIType.i32, ffi.FFIType.i32, ffi.FFIType.u64, ffi.FFIType.ptr, ffi.FFIType.i32],
      returns: ffi.FFIType.i32,
    },
  }).symbols.proc_pidinfo
})

function darwinStart(pid: number) {
  const info = new Uint8Array(BSDINFO_SIZE)
  if (procPidinfo()?.(pid, PROC_PIDTBSDINFO, 0n, info, info.byteLength) !== info.byteLength) return
  const view = new DataView(info.buffer)
  const microseconds = view.getBigUint64(START_MICROSECONDS, true).toString().padStart(6, "0")
  return `${view.getBigUint64(START_SECONDS, true)}.${microseconds}`
}
