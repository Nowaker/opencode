import { createSignal } from "solid-js"
import type { useSync } from "../../context/sync"
import type { useToast } from "../../ui/toast"
import { errorMessage } from "../../util/error"

type Sync = ReturnType<typeof useSync>
type Toast = ReturnType<typeof useToast>

const queues = new WeakMap<Sync, ReturnType<typeof sessionQueues>>()
export const REVERT_WAIT_MS = 120_000

class RevertWaitTimeout extends Error {}

function revertLifetime() {
  let active = true
  return {
    active: () => active,
    wait<T>(request: Promise<T>) {
      const timeout = Promise.withResolvers<never>()
      const timer = setTimeout(() => {
        active = false
        timeout.reject(new RevertWaitTimeout())
      }, REVERT_WAIT_MS)
      return Promise.race([request, timeout.promise]).finally(() => clearTimeout(timer))
    },
  }
}

export type RevertLifetime = ReturnType<typeof revertLifetime>

function sessionQueues() {
  const [revision, changed] = createSignal(0)
  return {
    revision,
    changed,
    tails: new Map<string, { tail: Promise<boolean>; dropped: boolean }>(),
    recovering: new Set<string>(),
    unknown: new Set<string>(),
  }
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
  return state.tails.has(sessionID) || state.recovering.has(sessionID) || state.unknown.has(sessionID)
}

export function revertRecovering(sync: Sync, sessionID: string) {
  const state = queue(sync)
  state.revision()
  return state.recovering.has(sessionID)
}

export function queueRevert(input: { sync: Sync; toast: Toast; sessionID: string }, run: (lifetime: RevertLifetime) => Promise<boolean>) {
  const state = queue(input.sync)
  const { sessionID } = input
  if (state.recovering.has(sessionID)) {
    input.toast.show({ variant: "warning", message: "Still reading the session. Try again when the read finishes." })
    return Promise.resolve(false)
  }
  const previous = state.tails.get(sessionID)
  const batch = previous ?? { tail: Promise.resolve(false), dropped: false }
  const release = input.sync.session.hold(sessionID)
  const task = batch.tail.then(async () => {
    if (batch.dropped) return false
    const lifetime = revertLifetime()
    if (state.unknown.has(sessionID)) {
      try {
        await input.sync.session.sync(sessionID, { force: true, wait: lifetime.wait })
      } catch {
        batch.dropped = true
        input.toast.show({ variant: "error", message: "Revert state is unknown. Press again to reread the session." })
        return false
      }
      state.unknown.delete(sessionID)
    }
    return run(lifetime)
  }).catch((error: unknown) => {
    if (error instanceof RevertWaitTimeout) {
      batch.dropped = true
      state.tails.delete(sessionID)
      state.unknown.add(sessionID)
      state.recovering.add(sessionID)
      state.changed((value) => value + 1)
      input.toast.show({ variant: "warning", message: "Revert result is unknown; queued steps dropped. Rereading the session." })
      const releaseRecovery = input.sync.session.hold(sessionID)
      void input.sync.session.sync(sessionID, { force: true, wait: revertLifetime().wait }).catch(() => {
        input.toast.show({ variant: "error", message: "Revert state is unknown. Press again to reread the session." })
      }).finally(() => {
        releaseRecovery()
        state.recovering.delete(sessionID)
        state.changed((value) => value + 1)
      })
      return false
    }
    input.toast.show({ variant: "error", message: errorMessage(error) })
    return false
  }).finally(() => {
    if (state.tails.get(sessionID)?.tail === task) {
      state.tails.delete(sessionID)
      state.changed((value) => value + 1)
    }
    release()
  })
  batch.tail = task
  state.tails.set(sessionID, batch)
  if (!previous) state.changed((value) => value + 1)
  return task
}
