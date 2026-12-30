import os from "node:os"
import { Effect } from "effect"
import { Engine } from "@/owner/engine"

/**
 * Another engine on this host, with a process that is there. It lives, may live, or is gone and the process only has its
 * number. Off Linux a `ps` that fails makes it one that may live.
 */
export const otherEngine = Effect.fn("test.otherEngine")(function* (state: "lives" | "may live" | "gone") {
  const other = yield* Effect.acquireRelease(
    Effect.sync(() => Bun.spawn(["sleep", "60"])),
    (child) => Effect.sync(() => child.kill()),
  )
  const boot = state === "may live" ? undefined : Engine.bootOf(other.pid)
  const gone = state === "gone"
  return {
    owner: "another engine", pid: other.pid, host: os.hostname(), startedAt: Date.now() - (gone ? 3_600_000 : 0),
    ...(boot && { boot: { ...boot, startTicks: boot.startTicks - (gone ? 1 : 0) } }),
  } satisfies Engine.Identity
})
