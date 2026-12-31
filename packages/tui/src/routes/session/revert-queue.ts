import { createSignal } from "solid-js"
import type { useSync } from "../../context/sync"
import type { useToast } from "../../ui/toast"
import { errorMessage } from "../../util/error"

type Sync = ReturnType<typeof useSync>
type Toast = ReturnType<typeof useToast>

const queues = new WeakMap<Sync, ReturnType<typeof sessionQueues>>()

function sessionQueues() {
  const [revision, changed] = createSignal(0)
  return { revision, changed, tails: new Map<string, Promise<boolean>>() }
}

function queue(sync: Sync) {
  const current = queues.get(sync)
  if (current) return current
  const next = sessionQueues()
  queues.set(sync, next)
  return next
}

export function revertQueued(sync: Sync, sessionID: string) {
  const state = queue(sync)
  state.revision()
  return state.tails.has(sessionID)
}

export function queueRevert(input: { sync: Sync; toast: Toast; sessionID: string }, run: () => Promise<boolean>) {
  const state = queue(input.sync)
  const release = input.sync.session.hold(input.sessionID)
  const previous = state.tails.get(input.sessionID)
  const task = Promise.resolve(previous).then(run, run).catch((error: unknown) => {
    input.toast.show({ variant: "error", message: errorMessage(error) })
    return false
  }).finally(() => {
    if (state.tails.get(input.sessionID) === task) {
      state.tails.delete(input.sessionID)
      state.changed((value) => value + 1)
    }
    release()
  })
  state.tails.set(input.sessionID, task)
  if (!previous) state.changed((value) => value + 1)
  return task
}
