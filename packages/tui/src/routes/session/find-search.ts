import type { searchRecords } from "./find-matcher"

declare const OPENCODE_FIND_WORKER_PATH: string

type SearchResult = ReturnType<typeof searchRecords>
type FindSearchOutcome = SearchResult | { kind: "cancelled" } | { kind: "timeout" } | { kind: "failed" }
export type FindWorkerRequest = Parameters<typeof searchRecords>

// Bound the result sent back across the worker boundary. The caller bounds the input batch.
const MAX_MATCHES = 1_000
// Includes worker startup and message transit, not just matching time.
const DEADLINE_MS = 1_000

export async function runFindSearch(
  query: FindWorkerRequest[0],
  records: FindWorkerRequest[1],
  signal: AbortSignal,
): Promise<FindSearchOutcome> {
  if (signal.aborted) return { kind: "cancelled" }

  const deadline = performance.now() + DEADLINE_MS
  let worker: Worker
  try {
    worker = new Worker(
      typeof OPENCODE_FIND_WORKER_PATH !== "undefined"
        ? OPENCODE_FIND_WORKER_PATH
        : new URL("./find-worker.ts", import.meta.url).href,
    )
  } catch {
    return { kind: "failed" }
  }

  return new Promise((resolve) => {
    const finish = (result: FindSearchOutcome) => {
      clearTimeout(timeout)
      signal.removeEventListener("abort", abort)
      worker.onmessage = null
      worker.onmessageerror = null
      worker.onerror = null
      worker.terminate()
      resolve(result)
    }
    const abort = () => finish({ kind: "cancelled" })
    const timeout = setTimeout(() => finish({ kind: "timeout" }), deadline - performance.now())
    signal.addEventListener("abort", abort, { once: true })
    worker.onmessage = (event: MessageEvent<SearchResult>) =>
      finish(performance.now() >= deadline ? { kind: "timeout" } : event.data)
    worker.onmessageerror = () => finish({ kind: "failed" })
    worker.onerror = (event) => {
      event.preventDefault()
      finish({ kind: "failed" })
    }
    try {
      worker.postMessage([query, records, MAX_MATCHES] satisfies FindWorkerRequest)
    } catch {
      finish({ kind: "failed" })
    }
  })
}
