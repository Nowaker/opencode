import { Cause, Context, Effect, Exit } from "effect"

type Outcome = "ok" | "error" | "interrupted"
type Label =
  | "Read configuration"
  | "Initialize plugins"
  | "Wait for plugin dependencies"
  | "Load external plugins"
  | `Initialize built-in plugin ${number}`
  | `Apply external plugin ${number}`
  | `Configure plugin ${number}`
  | `${"Resolve" | "Import"} external plugin ${number}${"" | " (retry)"}`

type Span = { readonly id: string; readonly label: Label; readonly at: number }
export type Progress = Span &
  (
    | { readonly phase: "start" }
    | { readonly phase: "end"; readonly durationMs: number; readonly outcome: Outcome }
  )

type End = (outcome: Outcome) => void
type Trace = ReturnType<typeof makeTrace>
export const Current = Context.Reference<Trace | undefined>("@opencode/StartupProgress", {
  defaultValue: () => undefined,
})

let foreground: ((directory: string) => Trace | undefined) | undefined

export function configure(directory: string, emit: (event: Progress) => void) {
  if (process.env.OPENCODE_STARTUP_PROGRESS !== "1") {
    foreground = undefined
    return
  }
  const prefix = `worker-${crypto.randomUUID()}`
  let sequence = 0
  foreground = (target) =>
    target === directory ? makeTrace(directory, emit, () => `${prefix}-${++sequence}`) : undefined
}

export function forDirectory(directory: string) {
  return foreground?.(directory)
}

function makeTrace(directory: string, emit: (event: Progress) => void, nextId: () => string) {
  const pending = new Set<End>()
  let closed = false
  const now = () => performance.timeOrigin + performance.now()
  const send = (event: Progress) => {
    try {
      emit(event)
    } catch {
      // The worker's message port may already be closed. Reporting must not fail startup.
    }
  }

  return {
    directory,
    start(label: Label): End | undefined {
      if (closed) return
      const span = { id: nextId(), label, at: now() }
      const end: End = (outcome) => {
        if (!pending.delete(end)) return
        const at = now()
        send({ ...span, at, phase: "end", durationMs: at - span.at, outcome })
      }
      pending.add(end)
      send({ ...span, phase: "start" })
      return end
    },
    close() {
      closed = true
      for (const end of pending) end("interrupted")
    },
  }
}

export const track =
  (trace: Trace | undefined, label: Label) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    if (!trace) return effect
    return Effect.acquireUseRelease(
      Effect.sync(() => trace.start(label)),
      () => effect,
      (end, exit) => Effect.sync(() => finish(end, exit)),
    )
  }

function finish(end: End | undefined, exit: Exit.Exit<unknown, unknown>) {
  end?.(Exit.isSuccess(exit) ? "ok" : Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "error")
}

export * as StartupProgress from "./startup-progress"
