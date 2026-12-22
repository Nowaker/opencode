import type { Message, Part, SessionStatus } from "@opencode-ai/sdk/v2"

type Route = { readonly directory: string; readonly workspace?: string }
type Candidate = { readonly epoch: number; readonly route: Route }
type History = {
  readonly buckets: Set<string>
  holds: number
  queued: boolean
  checking: boolean
  widened: boolean
  revision: number
  moved: number
  candidate: Candidate | undefined
}

export function createHistoryResidency(input: {
  readonly blocked: (id: string, route: Route) => boolean
  readonly confirm: (route: Route) => Promise<Record<string, SessionStatus> | undefined>
  readonly drop: (id: string, buckets: ReadonlySet<string>) => void
}) {
  const histories = new Map<string, History>()
  let epoch = 0

  function entry(id: string): History {
    const existing = histories.get(id)
    if (existing) return existing
    const next: History = {
      buckets: new Set(),
      holds: 0,
      queued: false,
      checking: false,
      widened: false,
      revision: 0,
      moved: 0,
      candidate: undefined,
    }
    histories.set(id, next)
    return next
  }

  function eligible(id: string, history: History, candidate: Candidate) {
    return histories.get(id) === history && history.candidate === candidate && epoch === candidate.epoch &&
      !history.holds && !history.widened && !input.blocked(id, candidate.route)
  }

  function sweep(id: string) {
    const history = histories.get(id)
    if (!history?.candidate || history.queued || history.checking) return
    history.queued = true
    queueMicrotask(() => {
      history.queued = false
      const candidate = history.candidate
      if (!candidate || !eligible(id, history, candidate)) return
      const revision = history.revision
      history.checking = true
      void input.confirm(candidate.route).then((statuses) => {
        history.checking = false
        if (history.revision !== revision || !eligible(id, history, candidate)) return
        const status = statuses?.[id]
        if (!statuses || (status && (status.type !== "idle" || status.paused))) return
        histories.delete(id)
        input.drop(id, history.buckets)
      }, () => {
        history.checking = false
      })
    })
  }

  return {
    entry,
    widened: (id: string) => histories.get(id)?.widened === true,
    current: (id: string, history: History) => histories.get(id) === history,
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
    changed(id: string) {
      const history = entry(id)
      history.revision++
      history.candidate = undefined
    },
    status(id: string) {
      const history = histories.get(id)
      if (history) history.revision++
    },
    move(id: string) {
      const history = entry(id)
      history.moved++
      history.candidate = undefined
    },
    get epoch() { return epoch },
    invalidate() { epoch++ },
    sweep,
    delete(id: string) {
      const history = histories.get(id)
      histories.delete(id)
      if (history) input.drop(id, history.buckets)
    },
    dispose() { histories.clear() },
  }
}

export function settledHistory(rows: readonly { readonly info: Message; readonly parts: readonly Part[] }[]) {
  if (rows.at(-1)?.info.role === "user") return false
  return rows.every(({ info, parts }) =>
    (info.role === "user" || info.time.completed !== undefined) &&
    parts.every((part) => part.sessionID === info.sessionID && part.messageID === info.id && settledPart(part)),
  )
}

function settledPart(part: Part) {
  switch (part.type) {
    case "text": return part.time === undefined || part.time.end !== undefined
    case "reasoning": return part.time?.end !== undefined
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
