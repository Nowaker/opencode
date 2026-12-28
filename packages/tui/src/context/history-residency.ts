import type { Message, Part, SessionStatus } from "@opencode-ai/sdk/v2"

type Route = { readonly directory: string; readonly workspace?: string }
type History = {
  readonly buckets: Set<string>
  holds: number
  queued: boolean
  checking: boolean
  // A sweep was asked for while a status check ran: sweep once more when it ends.
  again: boolean
  widened: boolean
  revision: number
  moved: number
  // Where this session's last event came from: the route for a session the store does not list yet.
  seen: Route | undefined
}

/*
 * Tracks which sessions' transcripts the TUI may drop from memory. Eligibility is decided when a
 * sweep runs, from what the store holds at that moment (`releasable`), never from how the history
 * got there: a session that ran live on screen or as a subagent is released as soon as its history
 * is settled. A sweep then asks the engine for the session's status and drops the history only if
 * nothing changed meanwhile: no hold, no new event, no reconnect or move, and the same route.
 */
export function createHistoryResidency(input: {
  readonly releasable: (id: string, buckets: ReadonlySet<string>, seen: Route | undefined) => Route | undefined
  readonly confirm: (route: Route) => Promise<Record<string, SessionStatus> | undefined>
  readonly drop: (id: string, buckets: ReadonlySet<string>) => void
  // Runs `run` once after `delay` ms and returns its cancel: the wait before asking once more after a
  // failed or timed-out status request.
  readonly schedule?: (run: () => void, delay: number) => () => void
}) {
  const histories = new Map<string, History>()
  const timers = new Set<() => void>()
  const schedule = input.schedule ?? ((run, delay) => {
    const timer = setTimeout(run, delay)
    return () => clearTimeout(timer)
  })
  // One status request per route answers every session swept on that route at the same time.
  const confirming = new Map<string, Promise<Record<string, SessionStatus> | undefined>>()
  let epoch = 0

  function entry(id: string): History {
    const existing = histories.get(id)
    if (existing) return existing
    const next: History = { buckets: new Set(), holds: 0, queued: false, checking: false, again: false, widened: false, revision: 0, moved: 0, seen: undefined }
    histories.set(id, next)
    return next
  }

  function confirm(route: Route) {
    const key = `${route.directory}\0${route.workspace ?? ""}`
    const pending = confirming.get(key)
    if (pending) return pending
    const next = input.confirm(route).finally(() => {
      if (confirming.get(key) === next) confirming.delete(key)
    })
    confirming.set(key, next)
    return next
  }

  function sweep(id: string, retry = false) {
    const history = histories.get(id)
    if (!history) return
    if (history.checking) {
      history.again = true
      return
    }
    if (history.queued) return
    history.queued = true
    queueMicrotask(() => {
      history.queued = false
      if (histories.get(id) !== history || history.holds) return
      const route = input.releasable(id, history.buckets, history.seen)
      if (!route) return
      const revision = history.revision
      const moved = history.moved
      const started = epoch
      const unchanged = () => {
        if (histories.get(id) !== history || history.holds || history.revision !== revision ||
          history.moved !== moved || epoch !== started) return false
        const now = input.releasable(id, history.buckets, history.seen)
        return now?.directory === route.directory && now.workspace === route.workspace
      }
      history.checking = true
      history.again = false
      void confirm(route).catch(() => undefined).then((statuses) => {
        history.checking = false
        if (histories.get(id) !== history) return
        if (statuses && unchanged()) {
          const status = statuses[id]
          if (!status || (status.type === "idle" && !status.paused)) {
            histories.delete(id)
            input.drop(id, history.buckets)
            return
          }
        }
        if (!statuses && !retry) {
          const cancel = schedule(() => {
            timers.delete(cancel)
            sweep(id, true)
          }, 1000)
          timers.add(cancel)
          return
        }
        // Whatever changed during the check (an event, a released hold, a reconnect) gets its own sweep.
        if (history.again || history.revision !== revision || history.moved !== moved || epoch !== started) sweep(id)
      })
    })
  }

  return {
    entry,
    widened: (id: string) => histories.get(id)?.widened === true,
    current: (id: string, history: History) => histories.get(id) === history,
    held: () => [...histories].filter(([, history]) => history.holds > 0).map(([id]) => id),
    hold(id: string) {
      const history = entry(id)
      history.holds++
      let held = true
      return () => {
        if (!held) return
        held = false
        history.holds--
        if (!history.holds) sweep(id)
      }
    },
    changed(id: string, seen?: Route) {
      const history = entry(id)
      history.revision++
      if (seen) history.seen = seen
    },
    status(id: string) {
      const history = histories.get(id)
      if (history) history.revision++
    },
    move(id: string) {
      entry(id).moved++
    },
    get epoch() { return epoch },
    invalidate() { epoch++ },
    sweep,
    delete(id: string) {
      const history = histories.get(id)
      histories.delete(id)
      if (history) input.drop(id, history.buckets)
    },
    dispose() {
      for (const cancel of timers) cancel()
      timers.clear()
      histories.clear()
    },
  }
}

// Whether every message is complete and every part finished. A trailing user message counts as
// settled: the engine's idle status, confirmed before release, rules out a turn still starting.
export function settledHistory(rows: readonly { readonly info: Message; readonly parts: readonly Part[] }[]) {
  return rows.every(({ info, parts }) =>
    (info.role === "user" || info.time.completed !== undefined) &&
    parts.every((part) => part.sessionID === info.sessionID && part.messageID === info.id && settledPart(part)),
  )
}

// An engine older than this TUI can send an absent field as null.
export function settledPart(part: Part) {
  switch (part.type) {
    case "text": return !part.time || part.time.end != null
    case "reasoning": return part.time?.end != null
    case "tool": return part.state.status === "completed" || part.state.status === "error"
    case "agent":
    case "compaction":
    case "file":
    case "patch":
    case "retry":
    case "snapshot":
    case "step-start":
    case "step-finish":
    case "subtask": return true
    default: return false
  }
}
