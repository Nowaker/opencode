import { createSignal, untrack } from "solid-js"

/**
 * A list that is read when something first needs it. Everybody who asks during a read shares it, `changed` reads the
 * list again only if it was read before, and a failed read is tried again by the next `load`, or at once if a change
 * came in meanwhile. While a list that is "ready" is read again, it stays "ready".
 */
export function createOnDemand(read: () => Promise<void>) {
  const [status, setStatus] = createSignal<"idle" | "loading" | "ready" | "failed">("idle")
  let task: Promise<void> | undefined
  let outdated = false

  async function run() {
    if (untrack(status) !== "ready") setStatus("loading")
    try {
      do {
        outdated = false
        await untrack(read).catch((error) => {
          if (!outdated) throw error
        })
      } while (outdated)
      setStatus("ready")
    } catch (error) {
      setStatus("failed")
      throw error
    } finally {
      task = undefined
    }
  }

  return {
    status,
    load(): Promise<void> {
      if (task) return task
      if (untrack(status) === "ready") return Promise.resolve()
      return (task = run())
    },
    changed(): Promise<void> {
      if (task) {
        outdated = true
        return task
      }
      if (untrack(status) !== "ready") return Promise.resolve()
      return (task = run())
    },
  }
}
