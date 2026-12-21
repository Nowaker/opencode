type Outcome = "ok" | "error" | "interrupted"

export type StartupSpan = Readonly<{
  id: string
  label: string
  phase: "start" | "end"
  at: number
  durationMs?: number
  outcome?: Outcome
}>

const now = () => performance.timeOrigin + performance.now()
const limit = 64

export function createStartupProgress(publish: (summary: string | undefined) => void) {
  const active = new Map<string, StartupSpan>()
  const recent: StartupSpan[] = []
  const listeners = new Set<() => void>()
  let sequence = 0
  let instantEditableAt: number | undefined
  let terminal: { outcome: Outcome; at: number } | undefined
  let measureIndex = 0
  let timer: ReturnType<typeof setInterval> | undefined

  function summary() {
    if (!active.size || terminal) return
    const spans = [...active.values()].slice(-2)
    const time = now()
    const more = active.size - spans.length
    return spans.map((span) => `${span.label} (${(Math.max(0, time - span.at) / 1000).toFixed(1)}s)`).join(" · ") +
      (more ? ` · +${more} more` : "")
  }

  function update() {
    publish(summary())
    for (const notify of listeners) notify()
    if (!active.size || terminal) {
      clearInterval(timer)
      timer = undefined
    } else {
      timer ??= setInterval(update, 250).unref()
    }
  }

  function finish(span: StartupSpan) {
    const started = active.get(span.id)
    if (!started) return false
    active.delete(span.id)
    recent.push({ ...span, label: started.label })
    if (recent.length > limit) recent.shift()
    if (span.durationMs !== undefined && Number.isFinite(span.durationMs) && span.durationMs >= 0) {
      const name = `opencode.startup.${measureIndex++ % limit}`
      performance.clearMeasures(name)
      const end = Math.max(0, span.at - performance.timeOrigin)
      performance.measure(name, {
        start: Math.max(0, end - span.durationMs),
        end,
        detail: { label: started.label, outcome: span.outcome },
      })
    }
    return true
  }

  function accept(span: StartupSpan) {
    if (terminal || !Number.isFinite(span.at)) return
    if (span.phase === "start") {
      if (active.has(span.id) || active.size >= limit) return
      active.set(span.id, span)
    } else if (!finish(span)) return
    update()
  }

  function start(label: string) {
    const id = `client-${++sequence}`
    const at = now()
    accept({ id, label, phase: "start", at })
    return (outcome: Outcome = "ok") => {
      const end = now()
      accept({ id, label, phase: "end", at: end, durationMs: end - at, outcome })
    }
  }

  function settle(outcome: Outcome, at = now()) {
    if (terminal) return
    terminal = { outcome, at }
    for (const span of active.values()) {
      finish({ ...span, phase: "end", at, durationMs: Math.max(0, at - span.at), outcome: "interrupted" })
    }
    update()
    listeners.clear()
  }

  return {
    accept,
    start,
    running: () => terminal === undefined,
    async track<T>(label: string, run: () => Promise<T>, ok?: (value: T) => boolean) {
      const finish = start(label)
      try {
        const value = await run()
        finish(ok && !ok(value) ? "error" : "ok")
        return value
      } catch (error) {
        finish("error")
        throw error
      }
    },
    summary,
    snapshot: () => ({
      active: [...active.values()], recent: [...recent], instantEditable: instantEditableAt !== undefined,
      instantEditableAt, usableFrame: terminal?.outcome === "ok", terminal,
    }),
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => { listeners.delete(notify) }
    },
    markInstantEditable(at = now()) {
      if (!terminal) instantEditableAt ??= at
    },
    markUsableFrame(at = now()) {
      settle("ok", at)
    },
    fail() {
      settle("error")
    },
    close() {
      settle("interrupted")
    },
  }
}

export type StartupProgress = ReturnType<typeof createStartupProgress>
